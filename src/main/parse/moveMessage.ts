/**
 * A monster's own movement sentence, read off the server's message table.
 *
 * `Monsters.[Move Msg]` names a row of three lines (`Message.cs`, *Movement
 * messages*): the room sees the monster enter, the room sees it leave, the
 * character it follows sees it come in behind. `build:messages` tags such a
 * row `move`, so `A barrow wight steps out of the shadows!` and `A shade
 * materializes in the room.` (Paradigm, OCI captures 2026-11) are arrivals,
 * which the frames in `patterns.ts` cannot be: the realm wrote the whole
 * sentence. See `mudengine-wire` › `parts/room.md`.
 */
import type { MessageHit } from '../../shared/messages';
import { DIRECTION_NAME } from '../../shared/world';

/** The two blocks a movement row becomes. */
export interface MoveReading {
  type: 'mob-arrives-room' | 'mob-leaves-room';
  groups: Record<string, string>;
}

/** The server's own article, which the room's listing never prints. */
const ARTICLE = /^(?:A|An|The) /;

const WAYS: ReadonlySet<string> = new Set([...Object.values(DIRECTION_NAME), 'above', 'below']);

/** A fill that is a way, `the` stepped over; null for any other fill. */
function wayOf(fill: string): string | null {
  const word = fill.replace(/^the /i, '').trim().toLowerCase();
  return WAYS.has(word) ? word : null;
}

/**
 * Whose fixed sentence this is: the row's own monster where it has one (`As
 * the Champion of Blood falls, …` is the greater hellion arriving, and the
 * line names only the champion). Several share a row (`The giant rat creeps
 * in after you!` is seven rats'), so the room settles it or nothing does: a
 * line two candidates could have printed names nobody. With no owner recorded,
 * whatever the room or the realm finds in the line.
 */
function ownerOf(hit: MessageHit, text: string, sources: MoverSources): string | null {
  const owners = hit.monsters;
  if (owners.length === 0) return sources.named(text.replace(ARTICLE, ''));
  if (owners.length === 1) return owners[0]!;
  const here = owners.filter((owner) => sources.listed(owner));
  return here.length === 1 ? here[0]! : null;
}

/** What can name the monster: a name found in the line, and whether the room lists one. */
export interface MoverSources {
  named(text: string): string | null;
  listed(name: string): boolean;
}

/**
 * The block a `move` row's line is, or null where the monster cannot be named.
 * A row whose `%s` took the name needs no lookup; a fixed one is its owner's
 * (`ownerOf`). The direction is the fill that is
 * a way, and is left out where the line states none: a fixed sentence is
 * printed for a walk-in and a spawn alike, so it is never `nowhere`.
 */
export function moveOfMessage(
  hit: MessageHit,
  text: string,
  sources: MoverSources
): MoveReading | null {
  if (hit.kind !== 'move') return null;
  const words = hit.fills.filter((fill, i) => hit.numeric[i] !== true && fill.length > 0);
  const way = words.map(wayOf).find((it) => it !== null) ?? null;
  const name = words.find((fill) => wayOf(fill) === null) ?? ownerOf(hit, text, sources);
  if (name === null || name === undefined) return null;
  const groups: Record<string, string> = { mob: name, message: String(hit.number) };
  if (way !== null) groups['direction'] = way;
  return { type: hit.role === 2 ? 'mob-leaves-room' : 'mob-arrives-room', groups };
}
