import { useState } from 'react';
import {
  Eye,
  EyeOff,
  GraduationCap,
  Loader2,
  LogIn,
  Mail,
  UserPlus,
} from 'lucide-react';
import type { AuthFormMode } from '../context/AuthContext';
import type { UserRole } from '../types/attendance';

interface Props {
  signingIn: boolean;
  onEmailSignIn: (email: string, password: string, portal: UserRole) => Promise<void>;
  onEmailSignUp: (
    email: string,
    password: string,
    displayName: string,
    portal: UserRole,
  ) => Promise<void>;
  onForgotPassword: (email: string) => Promise<void>;
  onGoogleAuth: (portal: UserRole, mode: AuthFormMode) => Promise<void>;
}

export function PortalAccessCard({
  signingIn,
  onEmailSignIn,
  onEmailSignUp,
  onForgotPassword,
  onGoogleAuth,
}: Props) {
  const [mode, setMode] = useState<AuthFormMode>('signin');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [sendingReset, setSendingReset] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setLocalError('Please enter your email address.');
      return;
    }
    if (password.length < 6) {
      setLocalError('Password must be at least 6 characters.');
      return;
    }
    if (mode === 'signup') {
      if (!fullName.trim()) {
        setLocalError('Please enter your full name.');
        return;
      }
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match.');
        return;
      }
      await onEmailSignUp(cleanEmail, password, fullName.trim(), 'student');
      return;
    }

    await onEmailSignIn(cleanEmail, password, 'student');
  };

  return (
    <div className="rounded-2xl bg-[#111C33] border border-slate-800 p-5 sm:p-6 space-y-5 shadow-xl shadow-black/25">
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-white">
          <GraduationCap className="w-5 h-5 text-blue-400" />
          <h2 className="text-lg font-bold">Student Portal</h2>
        </div>

        {/* Sign In / Sign Up Mode Toggle */}
        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#0B1325] border border-slate-800 p-1">
          <button
            type="button"
            onClick={() => {
              setMode('signin');
              setLocalError(null);
            }}
            className={`min-h-[38px] px-3 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
              mode === 'signin'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <LogIn className="w-3.5 h-3.5" />
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setLocalError(null);
            }}
            className={`min-h-[38px] px-3 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
              mode === 'signup'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" />
            Sign Up
          </button>
        </div>

        <p className="text-xs text-slate-400 leading-relaxed">
          {mode === 'signin'
            ? 'Sign in with your student email & password to scan classroom QR codes and view your attendance.'
            : 'Create your student login with email & password to register your USN, enroll your face, and mark attendance.'}
        </p>
      </div>

      {/* Email & Password Form */}
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
        {localError && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/35 text-xs text-rose-200">
            {localError}
          </div>
        )}

        {mode === 'signup' && (
          <label className="block space-y-1 text-xs">
            <span className="text-slate-300 font-medium">Full Name</span>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Aarav Sharma"
              autoComplete="name"
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white"
            />
          </label>
        )}

        <label className="block space-y-1 text-xs">
          <span className="text-slate-300 font-medium">Email Address</span>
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

        <div className="space-y-1 text-xs">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="portal-password-input" className="text-slate-300 font-medium">
              Password
            </label>
            {mode === 'signin' && (
              <button
                type="button"
                disabled={sendingReset || signingIn}
                onClick={() => {
                  setLocalError(null);
                  const cleanEmail = email.trim();
                  if (!cleanEmail) {
                    setLocalError('Enter your email address above first, then click "Forgot Password?".');
                    return;
                  }
                  setSendingReset(true);
                  void onForgotPassword(cleanEmail).finally(() => setSendingReset(false));
                }}
                className="text-[11px] font-medium text-blue-400 hover:text-blue-300 disabled:opacity-50"
              >
                {sendingReset ? 'Sending reset link...' : 'Forgot Password?'}
              </button>
            )}
          </div>
          <div className="relative">
            <input
              id="portal-password-input"
              type={showPassword ? 'text' : 'password'}
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter password (min 6 characters)"
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              className="w-full min-h-[44px] pl-3.5 pr-11 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white"
            />
            <button
              type="button"
              onClick={() => setShowPassword((s) => !s)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {mode === 'signup' && (
          <label className="block space-y-1 text-xs">
            <span className="text-slate-300 font-medium">Confirm Password</span>
            <input
              type={showPassword ? 'text' : 'password'}
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter password"
              autoComplete="new-password"
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#0B1325] border border-slate-700 focus:border-blue-500 outline-none text-sm text-white"
            />
          </label>
        )}

        <button
          type="submit"
          disabled={signingIn}
          className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
        >
          {signingIn ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Mail className="w-4 h-4" />
          )}
          {mode === 'signin'
            ? 'Sign In to Student Portal'
            : 'Create Student Account'}
        </button>
      </form>

      {/* Optional Google Sign-In */}
      <div className="space-y-3">
        <div className="flex items-center gap-3 text-[11px] text-slate-500">
          <div className="h-px flex-1 bg-slate-800" />
          <span>or</span>
          <div className="h-px flex-1 bg-slate-800" />
        </div>

        <button
          type="button"
          disabled={signingIn}
          onClick={() => void onGoogleAuth('student', mode)}
          className="w-full min-h-[42px] px-4 py-2 rounded-xl border border-slate-700 hover:bg-slate-800 disabled:opacity-60 disabled:cursor-not-allowed text-slate-200 text-xs font-medium inline-flex items-center justify-center gap-2 transition-colors"
        >
          <LogIn className="w-3.5 h-3.5 text-blue-400" />
          Continue with Google
        </button>
      </div>
    </div>
  );
}
