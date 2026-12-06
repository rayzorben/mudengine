/**
 * The window's two queues of console work (`lib/turns.ts`), each one console
 * at a time, the shown one first.
 *
 * `attaches`: each console's attach is asked for once the one before it has
 * answered. Asked at once they are answered in mount order, and an answer on
 * the player's client is about 0.75 MB (`logs/web.log`, 2026-12-06): with the
 * last tab shown, `npm run profile:ui -- --characters=7` (seven characters in
 * the realm and one offline, so eight tabs) had seven answers ahead of the
 * shown console's (2026-12-05).
 *
 * `restores`: each attach-time backscroll, up to `terminal.scrollback` lines,
 * is written sliced (`sliceLines`) after the one before it has been parsed,
 * so the window answers throughout (todo 02, 2026-09-23).
 *
 * See `mudengine-ui` › *A launch restores the shown console first*.
 */
import { turnQueue } from './turns';

/** Every console's attach is added in the commit that mounts them, so the choice waits for them all. */
export const attaches = turnQueue(queueMicrotask);

/** The window's one restore queue: every console in it shares the thread. */
export const restores = turnQueue();
