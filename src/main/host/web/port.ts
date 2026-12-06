/**
 * Where the web host listens, read in one place: the host itself, and the
 * start file, which asks `/health` there to learn that a downloaded build
 * came up (`update/supervise.ts`).
 */
import { EVERY_ADDRESS, LOOPBACK } from '../../app/addresses';

/** What a client that is not behind a proxy listens on: this machine only. */
export const DEFAULT_PORT = 8080;
export const DEFAULT_BIND = LOOPBACK;
/** The path that answers `HEALTH_OK` to anybody (`web/server.ts`), and nothing else. */
export const HEALTH_PATH = '/health';
export const HEALTH_OK = 'ok';

/** `MUDENGINE_PORT`, or the default; `0` asks the system for a free one. */
export function portFrom(env: NodeJS.ProcessEnv): number {
  const raw = (env['MUDENGINE_PORT'] ?? '').trim();
  if (raw.length === 0) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`MUDENGINE_PORT is "${raw}", which is not a port.`);
  }
  return port;
}

/** `MUDENGINE_BIND`, or the default. */
export function bindFrom(env: NodeJS.ProcessEnv): string {
  return (env['MUDENGINE_BIND'] ?? '').trim() || DEFAULT_BIND;
}

/**
 * Where `/health` is asked from this machine, or null where it cannot be
 * known before the client is up: the port is the system's to pick, or is not
 * a port at all (the web host says that itself and leaves).
 */
export function healthUrl(env: NodeJS.ProcessEnv): string | null {
  let port: number;
  try {
    port = portFrom(env);
  } catch {
    return null;
  }
  if (port === 0) return null;
  const bind = bindFrom(env);
  // Bound to every address, it answers on this machine's own; an IPv6 address goes in brackets.
  const host = bind === EVERY_ADDRESS ? LOOPBACK : bind === '::' ? '[::1]' : bind;
  return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}${HEALTH_PATH}`;
}
