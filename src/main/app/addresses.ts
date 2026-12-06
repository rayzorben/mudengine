import os from 'node:os';

/** This machine only: what a listener binds to when nothing says otherwise. */
export const LOOPBACK = '127.0.0.1';
/** Every IPv4 address this machine has. */
export const EVERY_ADDRESS = '0.0.0.0';

/**
 * The addresses another machine could use to reach a listener bound to `bind`,
 * when it is bound to all of them. `::` is every address of both families, and
 * an IPv6 one is written the way a URL wants it.
 */
export function reachableAddresses(bind: string): string[] {
  if (bind !== EVERY_ADDRESS && bind !== '::') return [bind];
  const found: string[] = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal) continue;
      if (entry.family === 'IPv4') found.push(entry.address);
      else if (bind === '::' && entry.family === 'IPv6' && !entry.address.startsWith('fe80')) {
        found.push(`[${entry.address}]`);
      }
    }
  }
  return found;
}
