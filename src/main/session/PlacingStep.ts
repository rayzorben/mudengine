/**
 * A lost character on a realm with no locate word takes a step (2026-11-11).
 * Stock MajorMUD has no `rm`, so the only way to place an unplaced character
 * is the chain of rooms it walks through (`parse/roomChain.ts`). A loop or
 * route waiting for that placement walks nothing, so nothing ever placed it:
 * Yang stood thirteen hours in a Sewer Tunnel, Intersection after a relogin.
 * This sends one printed exit per arrival, never in a fight, hurt, resting or
 * with a step unanswered. See `mudengine-automation` › `parts/loops.md` ›
 * *A lost loop asks where it is*.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CommandQueue } from '../automation/CommandQueue';
import type { RoomFind } from '../automation/LoopRetry';
import type { SessionModule } from '../automation/Module';
import type { Recovery } from '../automation/Recovery';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { Claims } from './Claims';
import type { Vocabulary } from './Vocabulary';
import {
  fightIsRunning,
  isBlinding,
  placedByServer,
  type CharacterState,
  type Room
} from '../../shared/character';
import type { HealthConfig } from '../../shared/config';
import { stillForEither } from '../../shared/stillness';
import { asDirection, OPPOSITE, roomId, type Direction } from '../../shared/world';
import type { ResolveGraph } from '../world/resolve';
import { tellingExit } from '../world/tellingExit';

export interface PlacingStepParts {
  /** The realm, whose rooms say which step tells the candidates apart. */
  readonly world: Pick<ResolveGraph, 'byId' | 'get'> | undefined;
  readonly tracker: Pick<CharacterTracker, 'current' | 'pendingMoves'>;
  readonly queue: Pick<CommandQueue, 'offer'>;
  readonly vocabulary: Pick<Vocabulary, 'locateWord'>;
  readonly claims: Pick<Claims, 'askWhereIAm'>;
  readonly recovery: Pick<Recovery, 'restInFlight'>;
  /** The character's rest floors, as the loop and the route hold on them. */
  readonly health: () => HealthConfig;
}

/** The step out of one arrival, and the exits already tried from it. */
interface Stepped {
  readonly arrival: number;
  readonly at: number;
  readonly tried: ReadonlySet<Direction>;
  /** The step that brought the character into the room it left. */
  readonly came: Direction | null;
  readonly direction: Direction;
}

export class PlacingStep implements SessionModule {
  private last: Stepped | null = null;
  /** Steps since the character was last placed. */
  private steps = 0;
  private saidGaveUp = false;
  /** When `find` last sent the realm's locate word; 0 for a word that did not go. */
  private askedAt = 0;

  constructor(
    private readonly parts: PlacingStepParts,
    private readonly notice: (message: string) => void
  ) {}

  /**
   * The lost lap's ask: the realm's locate word where it has one, else a
   * step. `LoopRunner` counts these against `maxLocates` itself.
   */
  locate(): void {
    const ask = this.parts.claims.askWhereIAm();
    if ('refused' in ask && ask.refused === 'unavailable') this.take();
  }

  /**
   * A walk's landing the client cannot place (`WalkerEvents.locate`): the
   * locate word, else at most `maxLocates` steps. True while either is on
   * its way, so the walk waits for the room it brings.
   */
  locateForWalk(): boolean {
    const ask = this.parts.claims.askWhereIAm();
    if ('asked' in ask) return true;
    return ask.refused === 'unavailable' && this.take(tuning().loop.maxLocates);
  }

  /**
   * A connection picked back up with a lap or route owed (`Travel.pickUpAfterLoss`),
   * asked on every line while unplaced: at most `maxLocates` steps.
   */
  step(): void {
    this.take(tuning().loop.maxLocates);
  }

  /**
   * The room found for a stopped lap's next try (`findingRoom`): the locate
   * word, else up to `loop.retrySteps` steps, a budget of its own from
   * `fresh`. A rest holds it only while health or mana is still coming back:
   * a character sat down at full never stands by itself.
   */
  find(fresh: boolean): RoomFind {
    if (fresh) this.reset();
    const { tracker, claims, vocabulary, health } = this.parts;
    const { vitals } = tracker.current;
    if (vocabulary.locateWord !== null) {
      if (fresh) this.askedAt = 'asked' in claims.askWhereIAm() ? Date.now() : 0;
      return Date.now() - this.askedAt < tuning().loop.locateWaitMs ? 'going' : 'spent';
    }
    const seated = vitals.resting || vitals.meditating;
    const margin = tuning().loop.resumeMarginWhenUncapped;
    const rested = seated && !stillForEither(vitals, health(), true, margin);
    const limit = tuning().loop.retrySteps;
    if (this.take(limit, rested)) return 'going';
    // A room too dark to read prints no exits, and waiting shows none.
    const waits = this.steps < limit && !isBlinding(tracker.current.room.light);
    return waits && this.holds(tracker.current, rested) ? 'waiting' : 'spent';
  }

  /** The character as published: placed, the budget starts over. */
  onCharacter(state: CharacterState): void {
    if (placedByServer(state.room)) this.reset();
  }

  reset(): void {
    this.last = null;
    this.steps = 0;
    this.saidGaveUp = false;
  }

  /**
   * One step out of an unplaced room, where the realm has no locate word.
   * Paced by the arrival: a step whose room has not come back is waited for
   * up to `loop.locateWaitMs`, then counted as refused (a closed door) and
   * another exit is tried. True while a step is on its way. `limit` is the
   * most steps since the character was placed; `rested` lets one sat down
   * with nothing left to recover stand up for it.
   */
  private take(limit = Infinity, rested = false): boolean {
    const state = this.parts.tracker.current;
    if (placedByServer(state.room) || this.parts.vocabulary.locateWord !== null) return false;
    if (this.holds(state, rested)) return false;
    const now = Date.now();
    const last = this.last;
    const sameRoom = last !== null && last.arrival === state.room.arrival;
    if (sameRoom && now - last.at < tuning().loop.locateWaitMs) return true;
    if (this.steps >= limit) {
      if (!this.saidGaveUp) {
        this.saidGaveUp = true;
        this.notice(t('session.loop.placingGaveUp', { steps: this.steps }));
      }
      return false;
    }
    const tried = sameRoom ? last.tried : new Set<Direction>();
    const came = sameRoom ? last.came : (last?.direction ?? null);
    const direction = this.telling(state.room, tried) ?? nextExit(state.room, tried, came);
    if (direction === null) return false;
    const arrival = state.room.arrival;
    const offered = this.parts.queue.offer({
      command: direction,
      priority: 'movement',
      coalesceKey: 'placing-step',
      expiresAt: now + tuning().loop.locateWaitMs,
      reason: t('session.loop.placingReason'),
      // Counted and said when it goes: one that expired in the queue tried nothing,
      // and one waiting is offered again on every line.
      onSent: () => {
        this.steps += 1;
        this.last = {
          arrival,
          at: Date.now(),
          tried: new Set([...tried, direction]),
          came,
          direction
        };
        this.notice(t('session.loop.placingStep', { direction }));
      }
    });
    return offered === 'queued' || offered === 'joined';
  }

  /**
   * The step that tells the room's candidates apart (`tellingExit`), where
   * the list is whole: `Room.candidates` is cut at `maxRoomCandidates`.
   */
  private telling(room: Room, tried: ReadonlySet<Direction>): Direction | null {
    const world = this.parts.world;
    if (world === undefined || room.candidates.length !== room.ambiguous) return null;
    const ids = room.candidates.map((candidate) => roomId(candidate.map, candidate.room));
    const direction = tellingExit(world, ids);
    return direction === null || tried.has(direction) ? null : direction;
  }

  /**
   * What keeps the character where it stands: a fight, a step still owed, a
   * rest asked for or under way, or health or mana under the floor the loop
   * and the route stop at. A blind step is the last thing a hurt character
   * should take. A dark room printed no exits, and a light is coming
   * (`Holds.holdForLight`).
   */
  private holds(state: CharacterState, rested = false): boolean {
    if (state.phase !== 'in-game' || fightIsRunning(state)) return true;
    if (isBlinding(state.room.light)) return true;
    if (!rested && (state.vitals.resting || state.vitals.meditating)) return true;
    if (this.parts.tracker.pendingMoves > 0 || this.parts.recovery.restInFlight) return true;
    const margin = tuning().loop.resumeMarginWhenUncapped;
    return stillForEither(state.vitals, this.parts.health(), false, margin);
  }
}

/**
 * A printed exit not yet tried from this arrival, avoiding the way back the
 * last step came so two rooms are not walked between; the way back only when
 * nothing else is left.
 */
function nextExit(
  room: Pick<Room, 'exits'>,
  tried: ReadonlySet<Direction>,
  came: Direction | null
): Direction | null {
  const open = room.exits
    .map((exit) => asDirection(exit.direction))
    .filter((direction): direction is Direction => direction !== null && !tried.has(direction));
  const back = came === null ? null : OPPOSITE[came];
  return open.find((direction) => direction !== back) ?? open[0] ?? null;
}
