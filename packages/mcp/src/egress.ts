const INSTALLED = Symbol.for('@wyreup/mcp/egress-installed');
const ORIGINAL = Symbol.for('@wyreup/mcp/egress-original-fetch');
// Mutable allowed-origin holder. The locked fetch reads this at call time so
// the worker can configure the trusted origins delivered in its IPC job
// without reinstalling the hook.
const ALLOWED = Symbol.for('@wyreup/mcp/egress-allowed-origin');
const MAX_REDIRECTS = 5;

export class EgressBlockedError extends Error {
  constructor(
    public readonly attempted: string,
    public readonly allowed: string,
  ) {
    super(`Egress blocked: ${attempted} (only ${allowed} allowed)`);
    this.name = 'EgressBlockedError';
  }
}

function normalizeOrigins(origins: string | readonly string[]): Set<string> {
  const values = typeof origins === 'string' ? [origins] : origins;
  return new Set(values.map((origin) => new URL(origin).origin));
}

function describeOrigins(origins: ReadonlySet<string>): string {
  return Array.from(origins).join(', ');
}

function toUrl(input: string | Request | URL): URL {
  if (input instanceof URL) return input;
  if (typeof input === 'string') return new URL(input);
  return new URL(input.url);
}

function withoutCrossOriginCredentials(init: RequestInit): RequestInit {
  const headers = new Headers(init.headers);
  headers.delete('authorization');
  headers.delete('cookie');
  headers.delete('proxy-authorization');
  return { ...init, headers };
}

export function installEgressLock(allowedOrigins: string | readonly string[]): void {
  const g = globalThis as unknown as Record<symbol, unknown>;
  const allowedAtInstall = normalizeOrigins(allowedOrigins);
  if (g[INSTALLED]) return;
  g[INSTALLED] = true;
  g[ORIGINAL] = globalThis.fetch;
  g[ALLOWED] = allowedAtInstall;
  const original = globalThis.fetch.bind(globalThis);

  const locked = async (
    input: string | Request | URL,
    init: RequestInit = {},
    hops = 0,
  ): Promise<Response> => {
    const allowed = g[ALLOWED] as Set<string>;
    const allowedDescription = describeOrigins(allowed);
    const url = toUrl(input);
    if (!allowed.has(url.origin)) {
      throw new EgressBlockedError(url.origin, allowedDescription);
    }

    const userRedirect = init.redirect ?? 'follow';
    const response = await original(input, { ...init, redirect: 'manual' });

    if (response.status >= 300 && response.status < 400) {
      if (userRedirect === 'manual') return response;
      if (userRedirect === 'error') throw new TypeError('redirect not allowed');
      if (hops >= MAX_REDIRECTS) {
        throw new EgressBlockedError('max-redirects', allowedDescription);
      }
      const loc = response.headers.get('location');
      if (!loc) return response;
      const next = new URL(loc, response.url);
      if (!allowed.has(next.origin)) {
        throw new EgressBlockedError(next.origin, allowedDescription);
      }
      const nextInit = next.origin === url.origin ? init : withoutCrossOriginCredentials(init);
      return locked(next, nextInit, hops + 1);
    }
    return response;
  };

  globalThis.fetch = locked;
}

/**
 * Replace the already-installed lock's trusted origins. The worker receives
 * these values over IPC from the parent rather than from its scrubbed
 * environment, so model downloads and Pro calls work without exposing an
 * env-controlled allowlist inside the process that holds the Pro key.
 */
export function setEgressAllowedOrigins(allowedOrigins: string | readonly string[]): void {
  const g = globalThis as unknown as Record<symbol, unknown>;
  if (!g[INSTALLED]) return;
  g[ALLOWED] = normalizeOrigins(allowedOrigins);
}

/** Backwards-compatible single-origin helper. */
export function setEgressAllowedOrigin(allowedOrigin: string): void {
  setEgressAllowedOrigins(allowedOrigin);
}

// Test-only escape: restores the original fetch and clears the install flag.
// Guarded so a third party importing the built bundle cannot disable the lock
// in production — it is inert unless a real test runner is active.
function isTestEnv(): boolean {
  return process.env['VITEST'] !== undefined || process.env['NODE_ENV'] === 'test';
}

export function _resetEgressLockForTests(): void {
  if (!isTestEnv()) return;
  const g = globalThis as unknown as Record<symbol, unknown>;
  if (g[ORIGINAL]) globalThis.fetch = g[ORIGINAL] as typeof fetch;
  delete g[INSTALLED];
  delete g[ORIGINAL];
  delete g[ALLOWED];
}
