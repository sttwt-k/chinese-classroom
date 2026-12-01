import React, { useState, useCallback, useEffect } from 'react';
import { C, NAV } from './constants';
import { sBtn } from './styles';
import TopBar   from './components/TopBar';
import Drawer   from './components/Drawer';
import Toast    from './components/Toast';
import Sheet    from './components/Sheet';

import Dashboard    from './pages/Dashboard';
import AttendancePage from './pages/AttendancePage';
import ScoresPage   from './pages/ScoresPage';
import StudentsPage from './pages/StudentsPage';
import StatsPage    from './pages/StatsPage';
import IOPage       from './pages/IOPage';
import HomeroomPage    from './pages/HomeroomPage';
import CalendarPage    from './pages/CalendarPage';
import ReportCardPage  from './pages/ReportCardPage';
import SettingsPage    from './pages/SettingsPage';

const BACKUP_KEY = 'cc_last_backup';

function needsBackupReminder() {
  const last = localStorage.getItem(BACKUP_KEY);
  if (!last) return true;
  const days = (Date.now() - new Date(last).getTime()) / 86400000;
  return days >= 7;
}

export default function TeacherApp({ data, update, systemActions, saveStatus, onLogout, loadProfiles, saveProfileDirect, saveClassRosters }) {
  const [page,       setPage]       = useState('home');
  const [rosterImportClasses, setRosterImportClasses] = useState([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [fabOpen,    setFabOpen]    = useState(false);
  const [attInit,    setAttInit]    = useState(null);
  const [toastMsg,   setToastMsg]   = useState({ msg: '', type: 'info' });
  const [backupBanner, setBackupBanner] = useState(false);

  const navigate = (nextPage, classIds = []) => {
    setRosterImportClasses(classIds);
    setPage(nextPage);
  };
  const toast   = useCallback((msg, type = 'info') => setToastMsg({ msg, type }), []);
  const openAtt = (type, classId) => { setAttInit({ type, classId }); setPage('att'); };

  useEffect(() => { if (page !== 'att') setAttInit(null); }, [page]);

  // แสดง banner เตือนสำรองข้อมูลถ้าเกิน 7 วัน
  useEffect(() => {
    const timer = setTimeout(() => {
      if (needsBackupReminder()) setBackupBanner(true);
    }, 3000); // รอ 3 วิให้ app โหลดเสร็จก่อน
    return () => clearTimeout(timer);
  }, []);

  const pageObj = NAV.find(n => n.id === page);

  return (
    <div style={{ minHeight: '100vh', background: C.bg }}>
      <TopBar
        onMenu={() => setDrawerOpen(true)}
        onLogout={onLogout}
        label={pageObj ? `${pageObj.icon} ${pageObj.label}` : ''}
        appName={data.appName || 'ห้องเรียนของคุณครูต้นฝน'}
        saveStatus={saveStatus}
      />
      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} current={page} onNav={navigate} data={data}/>

      {/* Backup reminder banner */}
      {backupBanner && (
        <div style={{
          background: 'linear-gradient(135deg,#FEF3C7,#FDE68A)',
          borderBottom: '2px solid #F59E0B',
          padding: '10px 16px',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          flexWrap: 'wrap',
        }}>
          <span style={{ fontSize: 13, color: '#78350F', fontWeight: 600, flex: 1 }}>
            💾 ยังไม่ได้สำรองข้อมูลนานกว่า 7 วัน — แนะนำให้สำรองไว้เพื่อความปลอดภัย
          </span>
          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <button
              onClick={() => { navigate('io'); setBackupBanner(false); }}
              style={{ padding: '6px 14px', background: '#F59E0B', color: '#fff', border: 'none', borderRadius: 10, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}
            >
              สำรองเดี๋ยวนี้
            </button>
            <button
              onClick={() => setBackupBanner(false)}
              style={{ padding: '6px 10px', background: 'rgba(0,0,0,0.1)', color: '#78350F', border: 'none', borderRadius: 10, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' }}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {page === 'home'     && <Dashboard     data={data} setPage={navigate} openAtt={openAtt}/>}
      {page === 'att'      && <AttendancePage data={data} update={update} initType={attInit?.type} initClass={attInit?.classId} toast={toast}/>}
      {page === 'score'    && <ScoresPage    data={data} update={update} toast={toast}/>}
      {page === 'stu'      && <StudentsPage  data={data} update={update} toast={toast} saveClassRosters={saveClassRosters} openRosterImport={classIds => navigate('io', classIds)}/>}
      {page === 'stat'     && <StatsPage     data={data}/>}
      {page === 'io'       && <IOPage        data={data} update={update} toast={toast} loadProfiles={loadProfiles} saveClassRosters={saveClassRosters} initialClasses={rosterImportClasses}/>}
      {page === 'homeroom' && <HomeroomPage   data={data} update={update} role="teacher" currentStudentId={null} toast={toast} loadProfiles={loadProfiles} saveProfileDirect={saveProfileDirect}/>}
      {page === 'cal'      && <CalendarPage   data={data} update={update} role="teacher" toast={toast}/>}
      {page === 'report'   && <ReportCardPage data={data}/>}
      {page === 'set'      && <SettingsPage   data={data} update={update} systemActions={systemActions} toast={toast}/>}

      {/* FAB */}
      <button
        onClick={() => setFabOpen(true)}
        style={{
          position: 'fixed', bottom: 24, right: 20,
          width: 64, height: 64, borderRadius: 32,
          background: `linear-gradient(135deg,${C.red},${C.dark})`,
          color: 'white', border: 'none', fontSize: 32, cursor: 'pointer',
          boxShadow: '0 8px 24px rgba(183,28,28,0.4)', zIndex: 40,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          transition: 'transform 0.2s',
        }}
      >+</button>

      {/* FAB Sheet */}
      <Sheet open={fabOpen} title="➕ จัดการด่วน" onClose={() => setFabOpen(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <button
            onClick={() => { setFabOpen(false); openAtt('morning', data.homeroom); }}
            style={{ padding: '16px 20px', background: 'linear-gradient(135deg,#0284C7,#0369A1)', color: 'white', border: 'none', borderRadius: 16, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', boxShadow: '0 4px 12px rgba(2,132,199,0.2)' }}
          >
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>🌅 เช็คชื่อเข้าแถว</div>
            <div style={{ fontSize: 13, opacity: 0.85 }}>{data.homeroom}</div>
          </button>

          <button
            onClick={() => { setFabOpen(false); openAtt('class'); }}
            style={{ padding: '16px 20px', background: `linear-gradient(135deg,${C.red},${C.dark})`, color: 'white', border: 'none', borderRadius: 16, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', boxShadow: '0 4px 12px rgba(229,57,53,0.2)' }}
          >
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>📚 ตารางสอน / เช็คชื่อคาบ</div>
            <div style={{ fontSize: 13, opacity: 0.85 }}>เปิดตารางเพื่อเช็คชื่อ</div>
          </button>

          <button
            onClick={() => { setFabOpen(false); setPage('score'); }}
            style={{ padding: '16px 20px', background: 'linear-gradient(135deg,#D97706,#B45309)', color: 'white', border: 'none', borderRadius: 16, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', boxShadow: '0 4px 12px rgba(217,119,6,0.2)' }}
          >
            <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>📊 บันทึกคะแนน</div>
          </button>

          <button
            onClick={() => { setFabOpen(false); setPage('stu'); }}
            style={{ padding: '16px 20px', background: C.card, color: C.text, border: `1.5px solid ${C.border}`, borderRadius: 16, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}
          >
            <div style={{ fontWeight: 700, fontSize: 16 }}>👤 จัดการนักเรียน</div>
          </button>
        </div>
      </Sheet>

      <Toast msg={toastMsg.msg} type={toastMsg.type} onClose={() => setToastMsg({ msg: '', type: 'info' })}/>
    </div>
  );
}
