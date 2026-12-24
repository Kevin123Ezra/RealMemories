import React, { useState } from 'react';
import { motion } from 'motion/react';
import { Eye, EyeOff } from 'lucide-react';
import { User } from '../types';

interface LoginPageProps {
  onLogin: (user: User, token: string) => void;
}

type Mode = 'login' | 'register' | 'recover';
type FieldErrors = { username?: string; password?: string };

const SUBTITLE: Record<Mode, string> = {
  login: 'Private Collection',
  register: 'Request Access',
  recover: 'Recover Access',
};

const inputClass =
  'w-full bg-transparent border-0 border-b border-outline-variant px-0 py-2 font-body-editorial text-[14px] leading-[22px] tracking-[0.25px] text-on-surface placeholder:text-on-surface-variant focus:outline-none focus:ring-0 focus:border-primary transition-colors duration-150 ease-out';

const labelClass =
  'font-label font-medium text-[10px] leading-[14px] tracking-[1.8px] uppercase text-on-surface-variant group-focus-within:text-on-surface transition-colors duration-150 ease-out';

const errorClass = 'font-body-editorial text-[12px] leading-[18px] tracking-[0.3px] text-error';

const linkClass =
  'font-body-editorial text-[12px] leading-[18px] tracking-[0.3px] text-on-surface underline underline-offset-4 hover:text-primary focus-visible:outline focus-visible:outline-1 focus-visible:outline-primary px-2 py-1 rounded-sm transition-colors duration-150 ease-out cursor-pointer';

export const LoginPage: React.FC<LoginPageProps> = ({ onLogin }) => {
  const [mode, setMode] = useState<Mode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const switchMode = (nextMode: Mode) => {
    setMode(nextMode);
    setErrors({});
    setFormError('');
    setPassword('');
    setShowPassword(false);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    const nextErrors: FieldErrors = {};
    if (!username.trim()) {
      nextErrors.username = mode === 'login' ? 'Please enter your username to continue.' : 'Please choose a member username.';
    }
    if (!password) {
      nextErrors.password = mode === 'login' ? 'Please enter your password.' : 'Please create a password (at least 8 characters).';
    } else if (mode === 'register' && password.length < 8) {
      nextErrors.password = 'Please create a password (at least 8 characters).';
    }
    setErrors(nextErrors);
    if (nextErrors.username || nextErrors.password) return;

    setIsSubmitting(true);
    try {
      const res = await fetch(mode === 'login' ? '/api/auth/login' : '/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok || !payload?.token || !payload?.user) {
        setFormError(payload?.error || 'Access denied.');
        return;
      }
      onLogin(payload.user as User, String(payload.token));
    } catch {
      setFormError('Request failed. Try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const submitLabel = isSubmitting
    ? mode === 'login' ? 'Entering Space...' : 'Creating Space...'
    : mode === 'login' ? 'Enter Space' : 'Create Account';

  return (
    <div className="fixed inset-0 z-[100] overflow-y-auto bg-surface text-on-surface font-body-editorial antialiased selection:bg-primary selection:text-on-primary">
      <div className="min-h-full flex flex-col justify-between px-6 py-8">
        {/* Quiet top bar */}
        <header className="w-full max-w-5xl mx-auto flex items-center justify-between">
          <span className="font-mono-editorial text-[11px] leading-[16px] uppercase tracking-widest text-on-surface-variant">
            Archive · 01
          </span>
          <span className="font-mono-editorial text-[11px] leading-[16px] tracking-[0.4px] uppercase text-on-surface-variant">
            Invite Only
          </span>
        </header>

        {/* Centered Editorial Auth Frame */}
        <main className="w-full flex items-center justify-center py-12">
          <motion.section
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: [0.2, 0, 0, 1] }}
            aria-labelledby="moments-brand-title"
            className="w-full max-w-md bg-surface-container-low border border-outline-variant p-8 sm:p-12 flex flex-col gap-8"
          >
            {/* Brand Header */}
            <div className="flex flex-col items-center text-center gap-2">
              <h1
                id="moments-brand-title"
                className="font-display italic text-[32px] leading-[40px] tracking-[-0.25px] sm:text-[48px] sm:leading-[56px] sm:tracking-[-0.5px] text-on-surface"
              >
                Moments
              </h1>
              <span className="font-label text-[11px] leading-[16px] tracking-[2px] uppercase text-on-surface-variant">
                {SUBTITLE[mode]}
              </span>
            </div>

            <div className="w-8 h-px bg-outline-variant mx-auto" aria-hidden="true" />

            {mode === 'recover' ? (
              <div className="flex flex-col gap-6">
                <p className="font-body-editorial text-[14px] leading-[22px] tracking-[0.25px] text-on-surface-variant text-center text-pretty">
                  Password recovery is handled by your collection curator. Contact them to reset access credentials.
                </p>
                <div className="flex justify-center">
                  <button type="button" onClick={() => switchMode('login')} className={linkClass}>
                    Back to Sign In
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={submit} className="flex flex-col gap-6" autoComplete="on" noValidate>
                <label className="flex flex-col gap-1 w-full group">
                  <span className={labelClass}>Username</span>
                  <input
                    type="text"
                    name="username"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      setErrors((prev) => ({ ...prev, username: undefined }));
                    }}
                    placeholder={mode === 'login' ? 'Enter username' : 'Choose a username'}
                    className={inputClass}
                    autoFocus
                    autoComplete="username"
                    aria-invalid={Boolean(errors.username)}
                  />
                  {errors.username && <span role="alert" className={errorClass}>{errors.username}</span>}
                </label>

                <div className="flex flex-col gap-1 w-full group">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="moments-password" className={labelClass}>
                      Password
                    </label>
                    {mode === 'login' && (
                      <button type="button" onClick={() => switchMode('recover')} className={linkClass}>
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="relative flex items-center border-b border-outline-variant group-focus-within:border-primary transition-colors duration-150 ease-out">
                    <input
                      id="moments-password"
                      type={showPassword ? 'text' : 'password'}
                      name="password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setErrors((prev) => ({ ...prev, password: undefined }));
                      }}
                      placeholder={mode === 'login' ? 'Enter password' : 'Create a password'}
                      className="w-full bg-transparent border-0 px-0 py-2 pr-8 font-body-editorial text-[14px] leading-[22px] tracking-[0.25px] text-on-surface placeholder:text-on-surface-variant focus:outline-none focus:ring-0"
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                      aria-invalid={Boolean(errors.password)}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      aria-pressed={showPassword}
                      className="absolute right-0 inline-flex items-center justify-center p-1 text-on-surface-variant hover:text-on-surface focus-visible:outline focus-visible:outline-1 focus-visible:outline-primary rounded-sm transition-colors duration-150 ease-out cursor-pointer"
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  {errors.password && <span role="alert" className={errorClass}>{errors.password}</span>}
                </div>

                {formError && (
                  <div role="alert" className="border border-outline-variant bg-surface-container px-4 py-2 text-center">
                    <span className="font-body-editorial text-[12px] leading-[18px] tracking-[0.3px] text-error">{formError}</span>
                  </div>
                )}

                <div className="flex flex-col gap-4 pt-2">
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full bg-primary text-on-primary px-8 py-4 rounded-none uppercase font-label text-[13px] leading-[18px] tracking-[2.5px] font-semibold hover:bg-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:opacity-90 transition-colors duration-150 ease-out cursor-pointer disabled:opacity-50 disabled:cursor-wait"
                  >
                    {submitLabel}
                  </button>

                  <div className="flex items-center justify-center gap-1">
                    {mode === 'login' ? (
                      <>
                        <span className="font-body-editorial text-[12px] leading-[18px] tracking-[0.3px] text-on-surface-variant">
                          New collector?
                        </span>
                        <button type="button" onClick={() => switchMode('register')} className={linkClass}>
                          Register
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="font-body-editorial text-[12px] leading-[18px] tracking-[0.3px] text-on-surface-variant">
                          Already a member?
                        </span>
                        <button type="button" onClick={() => switchMode('login')} className={linkClass}>
                          Sign In
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </form>
            )}
          </motion.section>
        </main>

        {/* Quiet Footer */}
        <footer className="w-full max-w-5xl mx-auto flex items-center justify-center">
          <p className="font-body-editorial text-[12px] leading-[18px] tracking-[0.3px] text-on-surface-variant">
            Protected private gallery · Encrypted session
          </p>
        </footer>
      </div>
    </div>
  );
};
