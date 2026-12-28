/**
 * The connection's keys, for the character on screen: `Ctrl/Cmd Enter` only
 * ever dials, and `Alt H` or `Ctrl/Cmd Q` only ever hangs up (todo 04), so
 * neither pressed twice in a hurry undoes itself.
 * All three are chords, so they work with the caret in a chrome field too.
 */
import { useHotkeys } from './useHotkeys';
import { CLIENT_KEYS } from '@shared/keys';

/** `connect` is null while connected, when there is nothing to dial. */
export function useConnectionKeys(connect: (() => void) | null, hangUp: () => void): void {
  useHotkeys([
    // Unbound while connected, so Ctrl held by accident on Enter in the Talk
    // box still sends the line (Ray, 2026-12-27).
    ...(connect === null ? [] : [{ ...CLIENT_KEYS.connection, run: connect }]),
    { ...CLIENT_KEYS.hangUp, run: hangUp },
    { ...CLIENT_KEYS.hangUpQuit, run: hangUp }
  ]);
}
