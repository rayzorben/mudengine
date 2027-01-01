/**
 * The arbiter's vocabulary, and what it is currently doing.
 *
 * In `shared/` because three parties need it and they cannot all reach into the
 * main process: the queue enforces the priority order, a rule in the options
 * file *names* one of these bands, and the renderer draws the queue's state.
 *
 * It was previously defined twice — once as `PRIORITY` beside the queue, once
 * as a string union in `rules.ts` — which is the same mistake as holding two
 * representations of a direction: the two agree until one of them is edited.
 */
import { HELD_DEFAULTS, type ConfigSwitches, type HeldSwitches } from './automationSwitches';
import type { CharacterState } from './character';
import { samePace, UNKNOWN_PACE, type ExpPace } from './expPace';
import type { LaidSetting } from './extensions';
import type { RoundTiming } from './roundTiming';
import type { RuleFiring } from './rules';
import { NO_TASKS, type TaskView } from './tasks';

/**
 * Whether the chunk off the socket is read through. The server writes a round
 * as one chunk and repaints the prompt after every blow, so a cast or a rest
 * sent from a line in the middle of one is chosen on part of the round. Such
 * a send waits for the chunk's last line (`ChunkRead`).
 */
export interface ChunkGate {
  over(): boolean;
}

/** A gate for a caster built with no socket behind it: every line is the last. */
export const CHUNK_READ: ChunkGate = { over: () => true };

/**
 * Priority bands. Higher wins.
 *
 * `user` sits above everything automated, so a person typing is never queued
 * behind a bot's housekeeping.
 */
export const PRIORITY = {
  /** Get out. Nothing outranks this. */
  emergency: 100,
  combat: 80,
  /** Anything the person at the keyboard asked for, including login answers. */
  user: 60,
  /**
   * Looking at a player standing in this room, and the reprint asked for when
   * something walks in, and a light handed to a member who asked for one
   * (`LightGiver`). Above walking, so the look is answered, and the give lands,
   * in the room the player was seen in rather than in the next one. A raft's
   * `drop` too (`RaftDrop`): below walking, a walk's next step always went first.
   */
  look: 55,
  /**
   * Walking a planned route. Below the player, who may be steering; above the
   * housekeeping probe, because the walk is the current task and the probe is a
   * one-off that can wait a step. A `hide` between fights rides here too
   * (`AutoStealth`): below the step's band, a lap's next step always went first.
   */
  movement: 50,
  /** Asking the realm the questions that populate the HUD. */
  probe: 40,
  /** Keep-alive and other things worth doing only when nothing else is. */
  idle: 20
} as const;

export type Priority = keyof typeof PRIORITY;

/**
 * What a command carrying a credential is shown and written down as.
 *
 * Fixed width, so the length is not recorded either. Here rather than beside
 * either reader because there are two — the record (`Publisher.reportable`,
 * for the capture and the sent log) and the *queue*, whose pending intents the
 * Automation card and the status rail draw while they wait their turn. A
 * password that is masked in one and printed in the other is a password
 * written down.
 */
export const MASKED_COMMAND = '••••••••';

/** One intent waiting its turn. */
export interface PendingIntent {
  command: string;
  priority: Priority;
  /** Why it was proposed. This is the trace. */
  reason?: string;
  /** The player's own line, paced: a talk-box line of several commands (todo 04). */
  typed?: boolean;
}

export interface QueueSnapshot {
  depth: number;
  /** Sent and not yet acknowledged by a prompt. */
  inFlight: number;
  /** Standing down because the player is typing. */
  suppressed: boolean;
  pending: PendingIntent[];
}

export const EMPTY_QUEUE: QueueSnapshot = {
  depth: 0,
  inFlight: 0,
  suppressed: false,
  pending: []
};

/**
 * One command the arbiter actually put on the wire.
 *
 * A rule that fired is not the same as a command that was sent: an intent can
 * be coalesced away, expire, or be cancelled between the two. Recording the
 * send separately is what makes "why did the bot run?" answerable — the
 * firing says a rule decided, this says the decision reached the game.
 */
export interface SentCommand {
  at: number;
  command: string;
  priority: Priority;
  reason?: string;
}

/**
 * What automation has been doing. The decision trace, in one payload.
 *
 * `RuleFiring` is imported as a type only, and `rules.ts` imports `Priority`
 * from here the same way, so there is no runtime edge in either direction.
 */
/**
 * Something the client did, or refused to do, to keep a character alive.
 *
 * Separate from `firings` because it is not a rule: a safety action knows
 * things a rule cannot — whether a disconnect would be penalised, for instance
 * — and one of them does not produce a command at all, so it would never appear
 * in `sent` either.
 *
 * **"Why did the bot run?" has to be answerable from a trace**
 * (docs/legacy-assessment.md §6), and hanging up is the one decision with a
 * consequence nothing can undo. A refusal is recorded as well as an action:
 * somebody who turned a safety feature on and found it did nothing needs to see
 * that it *decided* not to, and why.
 */
export interface SafetyDecision {
  at: number;
  /** What was decided, in a word: `retreat`, `teleport`, `hang up`, `stand down` and the like. */
  action: string;
  /** What prompted it — the health, the number of attackers. */
  because: string;
  /** True when it acted; false when it refused. */
  acted: boolean;
  /** Why it refused, when it did. */
  refused?: string;
}

/**
 * How hurt the character is, as a fraction of maximum, for both safety nets:
 * the escape (`Travel.considerEscape`) and the hang-up.
 *
 * Unknown is not zero: a maximum that has not arrived yet must never trip a
 * safety net, for the same reason it must never paint a bar red — so an
 * unknown number is `null`, never a fraction that looks dire.
 */
export function healthFraction(state: CharacterState): number | null {
  return state.vitals.hp !== null && state.vitals.hpMax
    ? state.vitals.hp / state.vitals.hpMax
    : null;
}

/** `healthFraction` for mana: a class with no pool, or a sheet not yet read, is `null`. */
export function manaFraction(state: CharacterState): number | null {
  const { mana, manaMax } = state.vitals;
  return mana !== null && manaMax !== null && manaMax > 0 ? mana / manaMax : null;
}

/** The rounded percentage a safety notice reports, e.g. `43%`. */
export function percentText(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

/**
 * A fight auto-combat opened, or declined to open, and what decided it.
 *
 * The same shape and the same argument as {@link SafetyDecision}, applied to
 * the loudest thing in the client: **why the bot did *not* attack that** is a
 * question somebody asks several times an evening, and until this existed
 * there were eleven ways for `AutoCombat.engage` to decline and not one of them
 * said so. Answering it took replaying a recorded session through a bespoke
 * script and counting `rm` probes to work out whether a loop had been running.
 *
 * Recorded **only when the room held something it would otherwise have opened
 * on**, and only when the answer changes: a status line arrives every few
 * hundred milliseconds, and a trace with one line per prompt is the terminal
 * again — which is the thing every readout in this client exists instead of.
 */
export interface EngageDecision {
  at: number;
  /** The monster, as the room's own listing spelled it. */
  target: string;
  /** True when it swung; false when a gate stopped it. */
  acted: boolean;
  /** Which gate stopped it, when one did. */
  refused?: string;
  /**
   * Why *this* one, when it swung and the room held a choice.
   *
   * The refusals were written down first, because "why did it walk past" was
   * the question asked; "why did it hit the rat and not the ogre" is the
   * same question from the other side, and once the order stopped being the
   * room's listing it needed an answer that could be read back.
   */
  because?: string;
  /** The attack word it swung with, typed or chosen for this monster (todo 47). */
  attack?: string;
}

export interface AutomationSnapshot {
  /** False when `automation.enabled` is off: nothing here will act. */
  enabled: boolean;
  queue: QueueSnapshot;
  /** Newest first. */
  sent: SentCommand[];
  /** Newest first. Includes rules a guard rejected, and which guard. */
  firings: RuleFiring[];
  /** Newest first. What was done, or refused, to keep this character alive. */
  safety: SafetyDecision[];
  /** Newest first. What auto-combat opened on, or declined to and why. */
  engagements: EngageDecision[];
  /** Each installed extension's card view, by name (todo 84). */
  extensions: Record<string, unknown>;
  /** The settings extensions have in force over the character's own (todo 118). */
  laid: LaidSetting[];
  /** The Automations card's tasks, each with its switch and where it stands. */
  tasks: TaskView[];
  /** Nobody has pressed a key for `automation.afk.afterMinutes` (`Attendance`, todo 79). */
  away: boolean;
  /** Exp against the character's usual pace while nobody plays it (`ExpPaceWatch`). */
  pace: ExpPace;
  /** The switches the session holds, as the toolbar draws them (`SessionSwitches`). */
  held: HeldSwitches;
  /**
   * Auto-combat paused with its switch left on: a loop's run leg, a room the lap passes by,
   * a timed passage (`SessionSwitches.noteMoveOnly`). The toolbar draws the switch off while it holds.
   */
  combatPaused: boolean;
  /**
   * The switches the character's own file states, without an extension's laid over them; null
   * before a session has published. On the trace rather than the profile summary because the
   * trace is what crosses to a controller of a shared character, who has no profile of it.
   */
  file: ConfigSwitches | null;
  /** The room's rounds and off-rounds (todo 154); null before a round is seen this connection. */
  rounds: RoundTiming | null;
}

/**
 * Whether a trace says something a window reads of a character it does not
 * have on screen: `pace` for the tab's exp/hr pill and the `exp-slow` alert,
 * `away` for the desktop alerts. The rest of a trace is drawn by the
 * character's own cards, so main sends it only where those are up
 * (`WindowRegistry.toShowing`).
 */
export function readOffScreen(was: AutomationSnapshot | null, now: AutomationSnapshot): boolean {
  return was === null || was.away !== now.away || !samePace(was.pace, now.pace);
}

export const EMPTY_AUTOMATION: AutomationSnapshot = {
  enabled: false,
  away: false,
  pace: UNKNOWN_PACE,
  queue: EMPTY_QUEUE,
  sent: [],
  firings: [],
  safety: [],
  engagements: [],
  extensions: {},
  laid: [],
  tasks: [...NO_TASKS],
  held: HELD_DEFAULTS,
  combatPaused: false,
  file: null,
  rounds: null
};
