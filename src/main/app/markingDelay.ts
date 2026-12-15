/**
 * V8's helper threads mark first on the web host (2026-12-14). A collection
 * of the whole heap marks everything alive, and with V8's marking task run at
 * once main did most of that itself, in steps back to back: on the hosted
 * client's four cores, 560 ms of collector over 650 ms, about once a minute.
 * Put off `web.markingDelayMs`, the task finds most of it marked. Nine
 * characters replayed on four cores under Node 22: 58 ms of main a collection
 * to 7, and the collection as long from start to end as before. Only on the
 * V8 it was measured on (12, Node 22's; 13 has no such flag), and only the
 * web host, whose V8 that is. See mudengine-session › `parts/hosts.md` ›
 * *A collection of the whole heap is marked by the helper threads*.
 */
import v8 from 'node:v8';

/** The V8 the delay was measured on: Node 22's. */
const MEASURED_V8 = 12;

/** What `putOffMarking` did, as a line for the client's own output. */
export function markingDelaySaid(flag: string | null, v8Version: string, delayMs: number): string {
  if (flag !== null) return `main's marking is put off for V8's helper threads (${flag})`;
  if (delayMs <= 0) return 'V8 marks as it does unasked (web.markingDelayMs is 0)';
  return `V8 ${v8Version} marks as it does unasked: web.markingDelayMs is measured on V8 ${MEASURED_V8} alone`;
}

/** The V8 flag that puts main's marking off `delayMs`, or null where this V8 is left as it is. */
export function markingDelayFlag(v8Version: string, delayMs: number): string | null {
  if (!Number.isFinite(delayMs) || delayMs <= 0) return null;
  if (Number(v8Version.split('.')[0]) !== MEASURED_V8) return null;
  return `--incremental-marking-task-delay-ms=${Math.round(delayMs)}`;
}

/** Puts main's marking off on this process's V8, and says what it did. */
export function putOffMarking(delayMs: number): string {
  const flag = markingDelayFlag(process.versions.v8, delayMs);
  if (flag !== null) v8.setFlagsFromString(flag);
  return markingDelaySaid(flag, process.versions.v8, delayMs);
}
