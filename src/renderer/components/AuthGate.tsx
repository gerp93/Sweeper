import { FormEvent, ReactNode, useCallback, useEffect, useState } from 'react';
import logo from '../assets/logo.png';
import { isWebMode } from '../utils/platform';
import { SIGN_IN_REQUIRED, UNAUTHORIZED_EVENT, webLogin } from '../webApi';

type GateState = 'checking' | 'login' | 'ok' | 'unreachable';

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * In the desktop app's own window (Local mode) this renders its children untouched. On a Sweeper server it first
 * asks whether the session is signed in, and shows the sign-in form when it is not. Nothing of the app is shown,
 * and nothing is requested, until the server has accepted the password.
 */
export default function AuthGate({ children }: { children: ReactNode }) {
  const web = isWebMode();
  const [state, setState] = useState<GateState>(web ? 'checking' : 'ok');
  const [session, setSession] = useState(0);
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState('');

  const check = useCallback(async () => {
    setState('checking');
    try {
      await window.electronAPI.app.getVersion();
      setState('ok');
    } catch (err) {
      const text = message(err);
      if (text === SIGN_IN_REQUIRED) setState('login');
      else {
        setDetail(text);
        setState('unreachable');
      }
    }
  }, []);

  useEffect(() => {
    if (!web) return;
    void check();
    const onUnauthorized = () => {
      setPassword('');
      setState('login');
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    // Retry by itself while the server is unreachable (it may be restarting after an update).
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [web, check]);

  useEffect(() => {
    if (state !== 'unreachable') return;
    const timer = setTimeout(() => void check(), 15000);
    return () => clearTimeout(timer);
  }, [state, check]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError('');
    const problem = await webLogin(password);
    setBusy(false);
    if (problem) {
      setError(problem);
      return;
    }
    setPassword('');
    setSession((n) => n + 1); // remount the app so every page loads fresh
    setState('ok');
  };

  if (state === 'ok') return <div key={session}>{children}</div>;

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div className="card" style={{ width: '100%', maxWidth: 360, textAlign: 'center' }}>
        <img src={logo} alt="Sweeper" width={56} height={56} />
        <h1 style={{ fontSize: 22, margin: '12px 0 4px' }}>Sweeper</h1>
        {state === 'checking' && <p className="text-muted">Connecting to the server…</p>}
        {state === 'unreachable' && (
          <>
            <p className="amount-negative" style={{ fontSize: 13 }}>
              {detail}
            </p>
            <p className="text-muted" style={{ fontSize: 12 }}>
              Trying again every 15 seconds.
            </p>
            <button className="btn" onClick={() => void check()}>
              Try again
            </button>
          </>
        )}
        {state === 'login' && (
          <form onSubmit={(e) => void submit(e)} style={{ textAlign: 'left' }}>
            <label className="field" style={{ display: 'block' }}>
              <span style={{ fontSize: 13 }}>Password</span>
              <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                <input
                  type={shown ? 'text' : 'password'}
                  autoComplete="current-password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button type="button" className="btn" onClick={() => setShown((v) => !v)} aria-label={shown ? 'Hide password' : 'Show password'}>
                  {shown ? 'Hide' : 'Show'}
                </button>
              </div>
            </label>
            {error && (
              <p className="amount-negative" style={{ fontSize: 13 }}>
                {error}
              </p>
            )}
            <button className="btn btn-primary" type="submit" disabled={busy || !password} style={{ marginTop: 12, width: '100%' }}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
