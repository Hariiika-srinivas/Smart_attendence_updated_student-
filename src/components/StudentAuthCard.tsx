import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  GraduationCap,
  KeyRound,
  Loader2,
  LogIn,
  UserPlus,
} from 'lucide-react';
import { hashPasswordApi, verifyPasswordApi } from '../services/apiClient';
import {
  ensureStudentRoleLink,
  getStudentByUsn,
  getStudentPrivateContact,
  listClasses,
  listDepartments,
  registerStudentRecord,
} from '../services/firestoreService';
import type { AuthFormMode } from '../context/AuthContext';
import type { ClassSection, Department, StudentRecord } from '../types/attendance';

interface Props {
  uid: string;
  defaultEmail: string;
  defaultName: string;
  isAdmin: boolean;
  defaultUsn?: string;
  initialMode?: AuthFormMode;
  onSignedIn: (student: StudentRecord) => Promise<void>;
  onSignedUp?: (usn: string) => Promise<void>;
}

function parseFriendlyError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : fallback;
  try {
    const parsed = JSON.parse(raw) as { error?: string; path?: string };
    if (parsed.error) return `${parsed.error}${parsed.path ? ` (${parsed.path})` : ''}`;
  } catch {
    // plain text
  }
  return raw || fallback;
}

export function StudentAuthCard({
  uid,
  defaultEmail,
  defaultName,
  isAdmin,
  defaultUsn = '',
  initialMode = 'signin',
  onSignedIn,
  onSignedUp,
}: Props) {
  const [mode, setMode] = useState<AuthFormMode>(initialMode);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [classes, setClasses] = useState<ClassSection[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [needsUidLinkForUsn, setNeedsUidLinkForUsn] = useState<string | null>(null);
  const [copiedUid, setCopiedUid] = useState(false);

  // Sign In state
  const [loginUsn, setLoginUsn] = useState(defaultUsn);
  const [loginPassword, setLoginPassword] = useState('');

  // Sign Up state
  const [usn, setUsn] = useState('');
  const [fullName, setFullName] = useState(defaultName);
  const [email, setEmail] = useState(defaultEmail);
  const [phone, setPhone] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [classId, setClassId] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (defaultUsn && !loginUsn) {
      setLoginUsn(defaultUsn);
    }
  }, [defaultUsn, loginUsn]);

  useEffect(() => {
    const load = async () => {
      try {
        const [depts, cls] = await Promise.all([listDepartments(), listClasses()]);
        setDepartments(depts);
        setClasses(cls);
        if (depts[0]) {
          setDepartmentId(depts[0].id);
          const matching = cls.filter((c) => c.departmentId === depts[0].id);
          setClassId(matching[0]?.id || cls[0]?.id || '');
        } else if (cls[0]) {
          setClassId(cls[0].id);
        }
      } catch (err) {
        setError(parseFriendlyError(err, 'Could not load departments and classes.'));
      } finally {
        setLoadingMeta(false);
      }
    };
    void load();
  }, []);

  const deptClasses = classes.filter((c) => !departmentId || c.departmentId === departmentId);

  const handleCopyUid = async () => {
    try {
      await navigator.clipboard.writeText(uid);
      setCopiedUid(true);
      window.setTimeout(() => setCopiedUid(false), 2000);
    } catch {
      // clipboard unavailable
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setNeedsUidLinkForUsn(null);

    const cleanUsn = loginUsn.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,32}$/.test(cleanUsn)) {
      setError('Enter a valid USN (3–32 characters, e.g., 3BR24CS076).');
      return;
    }
    if (loginPassword.length < 6) {
      setError('Enter your password (minimum 6 characters).');
      return;
    }

    setBusy(true);
    try {
      const student = await getStudentByUsn(cleanUsn);
      if (!student) {
        throw new Error(
          `No student profile found for USN ${cleanUsn}. Switch to Sign Up to register your student profile.`,
        );
      }
      if (student.status !== 'ACTIVE') {
        throw new Error(`Student account ${cleanUsn} is currently ${student.status}.`);
      }

      if (!isAdmin && !student.uid) {
        setNeedsUidLinkForUsn(student.usn || cleanUsn);
        throw new Error(
          `USN ${cleanUsn} exists but is not linked to your sign-in account yet. Copy your Auth UID below so your administrator can link it.`,
        );
      }

      if (!isAdmin && student.uid && student.uid !== uid) {
        throw new Error(
          `USN ${cleanUsn} is linked to a different login account. Sign in with the account registered for ${cleanUsn}.`,
        );
      }

      const contact = await getStudentPrivateContact(student.id);
      if (!contact?.passwordHash) {
        throw new Error(
          `USN ${cleanUsn} does not have a password configured yet. Contact your administrator to set a password.`,
        );
      }

      await verifyPasswordApi(loginPassword, contact.passwordHash);

      // Guarantee students_by_uid/{uid} exists before entering dashboard so QR validation works immediately
      await ensureStudentRoleLink(student, uid);

      await onSignedIn(student);
    } catch (err) {
      setError(parseFriendlyError(err, 'Student sign-in failed.'));
    } finally {
      setBusy(false);
    }
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setNeedsUidLinkForUsn(null);

    const cleanUsn = usn.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,32}$/.test(cleanUsn)) {
      setError('USN must be 3–32 uppercase alphanumeric characters (no spaces).');
      return;
    }
    if (regPassword.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (!departmentId || !classId) {
      setError('Select both your Department and Class/Section.');
      return;
    }

    setBusy(true);
    try {
      const passwordHash = await hashPasswordApi(regPassword);
      await registerStudentRecord({
        uid,
        usn: cleanUsn,
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        phone: phone.trim(),
        departmentId,
        classId,
        passwordHash,
      });

      const created = await getStudentByUsn(cleanUsn);
      if (created) {
        await ensureStudentRoleLink(created, uid);
      }

      if (onSignedUp) {
        await onSignedUp(cleanUsn);
      }

      setLoginUsn(cleanUsn);
      setLoginPassword('');
      setRegPassword('');
      setRegConfirmPassword('');
      setMode('signin');
      setNotice(
        `Registration complete for ${cleanUsn}! Sign in with your USN and password to open your dashboard.`,
      );
    } catch (err) {
      setError(parseFriendlyError(err, 'Student registration failed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto rounded-2xl bg-[#111C33] border border-slate-800 p-5 sm:p-7 space-y-5 shadow-xl shadow-black/25">
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-white">
          <GraduationCap className="w-5 h-5 text-blue-400" />
          <h2 className="text-lg font-bold">Student Portal Access</h2>
        </div>
        <p className="text-xs text-slate-400 leading-relaxed">
          Sign in with your registered USN &amp; password, or sign up to create your student profile.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#0B1325] border border-slate-800 p-1">
        <button
          type="button"
          onClick={() => {
            setMode('signin');
            setError(null);
            setNotice(null);
          }}
          className={`min-h-[38px] px-3 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
            mode === 'signin' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <LogIn className="w-3.5 h-3.5" />
          Sign In
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('signup');
            setError(null);
            setNotice(null);
          }}
          className={`min-h-[38px] px-3 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
            mode === 'signup' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <UserPlus className="w-3.5 h-3.5" />
          Sign Up
        </button>
      </div>

      {notice && (
        <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200 space-y-2.5">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <p>{error}</p>
          </div>
          {needsUidLinkForUsn && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="px-2.5 py-1 rounded-lg bg-[#0B1325] border border-slate-700 font-mono text-[11px] text-slate-200 break-all">
                {uid}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyUid()}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-[11px] font-medium inline-flex items-center gap-1"
              >
                {copiedUid ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                {copiedUid ? 'Copied UID' : 'Copy UID'}
              </button>
            </div>
          )}
        </div>
      )}

      {mode === 'signin' ? (
        <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
          <label className="block space-y-1 text-xs">
            <span className="text-slate-300 font-medium">University Seat Number (USN)</span>
            <input
              type="text"
              required
              value={loginUsn}
              onChange={(e) => setLoginUsn(e.target.value.toUpperCase())}
              placeholder="e.g., 3BR24CS076"
              autoComplete="username"
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white font-mono uppercase"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-slate-300 font-medium">Password</span>
            <input
              type="password"
              required
              minLength={6}
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              placeholder="Enter your student password"
              autoComplete="current-password"
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white"
            />
          </label>

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
            Sign In to Student Dashboard
          </button>
        </form>
      ) : loadingMeta ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
          Loading departments and classes...
        </div>
      ) : departments.length === 0 || classes.length === 0 ? (
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
          Departments or class sections are not configured in the database yet. Please contact your institution administrator before registering.
        </div>
      ) : (
        <form onSubmit={(e) => void handleSignUp(e)} className="space-y-3.5">
          <label className="block space-y-1 text-xs">
            <span className="text-slate-300 font-medium">Full Name</span>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Student Full Name"
              autoComplete="name"
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-slate-300 font-medium">University Seat Number (USN)</span>
            <input
              type="text"
              required
              value={usn}
              onChange={(e) => setUsn(e.target.value.toUpperCase())}
              placeholder="e.g., 3BR24CS076"
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white font-mono uppercase"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1 text-xs">
              <span className="text-slate-300 font-medium">Email</span>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="student@college.edu"
                autoComplete="email"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-slate-300 font-medium">Phone Number</span>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 9876543210"
                autoComplete="tel"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white font-mono"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1 text-xs">
              <span className="text-slate-300 font-medium">Department</span>
              <select
                value={departmentId}
                onChange={(e) => {
                  const nextDept = e.target.value;
                  setDepartmentId(nextDept);
                  const matching = classes.filter((c) => c.departmentId === nextDept);
                  setClassId(matching[0]?.id || '');
                }}
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#0B1325] border border-slate-700 text-sm text-white"
              >
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.departmentCode} · {d.departmentName}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-300 font-medium">Class / Section</span>
              <select
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-[#0B1325] border border-slate-700 text-sm text-white"
              >
                {deptClasses.map((c) => (
                  <option key={c.id} value={c.id}>
                    Year {c.year} · Sem {c.semester} · Sec {c.section}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1 text-xs">
              <span className="text-slate-300 font-medium">Password</span>
              <input
                type="password"
                required
                minLength={6}
                value={regPassword}
                onChange={(e) => setRegPassword(e.target.value)}
                placeholder="Min 6 characters"
                autoComplete="new-password"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-slate-300 font-medium">Confirm Password</span>
              <input
                type="password"
                required
                minLength={6}
                value={regConfirmPassword}
                onChange={(e) => setRegConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                autoComplete="new-password"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white"
              />
            </label>
          </div>

          <button
            type="submit"
            disabled={busy || deptClasses.length === 0}
            className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
            Register Student Profile
          </button>
        </form>
      )}
    </div>
  );
}
