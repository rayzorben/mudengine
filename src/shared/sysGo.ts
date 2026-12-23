import type { RealmFamily } from './character';
import { phraseKey } from './world';

/**
 * The towns a realm's `sys go <word>` puts a player in, from wherever they
 * stand. Stock MajorMUD has four (the user, 2026-11-27); the sil, khaz and
 * lost landings are on OCI's wire (`2026-11-22_03-18-14_soul.log:970,993,1047`),
 * rhud only the user's word. GreaterMUD's `sys go` is a mudop's goto by map
 * and room (`SysCommand.cs` `GotoCommand`), so it has none, and Paradigm's is
 * unmeasured. The router takes one from the room each search starts in when
 * `automation.movement.sysGo` is on (`Traveller.sysGo`).
 */
export interface SysGoWay {
  /** What is typed, in full. */
  command: string;
  map: number;
  room: number;
}

/** Each family's ways; empty where the realm has none or none is measured. */
export const SYS_GO_WAYS: Record<RealmFamily, readonly SysGoWay[]> = {
  majormud: [
    { command: 'sys go sil', map: 1, room: 2189 },
    { command: 'sys go khaz', map: 6, room: 1249 },
    { command: 'sys go lost', map: 16, room: 426 },
    { command: 'sys go rhud', map: 2, room: 2519 }
  ],
  greatermud: [],
  paradigm: []
};

/** These ways' commands as phrases (`phraseKey`): portal steps no room says (`portalPhrasesOf`). */
export function townPhrases(ways: readonly SysGoWay[]): Set<string> {
  return new Set(ways.map((way) => phraseKey(way.command)));
}

/** Every family's `sys go` phrases, for a reader that does not know the realm. */
export const EVERY_TOWN_PHRASE: ReadonlySet<string> = townPhrases(
  Object.values(SYS_GO_WAYS).flat()
);

/**
 * The town a character at low health is put in where neither the character nor
 * the realm's `server.yaml` states a teleport command (`safety.fleeGoto`): the
 * family's first way, stock MajorMUD's `sys go sil`. Null where the family has
 * none or is unread. Rayzor and Yang died on MajorBBS with Auto-Teleport on
 * and no command stated (OCI, 2026-12-01).
 */
export function townTeleportOf(family: RealmFamily | null): string | null {
  return family === null ? null : (SYS_GO_WAYS[family][0]?.command ?? null);
}

/** The ways a walk may take on this realm with the switch at `on`; none while the family is unread. */
export function sysGoWaysOf(family: RealmFamily | null, on: boolean): readonly SysGoWay[] {
  return on && family !== null ? SYS_GO_WAYS[family] : [];
}

/** The town `command` puts a player in on this realm, or null where it is none of the family's ways. */
export function sysGoWayOf(family: RealmFamily | null, command: string): SysGoWay | null {
  if (family === null) return null;
  const typed = command.trim().toLowerCase();
  return SYS_GO_WAYS[family].find((way) => way.command === typed) ?? null;
}
