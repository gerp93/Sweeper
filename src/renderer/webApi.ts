// The page's API over HTTP, for web mode (a Sweeper server). In the desktop app the preload exposes
// window.electronAPI.<domain>.<method>, each calling the IPC channel "<domain>:<method>". The server answers the
// same channels at /api/rpc/<channel> (src/server/httpServer.ts), so this needs no list of methods: a Proxy turns
// any window.electronAPI.<domain>.<method>(...args) into that request. Adding a method to the shared handlers
// (src/main/core/handlers.ts) and the preload makes it work here with no change in this file.

type Api = Window['electronAPI'];

/** Fired when the server says the session is gone, so the page can show the sign-in form again. */
export const UNAUTHORIZED_EVENT = 'sweeper:unauthorized';
export const SIGN_IN_REQUIRED = 'Sign in required.';

interface RpcReply<T> {
  ok: boolean;
  result?: T;
  error?: string;
}

function post(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Sweeper': '1' },
    body: JSON.stringify(body),
  });
}

async function rpc<T>(channel: string, args: unknown[]): Promise<T> {
  let res: Response;
  try {
    res = await post(`api/rpc/${encodeURIComponent(channel)}`, args);
  } catch {
    throw new Error("Can't reach the Sweeper server.");
  }
  if (res.status === 401) {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new Error(SIGN_IN_REQUIRED);
  }
  const reply = (await res.json().catch(() => null)) as RpcReply<T> | null;
  if (!reply) throw new Error(`Unexpected reply from the server (${res.status}).`);
  if (!reply.ok) throw new Error(reply.error ?? 'The request failed.');
  return reply.result as T;
}

/** Signs in with the server's password. Resolves with an error message, or null on success. */
export async function webLogin(password: string): Promise<string | null> {
  let res: Response;
  try {
    res = await post('api/login', { password });
  } catch {
    return "Can't reach the Sweeper server.";
  }
  if (res.ok) return null;
  const reply = (await res.json().catch(() => null)) as RpcReply<never> | null;
  return reply?.error ?? `Sign-in failed (${res.status}).`;
}

export async function webLogout(): Promise<void> {
  try {
    await post('api/logout', []);
  } catch {
    /* the cookie is dropped on the next 401 anyway */
  }
}

// One shared event stream for the whole page, opened while something is listening.
const syncListeners = new Set<(result: never) => void>();
let source: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;

function openStream(): void {
  if (source || syncListeners.size === 0) return;
  const es = new EventSource('api/events');
  source = es;
  es.addEventListener('syncFinished', (e) => {
    try {
      const result = JSON.parse((e as MessageEvent<string>).data) as never;
      for (const listener of [...syncListeners]) listener(result);
    } catch {
      /* ignore a malformed event */
    }
  });
  es.onerror = () => {
    // EventSource retries dropped connections itself; a closed one (e.g. a 401) is retried here.
    if (es.readyState === EventSource.CLOSED) {
      source = null;
      if (!retry && syncListeners.size > 0) {
        retry = setTimeout(() => {
          retry = null;
          openStream();
        }, 3000);
      }
    }
  };
}

function closeStreamIfIdle(): void {
  if (syncListeners.size > 0) return;
  source?.close();
  source = null;
  if (retry) clearTimeout(retry);
  retry = null;
}

function onSyncFinished(callback: (result: never) => void): () => void {
  syncListeners.add(callback);
  openStream();
  return () => {
    syncListeners.delete(callback);
    closeStreamIfIdle();
  };
}

/** The same API the desktop preload exposes, over fetch and Server-Sent Events. */
export function createWebApi(): Api {
  const domain = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method) => {
          if (typeof method !== 'string') return undefined;
          if (name === 'simplefin' && method === 'onSyncFinished') return onSyncFinished;
          return (...args: unknown[]) => rpc(`${name}:${method}`, args);
        },
      }
    );
  return new Proxy(
    {},
    {
      get: (_target, name) => (typeof name === 'string' ? domain(name) : undefined),
    }
  ) as Api;
}
