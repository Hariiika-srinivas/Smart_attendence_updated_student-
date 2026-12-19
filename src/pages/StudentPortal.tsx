import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CalendarClock,
  Camera,
  CheckCircle2,
  ClipboardList,
  Loader2,
  LogIn,
  LogOut,
  QrCode,
  RefreshCw,
  ShieldCheck,
  User,
  UserPlus,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { StudentAuthCard } from '../components/StudentAuthCard';
import { AttendanceVerificationFlow } from '../components/AttendanceVerificationFlow';
import { BiometricEnrollmentModal } from '../components/BiometricEnrollmentModal';
import {
  getStudentPrivateContact,
  listAttendanceSessions,
  listClasses,
  listClassrooms,
  listDepartments,
  listStudentAttendanceRecordsByStudent,
  listSubjects,
  listTimetable,
  updateStudentSelfProfile,
} from '../services/firestoreService';
import type {
  AttendanceRecord,
  AttendanceSession,
  ClassSection,
  Classroom,
  Department,
  StudentRecord,
  SubjectRecord,
  TimetableSlot,
} from '../types/attendance';

type StudentTab = 'overview' | 'timetable' | 'history' | 'profile';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function formatError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : fallback;
  try {
    const parsed = JSON.parse(raw) as { error?: string; path?: string };
    if (parsed.error) return `${parsed.error}${parsed.path ? ` (${parsed.path})` : ''}`;
  } catch {
    // plain text
  }
  return raw || fallback;
}

function formatMarkedAt(value: unknown): string {
  if (!value) return '—';
  if (typeof value === 'string') {
    const d = new Date(value);
    return Number.isNaN(d.getTime())
      ? value
      : d.toLocaleTimeString('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
        });
  }
  if (typeof (value as { toDate?: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return '—';
}

export function StudentPortal() {
  const {
    user,
    studentProfile,
    isAdmin,
    studentSessionUnlocked,
    studentAuthPending,
    studentAuthMode,
    setStudentAuthMode,
    serverTime,
    refreshProfile,
    refreshServerTime,
    activateStudentSession,
    lockStudentSession,
  } = useAuth();

  const [showStudentAuth, setShowStudentAuth] = useState(false);
  const [tab, setTab] = useState<StudentTab>('overview');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [departments, setDepartments] = useState<Department[]>([]);
  const [classes, setClasses] = useState<ClassSection[]>([]);
  const [classrooms, setClassrooms] = useState<Classroom[]>([]);
  const [subjects, setSubjects] = useState<SubjectRecord[]>([]);
  const [timetable, setTimetable] = useState<TimetableSlot[]>([]);
  const [sessions, setSessions] = useState<AttendanceSession[]>([]);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);

  // Attendance verification & enrollment modals
  const [showScanner, setShowScanner] = useState(false);
  const [pendingQrToken, setPendingQrToken] = useState<string | null>(null);
  const [showEnrollModal, setShowEnrollModal] = useState(false);

  // Profile editor state
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const canEnterPortal = Boolean(
    !studentAuthPending && studentProfile && studentSessionUnlocked,
  );

  // Detect ?qr=<token> shared link and open scanner automatically once signed in
  useEffect(() => {
    if (!canEnterPortal) return;
    try {
      const params = new URLSearchParams(window.location.search);
      const qr = params.get('qr') || params.get('token');
      if (qr && qr.trim().length >= 8) {
        setPendingQrToken(qr.trim());
        setShowScanner(true);
        const url = new URL(window.location.href);
        url.searchParams.delete('qr');
        url.searchParams.delete('token');
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // ignore URL parsing errors
    }
  }, [canEnterPortal]);

  const loadAll = useCallback(async () => {
    if (!canEnterPortal || !studentProfile) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [depts, cls, rms, subs, tt, ses, recs, contact] = await Promise.all([
        listDepartments(),
        listClasses(),
        listClassrooms(),
        listSubjects(),
        listTimetable(),
        listAttendanceSessions(),
        listStudentAttendanceRecordsByStudent(studentProfile.id),
        getStudentPrivateContact(studentProfile.id).catch(() => null),
      ]);

      setDepartments(depts);
      setClasses(cls);
      setClassrooms(rms);
      // Strictly scope subjects, timetable, and sessions to THIS student's class only
      const myClassId = studentProfile.classId;
      setSubjects(subs.filter((s) => s.classId === myClassId));
      setTimetable(
        tt
          .filter((t) => t.classId === myClassId)
          .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime)),
      );
      setSessions(
        ses
          .filter((s) => s.classId === myClassId)
          .sort(
            (a, b) =>
              b.sessionDate.localeCompare(a.sessionDate) || b.startTime.localeCompare(a.startTime),
          ),
      );
      setRecords(recs);

      setEditName(studentProfile.fullName || '');
      setEditEmail(contact?.email || user?.email || '');
      setEditPhone(contact?.phone || '');
    } catch (err) {
      setError(formatError(err, 'Unable to load student dashboard.'));
    } finally {
      setLoading(false);
    }
  }, [canEnterPortal, studentProfile, user?.email]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const myDepartment = useMemo(
    () => departments.find((d) => d.id === studentProfile?.departmentId) || null,
    [departments, studentProfile?.departmentId],
  );
  const myClass = useMemo(
    () => classes.find((c) => c.id === studentProfile?.classId) || null,
    [classes, studentProfile?.classId],
  );

  const summary = useMemo(() => {
    const recBySession = new Map(records.map((r) => [r.sessionId, r]));
    const conducted = sessions.filter((s) => s.status !== 'CANCELLED');
    const totalConducted = conducted.length;
    const attended = conducted.filter((s) => recBySession.get(s.id)?.status === 'PRESENT').length;
    const excused = conducted.filter((s) => recBySession.get(s.id)?.status === 'EXCUSED').length;
    const missed = Math.max(0, totalConducted - attended - excused);
    const pct = totalConducted > 0 ? Math.round((attended / totalConducted) * 100) : 0;

    const subjectWise = subjects.map((sub) => {
      const subSessions = conducted.filter((s) => s.subjectId === sub.id);
      const subPresent = subSessions.filter((s) => recBySession.get(s.id)?.status === 'PRESENT').length;
      const subExcused = subSessions.filter((s) => recBySession.get(s.id)?.status === 'EXCUSED').length;
      const subMissed = Math.max(0, subSessions.length - subPresent - subExcused);
      const subPct = subSessions.length > 0 ? Math.round((subPresent / subSessions.length) * 100) : 0;
      return {
        subject: sub,
        total: subSessions.length,
        present: subPresent,
        excused: subExcused,
        missed: subMissed,
        percentage: subPct,
      };
    });

    return { totalConducted, attended, excused, missed, pct, subjectWise, recBySession };
  }, [sessions, records, subjects]);

  if (!user) return null;

  if (!canEnterPortal || showStudentAuth) {
    return (
      <div className="py-4 space-y-4">
        {canEnterPortal && showStudentAuth && (
          <div className="max-w-xl mx-auto flex justify-end">
            <button
              type="button"
              onClick={() => setShowStudentAuth(false)}
              className="text-xs text-slate-300 hover:text-white underline"
            >
              Back to Student Dashboard
            </button>
          </div>
        )}
        <StudentAuthCard
          uid={user.uid}
          defaultEmail={user.email || ''}
          defaultName={user.displayName || ''}
          isAdmin={isAdmin}
          defaultUsn={studentProfile?.usn || ''}
          initialMode={studentAuthMode}
          onSignedIn={async (stu: StudentRecord) => {
            activateStudentSession(stu);
            setShowStudentAuth(false);
            setMessage(`Signed in as ${stu.fullName} (${stu.usn}).`);
          }}
          onSignedUp={async () => {
            await refreshProfile();
          }}
        />
      </div>
    );
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!studentProfile) return;
    setSavingProfile(true);
    setError(null);
    setMessage(null);
    try {
      await updateStudentSelfProfile(studentProfile.id, {
        fullName: editName,
        email: editEmail,
        phone: editPhone,
      });
      await refreshProfile();
      setMessage('Profile updated successfully.');
    } catch (err) {
      setError(formatError(err, 'Could not update profile.'));
    } finally {
      setSavingProfile(false);
    }
  };

  if (loading) {
    return (
      <div className="py-16 flex items-center justify-center gap-3 text-sm text-slate-300">
        <Loader2 className="w-5 h-5 animate-spin text-blue-400" />
        <span>Loading student dashboard...</span>
      </div>
    );
  }

  const activeStu = studentProfile!;
  const isFaceEnrolled = activeStu.enrollmentStatus === 'ENROLLED';

  return (
    <div className="space-y-6 pb-10">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-2xl font-bold text-white">
            {activeStu.fullName}
            <span className="ml-2 text-sm font-mono text-blue-400">({activeStu.usn})</span>
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            {myDepartment ? `${myDepartment.departmentCode} · ` : ''}
            {myClass
              ? `Year ${myClass.year} · Sem ${myClass.semester} · Sec ${myClass.section}`
              : activeStu.classId}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl bg-[#111C33] border border-slate-800 p-1">
            {(
              [
                { id: 'overview', label: 'Dashboard', icon: BookOpen },
                { id: 'timetable', label: 'Timetable', icon: CalendarClock },
                { id: 'history', label: 'History', icon: ClipboardList },
                { id: 'profile', label: 'Profile', icon: User },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors ${
                  tab === id ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              setStudentAuthMode('signin');
              setShowStudentAuth(true);
            }}
            className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#111C33] border border-slate-700 text-slate-200 hover:text-white text-xs font-medium flex items-center gap-1.5"
          >
            <LogIn className="w-3.5 h-3.5" />
            Switch USN
          </button>

          <button
            type="button"
            onClick={() => {
              setStudentAuthMode('signup');
              setShowStudentAuth(true);
            }}
            className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#111C33] border border-slate-700 text-slate-200 hover:text-white text-xs font-medium flex items-center gap-1.5"
          >
            <UserPlus className="w-3.5 h-3.5" />
            Sign Up
          </button>

          <button
            type="button"
            onClick={() => lockStudentSession()}
            className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#111C33] border border-slate-700 text-rose-300 hover:text-rose-200 text-xs font-medium flex items-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>

          <button
            type="button"
            onClick={() => void Promise.all([refreshServerTime(), loadAll()])}
            className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#111C33] border border-slate-800 text-slate-300 hover:text-white text-xs font-medium flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <span>
          Face Verification:{' '}
          <strong className={isFaceEnrolled ? 'text-emerald-400' : 'text-amber-300'}>
            {isFaceEnrolled ? 'Enrolled' : 'Not Enrolled'}
          </strong>
        </span>
        <span className="font-mono tabular-nums">
          Server Clock:{' '}
          {serverTime ? `${serverTime.date} · ${serverTime.timeWithSeconds} IST` : 'Syncing...'}
        </span>
      </div>

      {message && (
        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center justify-between gap-3">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} className="text-emerald-300 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-300 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {tab === 'overview' && (
        <div className="space-y-6">
          {/* Mark Attendance Hero Card */}
          <div className="rounded-2xl bg-[#111C33] border border-blue-500/30 p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-5">
            <div className="space-y-1.5">
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <QrCode className="w-5 h-5 text-blue-400" />
                Mark Attendance
              </h2>
              <p className="text-xs text-slate-300 max-w-xl leading-relaxed">
                Scan the rotating QR code displayed by your faculty, verify you are inside the classroom GPS geofence, and complete live face verification to mark yourself present.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setShowEnrollModal(true)}
                className="min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-100 text-xs font-semibold inline-flex items-center gap-2"
              >
                <Camera className="w-4 h-4 text-blue-400" />
                {isFaceEnrolled ? 'Re-enroll Face' : 'Enroll Face First'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingQrToken(null);
                  setShowScanner(true);
                }}
                className="min-h-[46px] px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold inline-flex items-center gap-2 shadow-lg shadow-blue-600/20"
              >
                <QrCode className="w-4 h-4" />
                Scan Attendance QR
              </button>
            </div>
          </div>

          {!isFaceEnrolled && (
            <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-amber-300 shrink-0" />
                Complete face biometric enrollment once before scanning your classroom QR code.
              </span>
              <button
                type="button"
                onClick={() => setShowEnrollModal(true)}
                className="shrink-0 px-3.5 py-2 rounded-lg bg-amber-500/20 border border-amber-400/40 text-amber-100 hover:bg-amber-500/30 font-semibold"
              >
                Enroll Face Now
              </button>
            </div>
          )}

          {/* KPI Summary */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-2xl bg-[#111C33] border border-slate-800 p-4">
              <p className="text-xs text-slate-400">Overall Attendance</p>
              <p
                className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
                  summary.pct >= 75 ? 'text-emerald-400' : summary.totalConducted === 0 ? 'text-white' : 'text-amber-300'
                }`}
              >
                {summary.pct}%
              </p>
            </div>
            <div className="rounded-2xl bg-[#111C33] border border-slate-800 p-4">
              <p className="text-xs text-slate-400">Classes Conducted</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-white mt-1">
                {summary.totalConducted}
              </p>
            </div>
            <div className="rounded-2xl bg-[#111C33] border border-slate-800 p-4">
              <p className="text-xs text-slate-400">Present</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-emerald-400 mt-1">
                {summary.attended}
              </p>
            </div>
            <div className="rounded-2xl bg-[#111C33] border border-slate-800 p-4">
              <p className="text-xs text-slate-400">Absent / Missed</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-rose-400 mt-1">
                {summary.missed}
              </p>
            </div>
          </div>

          {/* Subject-wise Breakdown */}
          <div className="rounded-2xl bg-[#111C33] border border-slate-800 p-5 space-y-4">
            <h3 className="text-base font-semibold text-white flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-blue-400" />
              Subject-Wise Attendance
            </h3>
            {summary.subjectWise.length === 0 ? (
              <p className="text-xs text-slate-400 py-4">No subjects are linked to your class yet.</p>
            ) : (
              <div className="space-y-3.5">
                {summary.subjectWise.map((item) => (
                  <div key={item.subject.id} className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-white">
                        {item.subject.subjectName}{' '}
                        <span className="font-mono text-blue-300">({item.subject.subjectCode})</span>
                      </span>
                      <span className="font-mono text-slate-300 tabular-nums">
                        {item.present}/{item.total} present ·{' '}
                        <strong className={item.percentage >= 75 ? 'text-emerald-400' : item.total === 0 ? 'text-slate-300' : 'text-amber-300'}>
                          {item.percentage}%
                        </strong>
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-[#0B1325] overflow-hidden border border-slate-800">
                      <div
                        className={`h-full transition-all duration-300 ${
                          item.percentage >= 75 ? 'bg-emerald-500' : 'bg-amber-500'
                        }`}
                        style={{ width: `${Math.min(100, item.percentage)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'timetable' && (
        <div className="rounded-2xl bg-[#111C33] border border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-blue-400" />
              My Class Timetable
            </h2>
            <span className="text-xs font-mono text-slate-400">{timetable.length} periods</span>
          </div>
          {timetable.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">No timetable periods scheduled for your class yet.</p>
          ) : (
            <div className="divide-y divide-slate-800 text-xs">
              {timetable.map((slot) => {
                const sub = subjects.find((s) => s.id === slot.subjectId);
                const rm = classrooms.find((r) => r.id === slot.classroomId);
                return (
                  <div key={slot.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold text-white">
                        {DAYS[slot.dayOfWeek]} · {sub?.subjectName || slot.subjectId}{' '}
                        {sub?.subjectCode && (
                          <span className="font-mono text-blue-300">({sub.subjectCode})</span>
                        )}
                      </p>
                      <p className="text-slate-400 font-mono text-[11px] mt-0.5">
                        {slot.startTime}–{slot.endTime} IST · Room {rm?.roomName || slot.classroomId}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingQrToken(null);
                        setShowScanner(true);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-blue-600/20 border border-blue-500/40 text-blue-200 hover:bg-blue-600/35 text-[11px] font-medium inline-flex items-center gap-1"
                    >
                      <QrCode className="w-3 h-3" />
                      Scan QR
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'history' && (
        <div className="rounded-2xl bg-[#111C33] border border-slate-800 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <ClipboardList className="w-4 h-4 text-blue-400" />
              My Attendance History
            </h2>
            <span className="text-xs font-mono text-slate-400">{sessions.length} lectures</span>
          </div>
          {sessions.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">No lecture sessions recorded for your class yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="py-2.5 pr-3 font-medium">Date</th>
                    <th className="py-2.5 pr-3 font-medium">Subject</th>
                    <th className="py-2.5 pr-3 font-medium">Time</th>
                    <th className="py-2.5 pr-3 font-medium">Room</th>
                    <th className="py-2.5 pr-3 font-medium">Status</th>
                    <th className="py-2.5 font-medium">Marked At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {sessions.map((ses) => {
                    const rec = summary.recBySession.get(ses.id);
                    const sub = subjects.find((s) => s.id === ses.subjectId);
                    const rm = classrooms.find((r) => r.id === ses.classroomId);
                    const status =
                      ses.status === 'CANCELLED' ? 'CANCELLED' : rec?.status || 'ABSENT';
                    return (
                      <tr key={ses.id}>
                        <td className="py-3 pr-3 font-mono text-slate-300">{ses.sessionDate}</td>
                        <td className="py-3 pr-3 font-medium text-white">
                          {sub?.subjectName || ses.subjectId}
                        </td>
                        <td className="py-3 pr-3 font-mono text-slate-400">
                          {ses.startTime}–{ses.endTime}
                        </td>
                        <td className="py-3 pr-3 text-slate-300">
                          {rm?.roomName || ses.classroomId}
                        </td>
                        <td
                          className={`py-3 pr-3 font-semibold ${
                            status === 'PRESENT'
                              ? 'text-emerald-400'
                              : status === 'EXCUSED'
                                ? 'text-amber-300'
                                : status === 'CANCELLED'
                                  ? 'text-slate-400'
                                  : 'text-rose-400'
                          }`}
                        >
                          {status}
                        </td>
                        <td className="py-3 font-mono text-slate-400">
                          {formatMarkedAt(rec?.markedAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'profile' && (
        <div className="max-w-xl rounded-2xl bg-[#111C33] border border-slate-800 p-5 sm:p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <User className="w-4 h-4 text-blue-400" />
              Student Profile
            </h2>
            <button
              type="button"
              onClick={() => setShowEnrollModal(true)}
              className="px-3 py-1.5 rounded-lg bg-blue-600/20 border border-blue-500/40 text-blue-200 hover:bg-blue-600/35 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Camera className="w-3.5 h-3.5" />
              {isFaceEnrolled ? 'Re-enroll Face' : 'Enroll Face'}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs p-3.5 rounded-xl bg-[#0B1325] border border-slate-800">
            <div>
              <span className="text-slate-400 block">USN</span>
              <span className="font-mono text-white font-semibold">{activeStu.usn}</span>
            </div>
            <div>
              <span className="text-slate-400 block">Face Status</span>
              <span className={isFaceEnrolled ? 'text-emerald-400 font-semibold' : 'text-amber-300 font-semibold'}>
                {activeStu.enrollmentStatus}
              </span>
            </div>
            <div>
              <span className="text-slate-400 block">Department</span>
              <span className="text-slate-200">
                {myDepartment ? myDepartment.departmentName : activeStu.departmentId}
              </span>
            </div>
            <div>
              <span className="text-slate-400 block">Class / Section</span>
              <span className="text-slate-200">
                {myClass
                  ? `Year ${myClass.year} · Sem ${myClass.semester} · Sec ${myClass.section}`
                  : activeStu.classId}
              </span>
            </div>
          </div>

          <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-3.5">
            <label className="block space-y-1 text-xs">
              <span className="text-slate-300 font-medium">Full Name</span>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 text-sm text-white"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-slate-300 font-medium">Email Address</span>
              <input
                type="email"
                required
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 text-sm text-white"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-slate-300 font-medium">Phone Number</span>
              <input
                type="tel"
                required
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 text-sm text-white font-mono"
              />
            </label>
            <button
              type="submit"
              disabled={savingProfile}
              className="w-full min-h-[44px] rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
            >
              {savingProfile ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              Save Profile Changes
            </button>
          </form>
        </div>
      )}

      {showScanner && (
        <AttendanceVerificationFlow
          student={activeStu}
          initialQrToken={pendingQrToken}
          onSuccess={async () => {
            await loadAll();
            setMessage('Attendance verified and marked as PRESENT.');
          }}
          onRequestReenroll={() => setShowEnrollModal(true)}
          onClose={() => {
            setShowScanner(false);
            setPendingQrToken(null);
          }}
        />
      )}

      {showEnrollModal && (
        <BiometricEnrollmentModal
          student={activeStu}
          uid={user.uid}
          onEnrolled={async () => {
            await refreshProfile();
            await loadAll();
            setMessage('Face biometric profile enrolled successfully.');
          }}
          onClose={() => setShowEnrollModal(false)}
        />
      )}
    </div>
  );
}
