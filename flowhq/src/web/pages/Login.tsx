import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Lock, Mail } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { BRAND } from '@core/brand';
import { Logo } from '../components/layout/Shell';
import { Button, Input } from '../components/ui/primitives';

// what came back from Google when it did not end in a session
const PROBLEMS: Record<string, string> = {
  not_allowed: 'That Google account does not have access. Use the account you were given.',
  google_cancelled: 'Google sign-in was cancelled.',
  google_failed: 'Google sign-in did not work. Please try again.',
};

const GoogleMark = () => (
  <svg viewBox="0 0 48 48" className="h-[18px] w-[18px]" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

export function Login() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState(false);
  const [google, setGoogle] = useState(false);
  useEffect(() => {
    api<{ demo: boolean }>('/health').then((h) => setDemo(!!h.demo)).catch(() => null);
    document.title = `Sign in · ${BRAND.short}`;
    const problem = new URLSearchParams(window.location.search).get('error');
    if (problem) setError(PROBLEMS[problem] || PROBLEMS.google_failed!);
    // is Google offered? and a remembered device that lands here goes straight in
    api<{ google: boolean; signedIn: boolean }>('/auth/providers').then((p) => { setGoogle(!!p.google); if (p.signedIn && !problem) nav('/', { replace: true }); }).catch(() => null);
  }, [nav]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError('');
    try { await api('/auth/login', { method: 'POST', body: { email, password } }); qc.clear(); nav('/'); }
    catch (err) { setError(err instanceof ApiError ? err.message : 'Could not sign in'); }
    finally { setBusy(false); }
  };
  return (
    <div className="relative flex min-h-full items-center justify-center overflow-hidden bg-bg px-4">
      <div className="bg-grid pointer-events-none absolute inset-0 opacity-40 [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_70%)]" />
      <div className="pointer-events-none absolute left-1/2 top-1/3 h-[420px] w-[620px] -translate-x-1/2 -translate-y-1/2"><div className="fhq-glow h-full w-full rounded-full bg-blue/20 blur-[120px]" /></div>
      <div className="relative w-full max-w-[380px]">
        <div className="fhq-scale-in mb-8 flex flex-col items-center gap-3 text-center">
          <Logo large />
          <p className="text-sm text-fg-2">The automation OS for your business</p>
        </div>
        <form onSubmit={submit} className="card fhq-scale-in space-y-4 p-6 shadow-pop" style={{ '--d': '120ms' } as React.CSSProperties}>
          {google && (
            <>
              <a href="/api/auth/google" className="press flex h-11 w-full items-center justify-center gap-2.5 rounded-lg border border-line-2 bg-surface text-[14.5px] font-semibold text-fg hover:bg-surface-2"><GoogleMark />Continue with Google</a>
              <div className="flex items-center gap-3 text-[12.5px] text-muted"><span className="h-px flex-1 bg-line" />or with a password<span className="h-px flex-1 bg-line" /></div>
            </>
          )}
          <div><label htmlFor="email" className="mb-1.5 block text-[13px] font-medium text-fg-2">Email</label><Input id="email" type="email" autoComplete="username" required icon={<Mail className="h-4 w-4" />} value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div><label htmlFor="password" className="mb-1.5 block text-[13px] font-medium text-fg-2">Password</label><Input id="password" type="password" autoComplete="current-password" required icon={<Lock className="h-4 w-4" />} value={password} onChange={(e) => setPassword(e.target.value)} /></div>
          {error && <p className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[13px] text-bad" role="alert">{error}</p>}
          <Button type="submit" variant="primary" className="w-full" loading={busy}>Sign in <ArrowRight className="h-4 w-4" /></Button>
        </form>
        {demo && <p className="mt-4 text-center text-[12.5px] text-muted">Demo: <span className="text-fg-2">admin@flowhq.demo</span> or <span className="text-fg-2">staff@flowhq.demo</span>, password <span className="text-fg-2">demo1234</span></p>}
      </div>
    </div>
  );
}
