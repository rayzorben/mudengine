/**
 * Where a step that moves by script or spell landed: a draw, a portal, a room
 * script with conditions or a chance. The world database names one landing and
 * the server can put the character in a room whose name and exits several
 * rooms share (orohost's `dig grave` lands in 1/9478, one of 44 named Musty
 * Grottos, where gmud.zip's spell 5078 says 1/9462). `rm` places it, or on a
 * realm with none, a step that tells the rooms apart. A draw, a condition or
 * a chance landing elsewhere is planned again from there; a plain portal
 * landing elsewhere stops as a wrong room. The why is `mudengine-automation`
 * › `parts/walking.md`.
 */
import type { CharacterState } from '../../../shared/character';
import { gatesWords } from '../../../shared/gateWords';
import { roomAddress, type RouteStep } from '../../../shared/world';
import { t } from '../../app/i18n';
import { byChance } from './ChanceWays';
import type { WalkerEvents, WalkInFlight } from './ports';
import { scriptGated } from './RoomCommands';

/**
 * Whether landing somewhere other than `step.to` is the step working rather
 * than the route lost: the plan admitted it could not predict the landing.
 */
export function landsUnpromised(step: RouteStep): boolean {
  return step.scatter !== undefined || scriptGated(step);
}

/**
 * Whether the realm's locate word went out; `notice` is said only when it did.
 * The one ask, shared with the waits after a fight or another mover's step
 * (`Holds.placed`); each caller keeps its own once-per-wait marker.
 */
export function askWhere(
  events: Pick<WalkerEvents, 'locate' | 'notice'>,
  quiet: boolean,
  notice: string
): boolean {
  if (events.locate?.() !== true) return false;
  if (!quiet) events.notice?.(notice);
  return true;
}

/** Whether the step is answered by the room a script or spell puts the character in. */
function movesByScript(step: RouteStep): boolean {
  return step.direction === 'portal' || landsUnpromised(step);
}

export class Landings {
  /**
   * When this step last asked where it landed, and in which arrival, or null.
   * A moment rather than a flag: the walk has to wait for the answer as well
   * as ask (2026-09-14, the walk asked and stopped on the next status line,
   * before `rm` was answered). One ask an arrival: `rm` places the room, and
   * where the realm has none each step taken to find out is a new arrival.
   */
  private asked: { at: number; arrival: number } | null = null;

  constructor(
    private readonly events: Pick<WalkerEvents, 'locate' | 'notice'>,
    private readonly walk: Pick<WalkInFlight, 'quiet' | 'step'>
  ) {}

  /** A step went out: its `rm` is its own. */
  sent(): void {
    this.asked = null;
  }

  /**
   * One ask when the step in flight lands where the client cannot place it:
   * `rm`, or on a realm with none a step that tells the rooms apart
   * (`PlacingStep`), and again from each room such a step reaches still
   * unplaced. True while the answer is awaited. Said on the first ask only.
   */
  ask(state: CharacterState): boolean {
    const step = this.walk.step();
    if (step === undefined) return false;
    if (!movesByScript(step) || roomAddress(state.room) !== null) return false;
    if (this.asked?.arrival === state.room.arrival) return true;
    if (this.asked !== null ? this.events.locate?.() !== true : !this.askFirst(step)) return false;
    this.asked = { at: Date.now(), arrival: state.room.arrival };
    return true;
  }

  /** Whether an ask went out within `ms`: the step's deadline waits for the room it brings. */
  askedIn(ms: number): boolean {
    return this.asked !== null && Date.now() - this.asked.at < ms;
  }

  private askFirst(step: RouteStep): boolean {
    const notice =
      step.scatter !== undefined
        ? t('automation.walk.scatteredUnplaced', { spellName: step.scatter.landing.name })
        : t('automation.walk.landingUnplaced', { command: step.command });
    return askWhere(this.events, this.walk.quiet(), notice);
  }

  /** What is said when `step` put the character in `roomName` rather than `step.to`. */
  elsewhere(step: RouteStep, roomName: string): string {
    if (step.scatter !== undefined) {
      return t('automation.walk.scattered', { spellName: step.scatter.landing.name, roomName });
    }
    const gates = step.requirement?.gates ?? [];
    // A condition the client could not read chose the branch; a chance landed elsewhere.
    if (gates.length > 0 && !byChance(step)) {
      return t('automation.walk.gateMissed', { condition: gatesWords(gates, t), roomName });
    }
    return t('automation.walk.landedElsewhere', {
      command: step.command,
      stepName: step.name,
      roomName
    });
  }
}
