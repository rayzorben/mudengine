import type { CharacterState } from '@shared/character';
import type { ProfileSummary, SessionId, SessionSummary } from '@shared/ipc';

/** A character's name in the roster; its id where the roster has no such character. */
export function characterNameOf(
  sessions: readonly Pick<SessionSummary, 'id' | 'name'>[],
  id: SessionId
): string {
  return sessions.find((entry) => entry.id === id)?.name ?? id;
}

/**
 * The realm's roster, kept the same array for as long as its rows are equal.
 *
 * A character push is a structured clone, so `online` is a new array on every
 * status line whether or not anybody came or went, and everything keyed on it
 * redraws a list that did not change: the Realm card's sort and its table of
 * hundreds of rows (todo 744). Rows are compared on every field they carry,
 * so a field added to `Adventurer` is compared too; a field that is not
 * flat compares by reference and only ever costs a redraw, never a stale row.
 * The boss flags and summon charges are held still the same way, for the
 * Bosses card; they are a handful of rows, so they are compared whole.
 */
export function keepRoster(previous: CharacterState, next: CharacterState): CharacterState {
  const online =
    next.online !== previous.online && sameRows(previous.online, next.online)
      ? previous.online
      : next.online;
  const spawns =
    JSON.stringify(previous.spawns) === JSON.stringify(next.spawns) ? previous.spawns : next.spawns;
  return online === next.online && spawns === next.spawns ? next : { ...next, online, spawns };
}

function sameRows<T extends object>(a: readonly T[], b: readonly T[]): boolean {
  return (
    a.length === b.length &&
    a.every((row, at) => {
      const other = b[at];
      return other !== undefined && sameFields(row, other);
    })
  );
}

function sameFields<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}

/**
 * The characters on disk with no tab open: what closing a tab left behind,
 * offered back by the palette and by the rail's *New character* menu.
 */
export function closedCharacters<T extends Pick<ProfileSummary, 'loaded'>>(
  profiles: readonly T[]
): T[] {
  return profiles.filter((profile) => !profile.loaded);
}

/**
 * This install's own characters, in rail order: the tabs the rail draws, drags
 * and counts `Alt 1` to `Alt 9` over. A character another player shares sits
 * apart from them (`RemoteTabs`).
 */
export function ownTabs<T extends Pick<SessionSummary, 'remote'>>(roster: readonly T[]): T[] {
  return roster.filter((entry) => entry.remote === null);
}
