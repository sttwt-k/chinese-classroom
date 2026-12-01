import { useState, useEffect, useRef, useCallback } from "react";
import { doc, setDoc, getDoc, getDocFromServer, onSnapshot, runTransaction, writeBatch, deleteField } from "firebase/firestore";
import { db, authReady } from "./firebase";
import { replaceClassRosters } from "./roster";
import { randomPin } from "./utils";

// ─── Document layout ─────────────────────────────────────────────────────────
//  app_data/main_data          ← students, subjects, scores, settings, timetable…
//  app_data/att_2569-05        ← attendance records for year-month 2569-05
//  …
// ─────────────────────────────────────────────────────────────────────────────

const COLLECTION  = "app_data";
const MAIN_DOC    = "main_data";
const BACKUP_KEY  = "chinese_classroom_backup_v2"; // localStorage key

// "2569-05-15" → "2569-05"
const toYM = (date) => (date ? date.substring(0, 7) : null);

// Attendance doc ID: "att_2569-05"
const attDocId = (ym) => `att_${ym}`;

// Profile doc ID: "profile_STU001"  (separate doc per student — avoids 1 MB main_data limit)
const profileDocId = (id) => `profile_${id}`;

const initData = () => ({
  appName: 'ห้องเรียนของคุณครูต้นฝน',
  teacherUsername: 'puntoy',
  password: '0000',
  term: 1,
  year: 2569,
  homeroom: 'ม.1/1',
  classes: ['ม.1/1','ม.1/2','ม.1/3','ม.2/1','ม.2/2','ม.2/3','ม.3/1','ม.3/2','ม.3/3','ม.4/1','ม.4/2','ม.4/3','ม.5/1','ม.5/2','ม.5/3','ม.6/1','ม.6/2','ม.6/3'],
  subjects: [{ id: 's1', code: 'จ23201', name: 'ภาษาจีน 5', credits: 1.0 }],
  categories: [],
  students: [],
  attendance: [],
  scores: [],
  profiles: {},
  savings: {},
  timetable: {},
  conduct: { presentScore: 1, absentScore: -1, lateGroup: 3, latePenalty: -1, minAttPct: 20 },
  calendar: [],
});

// ─── LocalStorage backup ──────────────────────────────────────────────────────
// บันทึก snapshot ลง localStorage หลังทุก save สำเร็จ (ไม่รวม attendance เพราะใหญ่)
const saveLocalBackup = (fullData) => {
  try {
    const { attendance: _att, ...rest } = fullData;
    const payload = JSON.stringify({ ts: Date.now(), data: rest });
    // ถ้าข้อมูลใหญ่เกิน ~4 MB ให้ตัด profiles/savings ออกก่อน
    if (payload.length > 4_000_000) {
      const slim = { ...rest, profiles: {}, savings: {} };
      localStorage.setItem(BACKUP_KEY, JSON.stringify({ ts: Date.now(), data: slim, slim: true }));
    } else {
      localStorage.setItem(BACKUP_KEY, payload);
    }
  } catch (e) {
    console.warn("LocalStorage backup failed:", e);
  }
};

const loadLocalBackup = () => {
  try {
    const raw = localStorage.getItem(BACKUP_KEY);
    if (!raw) return null;
    return JSON.parse(raw); // { ts, data, slim? }
  } catch { return null; }
};

// ─── Firebase ไม่รับ undefined หรือ function ──────────────────────────────────
const sanitize = v => {
  if (v === undefined || typeof v === 'function') return null;
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(sanitize).filter(x => x != null);
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    const s = sanitize(val);
    if (s !== undefined) out[k] = s;
  }
  return out;
};

// แยก data เป็น main doc (ไม่มี attendance และ profiles) + monthly attendance maps
// profiles ถูกแยกออกไปเก็บใน profile_{id} docs แทน เพื่อไม่ให้ main_data เกิน 1 MB
const splitData = (fullData) => {
  const { attendance, attendanceMonths: _ignored, profiles: _profiles, ...mainFields } = fullData;
  const byMonth = {};
  (attendance || []).forEach(rec => {
    const ym = toYM(rec.date);
    if (!ym) return;
    if (!byMonth[ym]) byMonth[ym] = [];
    byMonth[ym].push(rec);
  });
  const attendanceMonths = Object.keys(byMonth).sort();
  return { mainDoc: { ...mainFields, attendanceMonths }, byMonth };
};

// รวม main doc + monthly maps กลับเป็น data object ที่แอปใช้
const mergeData = (mainDoc, attCache) => ({
  ...mainDoc,
  attendance: (mainDoc.attendanceMonths || []).flatMap(ym => attCache[ym]),
  profiles: mainDoc.profiles || {},
});

// ─── ตรวจว่า doc นี้เป็น "ข้อมูลว่างเปล่า" (เพิ่งสร้างใหม่) หรือเปล่า
const isEmptyDoc = (d) =>
  !d || (!d.emptyRosterConfirmed && (!d.students || d.students.length === 0) && (!d.subjects || d.subjects.length <= 1));

export default function useFirestore() {
  const [loginData,   setLoginData]   = useState(null);
  const [data,        setData]        = useState(null);
  const [loading,     setLoading]     = useState(true);
  const [error,       setError]       = useState(null);
  const [saveStatus,  setSaveStatus]  = useState('idle');
  // แจ้งเตือนเมื่อพบว่าข้อมูลใน Firebase ว่างเปล่าแต่มี backup ใน localStorage
  const [backupAlert, setBackupAlert] = useState(null); // null | { ts, studentCount }

  const dirtyRef    = useRef(false);
  const rosterRef = useRef(null);
  const rosterSavingRef = useRef(false);
  const attCacheRef = useRef({});   // { "2569-05": [records…], … }
  const profileCacheRef = useRef(new Map());
  const pendingProfilesRef = useRef(new Map());

  // ─── Realtime listener on main doc ────────────────────────────────────────
  useEffect(() => {
    if (!db) {
      setError("ไม่สามารถเชื่อมต่อฐานข้อมูลได้ (db is null)");
      setLoading(false);
      return;
    }

    const mainRef = doc(db, COLLECTION, MAIN_DOC);
    const backupRef = doc(db, COLLECTION, 'backup_latest');
    const pendingMonths = new Map();
    let mounted = true;
    let unsubscribe = () => {};
    let snapshotVersion = 0;
    let loginReady = false;
    let initialLoadComplete = false;

    let timeoutId;
    const startTimeout = (message) => {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        setError(message);
        setLoading(false);
      }, 10000);
    };
    startTimeout("เชื่อมต่อฐานข้อมูลนานผิดปกติ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองอีกครั้ง");

    const fail = (message) => {
      clearTimeout(timeoutId);
      setError(message);
      setLoading(false);
    };

    const getMonth = (ym) => {
      if (ym in attCacheRef.current) return attCacheRef.current[ym];
      if (!pendingMonths.has(ym)) {
        const request = getDocFromServer(doc(db, COLLECTION, attDocId(ym)))
          .then(snap => {
            const records = snap.exists() ? (snap.data().records || []) : [];
            if (mounted) attCacheRef.current[ym] = records;
            return records;
          })
          .finally(() => pendingMonths.delete(ym));
        pendingMonths.set(ym, request);
      }
      return pendingMonths.get(ym);
    };

    const findBackup = async () => {
      const local = loadLocalBackup();
      if (local?.data?.students?.length > 0) {
        return { ts: local.ts, studentCount: local.data.students.length, source: 'local' };
      }

      const backup = (await getDocFromServer(backupRef)).data();
      if (backup?._studentCount > 0) {
        const ts = backup._backupAt ? new Date(backup._backupAt).getTime() : Date.now();
        return { ts, studentCount: backup._studentCount, source: 'firestore' };
      }
      return null;
    };

    const migrateLegacyData = async (main) => {
      const legacyAttendance = Array.isArray(main.attendance) && main.attendance.length > 0 && !main.attendanceMonths;
      const profiles = Object.entries(main.profiles || {});
      if (!legacyAttendance && profiles.length === 0) return main;

      const { mainDoc, byMonth } = splitData(main);
      const batch = writeBatch(db);
      if (legacyAttendance) {
        for (const [ym, records] of Object.entries(byMonth)) {
          batch.set(doc(db, COLLECTION, attDocId(ym)), sanitize({ records }));
        }
      } else {
        mainDoc.attendanceMonths = main.attendanceMonths || [];
      }
      // Keep the original fields until all child documents have been written.
      // Limit each batch so older rosters with more than 500 profiles can migrate.
      let profileBatch = writeBatch(db);
      let writes = 0;
      for (const [id, profile] of profiles) {
        profileBatch.set(doc(db, COLLECTION, profileDocId(id)), sanitize(profile));
        writes += 1;
        if (writes === 400) {
          await profileBatch.commit();
          profileBatch = writeBatch(db);
          writes = 0;
        }
      }
      if (writes) await profileBatch.commit();
      const fields = {};
      if (legacyAttendance) {
        fields.attendance = deleteField();
        fields.attendanceMonths = mainDoc.attendanceMonths;
      }
      if (profiles.length) fields.profiles = deleteField();
      batch.update(mainRef, fields);
      await batch.commit();
      return mainDoc;
    };

    const startListener = () => {
      unsubscribe = onSnapshot(mainRef, { includeMetadataChanges: true }, async (snap) => {
        // A local cache miss does not confirm that main_data is absent on the server.
        if (!mounted || snap.metadata.fromCache || snap.metadata.hasPendingWrites
          || dirtyRef.current || rosterSavingRef.current) return;

        const version = ++snapshotVersion;
        const isCurrent = () => mounted && version === snapshotVersion
          && !dirtyRef.current && !rosterSavingRef.current;

        try {
          let main = snap.data();
          if (isEmptyDoc(main)) {
            const alert = await findBackup();
            if (!isCurrent()) return;
            setBackupAlert(alert);
            if (!main && alert) {
              clearTimeout(timeoutId);
              setLoading(false);
              return;
            }
          }

          if (!main) {
            // A second client may have initialized the document while we checked the backup.
            await runTransaction(db, async transaction => {
              if ((await transaction.get(mainRef)).exists()) return;
              transaction.set(mainRef, sanitize(splitData(initData()).mainDoc));
            });
            return; // The listener will receive the new document.
          }

          if (!isCurrent()) return;
          if (!loginReady) {
            startTimeout("โหลดข้อมูลห้องเรียนนานผิดปกติ กรุณาลองอีกครั้ง");
            loginReady = true;
          }
          if (!initialLoadComplete) {
            setLoginData(main);
            setError(null);
            setLoading(true);
          }

          main = await migrateLegacyData(main);
          if (!isCurrent()) return;
          await Promise.all((main.attendanceMonths || []).map(getMonth));
          if (!isCurrent()) return;

          const merged = mergeData(main, attCacheRef.current);
          rosterRef.current = merged.students;
          initialLoadComplete = true;
          clearTimeout(timeoutId);
          setError(null);
          setData(prev => ({ ...merged, profiles: { ...prev?.profiles, ...merged.profiles } }));
          setLoading(false);
        } catch (err) {
          if (!isCurrent()) return;
          console.error("Firestore load failed:", err);
          fail(loginReady ? "โหลดข้อมูลห้องเรียนไม่สำเร็จ กรุณาลองอีกครั้ง" : "โหลดข้อมูลหลักจาก Firebase ไม่สำเร็จ กรุณาลองอีกครั้ง");
        }
      }, (err) => {
        if (!mounted) return;
        console.error("Firestore Error:", err);
        fail("ดึงข้อมูลจาก Firebase ไม่สำเร็จ: " + err.message);
      });
    };

    authReady.then((user) => {
      if (!mounted) return;
      if (user) startListener();
      else fail("ยืนยันตัวตนกับ Firebase ไม่สำเร็จ กรุณาลองอีกครั้ง");
    });

    return () => { mounted = false; clearTimeout(timeoutId); unsubscribe(); };
  }, []);

  const loadProfiles = useCallback(async (studentIds) => {
    const pending = pendingProfilesRef.current;
    const entries = await Promise.all([...new Set(studentIds)].map(id => {
      if (!pending.has(id)) {
        const request = getDocFromServer(doc(db, COLLECTION, profileDocId(id)))
          .then(snapshot => {
            const profile = snapshot.data();
            profileCacheRef.current.set(id, profile);
            return [id, profile];
          })
          .finally(() => pending.delete(id));
        pending.set(id, request);
      }
      return pending.get(id);
    }));
    return Object.fromEntries(entries.filter(([, profile]) => profile));
  }, []);

  // ─── Auto-save (debounced 800 ms) ──────────────────────────────────────────
  useEffect(() => {
    if (!data || !db || !dirtyRef.current) return;

    // ป้องกัน: ไม่ save ถ้า students หายหมดแล้วมี backup อยู่
    // (แสดงว่ามีบางอย่างผิดปกติ)
    if (data.students?.length === 0 && !data.emptyRosterConfirmed) {
      const backup = loadLocalBackup();
      if (backup?.data?.students?.length > 0) {
        console.warn("⚠️ Save blocked: students is empty but backup exists");
        setSaveStatus('error');
        return;
      }
    }

    setSaveStatus('saving');
    const mainRef = doc(db, COLLECTION, MAIN_DOC);

    const timer = setTimeout(async () => {
      try {
        const { mainDoc, byMonth } = splitData(data);

        if (mainDoc.students === rosterRef.current) {
          // Avoid replacing a roster saved by another teacher while saving other data.
          const otherFields = { ...mainDoc };
          delete otherFields.students;
          delete otherFields.emptyRosterConfirmed;
          await setDoc(mainRef, sanitize(otherFields), { mergeFields: Object.keys(otherFields) });
        } else {
          await setDoc(mainRef, sanitize({ ...mainDoc, emptyRosterConfirmed: mainDoc.students?.length === 0 && !!mainDoc.emptyRosterConfirmed }));
          rosterRef.current = mainDoc.students;
        }

        for (const [ym, records] of Object.entries(byMonth)) {
          const cached  = JSON.stringify(attCacheRef.current[ym] || []);
          const current = JSON.stringify(records);
          if (cached !== current) {
            await setDoc(
              doc(db, COLLECTION, attDocId(ym)),
              sanitize({ records })
            );
            attCacheRef.current[ym] = records;
          }
        }

        dirtyRef.current = false;
        setSaveStatus('saved');

        // ── บันทึก backup ลง localStorage หลัง save สำเร็จ ────────────────
        const previousProfiles = loadLocalBackup()?.data?.profiles || {};
        const profiles = Object.fromEntries((data.students || []).flatMap(({ id }) => {
          const profile = data.profiles?.[id] ?? (profileCacheRef.current.has(id)
            ? profileCacheRef.current.get(id) : previousProfiles[id]);
          return profile ? [[id, profile]] : [];
        }));
        saveLocalBackup({ ...data, profiles });

        // ── บันทึก backup ลง Firestore (app_data/backup_latest) ─────────────
        // ต่างจาก main_data ตรงที่ไม่มี attendanceMonths — เป็น snapshot ล้วนๆ
        // protected โดย rule เดียวกัน (delete: false) → กู้คืนได้แม้ main_data หาย
        try {
          const backupRef = doc(db, COLLECTION, 'backup_latest');
          const { mainDoc: backupDoc } = splitData(data);
          await setDoc(backupRef, sanitize({
            ...backupDoc,
            _backupAt: new Date().toISOString(),
            _studentCount: data.students?.length || 0,
          }));
        } catch (backupErr) {
          // backup ล้มเหลวไม่ให้ขัดการทำงานหลัก
          console.warn("⚠️ Firestore backup failed (non-critical):", backupErr.message);
        }

        console.log("✅ Saved to Firebase + localStorage + Firestore backup");
      } catch (err) {
        console.error("❌ Firebase save error:", err);
        setSaveStatus('error');
      }
    }, 800);

    return () => clearTimeout(timer);
  }, [data]);

  // ─── update ────────────────────────────────────────────────────────────────
  const update = useCallback((fn) => {
    dirtyRef.current = true;
    setData(prev => (prev ? fn(prev) : prev));
  }, []);

  const saveClassRosters = useCallback(async (rooms) => {
    if (rosterSavingRef.current || dirtyRef.current) {
      throw new Error('กรุณารอให้ระบบบันทึกข้อมูลก่อน แล้วลองอีกครั้ง');
    }

    const mainRef = doc(db, COLLECTION, MAIN_DOC);
    const pins = new Map(rooms.flatMap(room => room.incoming.map(student => [student.id, randomPin()])));
    rosterSavingRef.current = true;
    setSaveStatus('saving');
    try {
      const rosterFields = await runTransaction(db, async transaction => {
        const snapshot = await transaction.get(mainRef);
        const main = snapshot.data();
        const current = main?.students || [];
        const rosterSignature = students => JSON.stringify(students.map(student => [
          student.id, student.name, student.number, student.nickname, student.chineseName, student.pin,
        ]));
        for (const { classId, current: expectedStudents } of rooms) {
          if (!main?.classes?.includes(classId)) throw new Error(`ไม่พบห้อง ${classId}`);
          const currentRoom = current.filter(student => student.classId === classId);
          if (rosterSignature(currentRoom) !== rosterSignature(expectedStudents)) {
            throw new Error(`รายชื่อห้อง ${classId} มีการเปลี่ยนแปลง กรุณาปิดหน้าตรวจสอบแล้วลองใหม่`);
          }
        }

        const students = replaceClassRosters(current, rooms, pins);
        const fields = { students, emptyRosterConfirmed: students.length === 0 };
        transaction.update(mainRef, sanitize(fields));
        return fields;
      });
      rosterRef.current = rosterFields.students;
      setData(prev => {
        if (prev.students === rosterFields.students) return prev;
        return { ...prev, ...rosterFields };
      });
      setBackupAlert(null);
      setSaveStatus('saved');
    } catch (err) {
      setSaveStatus('error');
      throw err;
    } finally {
      rosterSavingRef.current = false;
    }
  }, []);

  // ─── saveProfileDirect ─────────────────────────────────────────────────────
  // บันทึก profile นักเรียนตรงไปยัง Firestore (profile_{id} doc) โดยไม่ผ่าน debounce
  // ใช้ตอนกดบันทึกข้อมูลนักเรียน (ซึ่งอาจมีรูปภาพ base64 ขนาดใหญ่)
  const saveProfileDirect = useCallback(async (studentId, profileData) => {
    if (!db) throw new Error('Firebase db not ready');
    const profileRef = doc(db, COLLECTION, profileDocId(studentId));
    const withTs = { ...profileData, updatedAt: new Date().toISOString() };
    await setDoc(profileRef, sanitize(withTs));
    profileCacheRef.current.set(studentId, withTs);
    // อัปเดต local state ด้วย
    setData(prev => prev ? {
      ...prev,
      profiles: { ...(prev.profiles || {}), [studentId]: withTs },
    } : prev);
    console.log('✅ Profile saved directly:', studentId);
  }, []);

  // ─── restoreFromBackup (localStorage หรือ Firestore backup_latest) ──────────
  const restoreFromBackup = useCallback(async (source = 'local') => {
    if (source === 'firestore') {
      // ดึงจาก Firestore backup_latest
      try {
        const fbSnap = await getDoc(doc(db, COLLECTION, 'backup_latest'));
        if (!fbSnap.exists()) return false;
        const fbData = fbSnap.data();
        // ลบ meta fields
        const { _backupAt, _studentCount, ...restoredMain } = fbData;
        attCacheRef.current = {};
        dirtyRef.current = true;
        setData({ ...restoredMain, attendance: [] });
        setBackupAlert(null);
        console.log("✅ Restored from Firestore backup_latest");
        return true;
      } catch (e) {
        console.error("Restore from Firestore backup failed:", e);
        return false;
      }
    }

    // default: localStorage
    const backup = loadLocalBackup();
    if (!backup?.data) return false;
    attCacheRef.current = {};
    const restored = { ...backup.data, attendance: [] };
    dirtyRef.current = true;
    setData(restored);
    setBackupAlert(null);
    console.log("✅ Restored from localStorage backup");
    return true;
  }, []);

  // ─── systemActions ─────────────────────────────────────────────────────────
  const systemActions = {
    exportJSON: () => data ? JSON.stringify(data, null, 2) : '{}',
    importJSON: (json) => {
      try {
        const parsed = JSON.parse(json);
        if (typeof parsed !== 'object' || Array.isArray(parsed)) return false;
        // validation: ต้องมี field หลักครบ
        if (!Array.isArray(parsed.students)) return false;
        attCacheRef.current = {};
        update(() => parsed);
        // บันทึก profiles ที่นำเข้าไปยัง separate docs
        if (parsed.profiles && db) {
          for (const [id, profile] of Object.entries(parsed.profiles)) {
            if (profile && typeof profile === 'object') {
              setDoc(doc(db, COLLECTION, profileDocId(id)), sanitize(profile))
                .catch(e => console.warn('Profile import save failed for', id, e));
            }
          }
        }
        return true;
      } catch { return false; }
    },
    resetData: () => {
      attCacheRef.current = {};
      update(() => initData());
    },
  };

  return { loginData, data, loading, error, loadProfiles, update, systemActions, saveStatus, backupAlert, restoreFromBackup, saveProfileDirect, saveClassRosters };
}
