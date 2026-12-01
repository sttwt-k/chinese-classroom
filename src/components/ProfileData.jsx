import { useEffect, useState } from 'react';

function ProfileRequest({ studentIdsKey, loadProfiles, children }) {
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState(null);

  useEffect(() => {
    let active = true;
    loadProfiles(JSON.parse(studentIdsKey)).then(
      profiles => { if (active) setResult({ profiles }); },
      error => {
        if (!active) return;
        console.error('Could not load student profiles:', error);
        setResult({ error: true });
      },
    );
    return () => { active = false; };
  }, [loadProfiles, request, studentIdsKey]);

  if (result?.error) return (
    <div role="alert" style={{ padding: 16 }}>
      โหลดโปรไฟล์นักเรียนไม่สำเร็จ{' '}
      <button onClick={() => { setResult(null); setRequest(attempt => attempt + 1); }}>ลองอีกครั้ง</button>
    </div>
  );
  if (!result) return <div role="status" style={{ padding: 16 }}>กำลังโหลดโปรไฟล์นักเรียน...</div>;
  return children(result.profiles);
}

export default function ProfileData({ students, loadProfiles, data, children }) {
  const studentIdsKey = JSON.stringify([...new Set(students.map(student => student.id))].sort());
  return (
    <ProfileRequest key={studentIdsKey} studentIdsKey={studentIdsKey} loadProfiles={loadProfiles}>
      {profiles => children({ ...data, profiles: { ...profiles, ...data.profiles } })}
    </ProfileRequest>
  );
}
