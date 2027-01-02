/**
 * A message the client shows over the console while it is true (Ray,
 * 2027-01-01): what a module says with its notice (`Brief`), and what a window
 * draws (`Pill`). `MessagePills` in main keeps them; a message said once is
 * the window's own (`renderer/src/lib/saidPills.ts`). See `mudengine-ui` ›
 * *Every message the client says is a pill*.
 */
import { fightIsRunning, restingOrMeditating, type CharacterState } from './character';

/** What a pill is about. A newer message on a topic takes the older one's place. */
export type PillTopic =
  | 'bless-rest'
  | 'loop-health'
  | 'loop-mana'
  | 'rest-place'
  | 'heal-self'
  | 'heal-party'
  | 'attack'
  | 'room-spell'
  | 'search'
  | 'refill'
  | 'link'
  | 'gear';

/** The pill's colour and glyph, most urgent first: with several up, the first of these is shown. */
export const PILL_LOOKS = [
  'trouble',
  'hold',
  'wait',
  'rest',
  'search',
  'heal',
  'attack',
  'gear',
  'note'
] as const;
export type PillLook = (typeof PILL_LOOKS)[number];

/** Sorts the most urgent pill first. */
export const byUrgency = (a: { look: PillLook }, b: { look: PillLook }): number =>
  PILL_LOOKS.indexOf(a.look) - PILL_LOOKS.indexOf(b.look);

/** Where a short text counts down to `Pill.until`, in seconds. */
export const PILL_LEFT = '{left}';

export interface Pill {
  /** New for each message said, so a window knows one it has already opened. */
  id: number;
  topic: PillTopic;
  look: PillLook;
  /** The short version, drawn on one row. */
  text: string;
  /** The whole message, as it is recorded. */
  full: string;
  /** Said for the first time in a while, so it opens in full when it arrives. */
  opens: boolean;
  /** When it goes by the clock, or null while only the game ends it. */
  until: number | null;
}

/** No message up: what a fresh session starts with. */
export const NO_PILLS: readonly Pill[] = [];

/**
 * Whether a message is still true: `up`; `over`, and it goes now; or
 * `settling`, where it goes if nothing makes it true again within
 * `tuning.pills.settleMs`. A heal cast in the middle of a rest stands the
 * character up for a moment, which is not the rest being over.
 */
export type PillEnd = 'up' | 'settling' | 'over';

/** What a module says beside its notice to have it shown as a pill. */
export interface Brief {
  topic: PillTopic;
  look: PillLook;
  text: string;
  /** Asked on every state the character publishes. */
  end(state: CharacterState): PillEnd;
  /** How long it stays at most; omitted, as long as `end` says. */
  lastsMs?: number;
}

/** Up for the rest under way in `from`'s room: over on a step or a fight. */
export function whileResting(from: CharacterState): Brief['end'] {
  const { map, number } = from.room;
  return (state) => {
    if (restingOrMeditating(state.vitals)) return 'up';
    const moved = state.room.map !== map || state.room.number !== number;
    return moved || fightIsRunning(state) ? 'over' : 'settling';
  };
}

/** Up until the fight is over; settling before it starts, since the choice comes ahead of the attack. */
export function untilFightEnds(): Brief['end'] {
  let fought = false;
  return (state) => {
    if (!fightIsRunning(state)) return fought ? 'over' : 'settling';
    fought = true;
    return 'up';
  };
}
