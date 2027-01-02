/**
 * Not resting in the room that is about to fill — stepping next door first.
 *
 * A lair is dangerous for what it is about to contain, and every rest rule
 * before this one read only what the room held. Measured 2026-09-12: a
 * character won a fight, sat down at 20% in a room whose clock makes three
 * wererats every twenty seconds, and met them at 2%, twice. The clock is in
 * the realm's own data (`Rooms.Delay`, format 33). This refuses the rest
 * there, **peeks** into a neighbour the realm holds no lair in (`l <dir>`),
 * reads the peeked room as a different room, moves only into one that is
 * empty, rests there, and steps back when nothing else has the character.
 * The room the character came from is looked into first.
 * See `mudengine-automation` § *A rest is taken next door to a lair*.
 */
import type { CommandQueue } from './CommandQueue';
import { FollowersWait } from './FollowersWait';
import { lookAnswer } from './lookAnswer';
import { restWouldBreak } from './Recovery';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SafetyDecision } from '../../shared/automation';
import { NO_FIGHT_SIGNS, type CharacterState, type FightSigns } from '../../shared/character';
import type { AutomationConfig, CombatConfig, HealthConfig } from '../../shared/config';
import type { MobRule } from '../../shared/mobRules';
import { whileResting } from '../../shared/pills';
import { OPPOSITE, type Direction, type RoomId } from '../../shared/world';
import type { SessionModule } from './Module';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';

export interface RestAwayPlanner {
  here(): RoomId | null;
  /** The room's effective respawn clock in seconds; null for a room with no lair or no clock. */
  lairClock(room: RoomId): number | null;
  /** Adjacent rooms that make no monsters: plain exits first, then rooms no monster group reaches. */
  neighbours(room: RoomId): { direction: Direction; to: RoomId; name: string }[];
  /**
   * The room's own spell that hurts the character as it stands, named, or
   * null (`RoomHazards.roomHurts`; for damage the world database does not
   * list, the phrase saying so): such a room is `LeaveHarm`'s to leave
   * (todo 20261103-0140-01), and none is stepped into or back into for a rest.
   */
  roomHurts(room: RoomId): string | null;
  moveInFlight(): boolean;
  /**
   * The walk: `marching`, `held` (for the rest, say), or null for none. A
   * held walk may step out to rest, and plans on from wherever the rest ends
   * (`Walker.onward`), so a step back would race the walk's first step.
   */
  walk(): 'marching' | 'held' | null;
  /** A lap running, held or not: it plans its own leg from wherever the rest ends. */
  looping(): boolean;
  /** An escape in flight or awaiting its answer. */
  busy(): boolean;
  /**
   * Why the client moves the character nowhere on its own, or null: following
   * a leader, or nothing taking it anywhere (`Travel.stayingReason`).
   */
  stayingReason(): string | null;
}

export interface RestAwayEvents {
  notice?: NoticeSink;
  decided?(decision: SafetyDecision): void;
  /** A fight the state stopped showing (`fightSigned`); omitted, the state alone. */
  signs?: FightSigns;
}

/** What `consider` decided about this status line's rest. */
export type RestAwayVerdict = 'not-mine' | 'took-over' | 'rest-here';

type Phase =
  | { kind: 'idle' }
  | { kind: 'peeking'; from: RoomId; direction: Direction; to: RoomId; name: string; since: number }
  | { kind: 'moving'; from: RoomId; direction: Direction; to: RoomId; since: number }
  | { kind: 'resting'; from: RoomId; at: RoomId; back: Direction; held: boolean };

const ACTION = 'rest away';
const AWAY: DecisionKind = 'rest-away';

/** What a reload hands `RestAway`: its block, the master switch, and the monster rows. */
export type RestAwaySettings = Pick<AutomationConfig, 'health' | 'enabled'> & {
  combat: Pick<CombatConfig, 'mobRules'>;
};

export class RestAway implements SessionModule {
  private phase: Phase = { kind: 'idle' };
  /** Directions peeked from the room the character stands in that were not safe. */
  private tried = new Map<RoomId, Set<Direction>>();
  /** The lair the refusal was said in, so a listing repeat does not restate it. */
  private saidIn: RoomId | null = null;
  /** A lair with no safe neighbour, where resting was allowed and said once. */
  private allowedIn: RoomId | null = null;
  /** The lair and reason a rest here was kept to, said once for each. */
  private stayingSaid: string | null = null;
  /** The room the character last stood in, and the one it stood in before that. */
  private lastHere: RoomId | null = null;
  private cameFrom: RoomId | null = null;
  /** After a step, the monsters that follow are waited for; fed by `noteRoom`, read by `Recovery` too. */
  private readonly followers = new FollowersWait();

  constructor(
    private settings: RestAwaySettings,
    private readonly queue: CommandQueue,
    private readonly planner: RestAwayPlanner,
    private readonly events: RestAwayEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  configure(settings: RestAwaySettings): void {
    this.settings = settings;
  }

  private get config(): HealthConfig {
    return this.settings.health;
  }

  private get enabled(): boolean {
    return this.settings.enabled;
  }

  /** The monster rows, read as `Recovery` reads them, so the two refusals agree. */
  private get mobRules(): readonly MobRule[] {
    return this.settings.combat.mobRules;
  }

  /**
   * Whether the monsters that followed the last step may still be walking in
   * (`FollowersWait`): no look next door goes out, and `Recovery` proposes no
   * rest, until they have had the time.
   */
  get followed(): boolean {
    return this.followers.awaited(this.now());
  }

  reset(): void {
    this.phase = { kind: 'idle' };
    this.tried.clear();
    this.saidIn = null;
    this.allowedIn = null;
    this.stayingSaid = null;
    this.lastHere = null;
    this.cameFrom = null;
    this.followers.reset();
  }

  /**
   * Every status line, told whether `Recovery` would sit the character down
   * on it. `took-over` means the rest here is refused and this is stepping
   * out; `rest-here` means the room is a lair and no neighbour is safe, so
   * the rest may go ahead where it is, said once; `not-mine` is every other
   * room.
   */
  consider(state: CharacterState, wantsRest: boolean): RestAwayVerdict {
    if (!this.enabled || !this.config.restNextDoor) return 'not-mine';
    if (state.phase !== 'in-game') return 'not-mine';
    const here = this.planner.here();

    switch (this.phase.kind) {
      case 'peeking':
        return this.peeking(state, here);
      case 'moving':
        return this.moving(here);
      case 'resting':
        return this.resting(state, wantsRest, here);
      case 'idle':
        break;
      default: {
        const unreachable: never = this.phase;
        return unreachable;
      }
    }

    if (!wantsRest || here === null) return 'not-mine';
    // A room that hurts is left at any health, rest or none (`LeaveHarm`).
    if (this.planner.roomHurts(here) !== null) return 'not-mine';
    const seconds = this.lairClock(here);
    if (seconds === null) return 'not-mine';
    if (this.allowedIn === here) return 'rest-here';
    // `Recovery` refuses these itself; nothing steps out of a fight either.
    if (this.monstersHere(state)) return 'took-over';
    // Nor is the room next door looked into before what followed the last step has walked in.
    if (this.followed) return 'took-over';
    if (this.walkedOn()) return 'took-over';
    /*
     * Stepping out is moving, and only a character the client is taking
     * somewhere moves; a follower's leader decides (the user, 2026-10-03:
     * festus joined a party with automation off, turned it on, and stepped
     * out of the room to rest, leaving the party).
     */
    const staying = this.planner.stayingReason();
    if (staying !== null) {
      this.sayStaying(here, seconds, staying);
      return 'rest-here';
    }

    const tried = this.tried.get(here) ?? new Set<Direction>();
    /*
     * The room the character walked in from first: it was just walked through,
     * while a room further on may hold monsters the character has not seen
     * (the user, 2026-10-10: rayzor stepped north out of 1/9468 into a room
     * off his loop, with 1/9467 behind him). Never a room whose own spell
     * hurts: the river is wide.
     */
    const ways = this.planner
      .neighbours(here)
      .filter((way) => !tried.has(way.direction) && this.planner.roomHurts(way.to) === null);
    const next = ways.find((way) => way.to === this.cameFrom) ?? ways[0];
    if (next === undefined) {
      this.allowedIn = here;
      this.events.notice?.(
        t('automation.restAway.noSafeRoom', { seconds: Math.round(seconds) }),
        AWAY,
        {
          topic: 'rest-place',
          look: 'rest',
          text: t('pills.restNoSafeRoom'),
          end: whileResting(state)
        }
      );
      this.events.decided?.({
        at: this.now(),
        action: ACTION,
        because: t('automation.restAway.becauseClock', { seconds: Math.round(seconds) }),
        acted: false,
        refused: t('automation.restAway.refusalNoSafeRoom')
      });
      return 'rest-here';
    }
    if (this.saidIn !== here) {
      this.saidIn = here;
      this.events.notice?.(
        t('automation.restAway.refusingHere', { seconds: Math.round(seconds), name: next.name }),
        AWAY,
        {
          topic: 'rest-place',
          look: 'rest',
          text: t('pills.restElsewhere', { name: next.name }),
          // Up while the next room is looked into and walked to, and over once the rest starts there.
          end: () => {
            const off = !this.enabled || !this.config.restNextDoor;
            if (off || this.phase.kind === 'resting') return 'over';
            return this.phase.kind === 'idle' ? 'settling' : 'up';
          }
        }
      );
    }
    this.queue.enqueue({
      command: `l ${next.direction}`,
      priority: 'probe',
      coalesceKey: 'rest:peek',
      decision: AWAY,
      expiresAt: this.now() + tuning().rest.peekMs,
      reason: t('automation.restAway.reasonPeek', { name: next.name })
    });
    this.phase = {
      kind: 'peeking',
      from: here,
      direction: next.direction,
      to: next.to,
      name: next.name,
      since: this.now()
    };
    return 'took-over';
  }

  /** The lair's clock in seconds where it is within the setting, else null: no room to rest in. */
  private lairClock(here: RoomId): number | null {
    const clock = this.planner.lairClock(here);
    return clock !== null && clock <= this.config.restNextDoorMinutes * 60 ? clock : null;
  }

  /** What `Recovery` refuses a rest for: nothing looks or steps next door for a rest either. */
  private monstersHere(state: CharacterState): boolean {
    return restWouldBreak(state, this.events.signs ?? NO_FIGHT_SIGNS, this.mobRules, this.now());
  }

  /**
   * Something else has the character: a move on the wire, a walk, an escape.
   * Two steps on the wire together are read as each other's answers
   * (2026-10-01: a lap's `n` read the room a rest step reached).
   */
  private walkedOn(): boolean {
    const marching = this.planner.walk() === 'marching';
    return this.planner.moveInFlight() || marching || this.planner.busy();
  }

  /** The peek's answer: a room read as a different room, and whether anything is in it. */
  private peeking(state: CharacterState, here: RoomId | null): RestAwayVerdict {
    if (this.phase.kind !== 'peeking') return 'not-mine';
    const { from, direction, to, name, since } = this.phase;
    if (here !== from) {
      this.phase = { kind: 'idle' };
      return 'not-mine';
    }
    const seen = lookAnswer(state, direction, since);
    if (seen === 'dark') {
      // Nobody can say who is there: not proven safe, so not entered.
      this.markTried(from, direction);
      this.events.notice?.(t('automation.restAway.peekDark', { name }), AWAY);
      this.phase = { kind: 'idle' };
      return 'took-over';
    }
    if (seen !== null) {
      const present = seen.occupants.map((who) => who.name);
      if (present.length === 0) {
        /*
         * A monster that moved in during the look: nothing steps out of a
         * fight, and it would follow. Festus left four on the Lorthan River
         * this way and was followed to the room he rested in (2026-11-17).
         */
        if (this.monstersHere(state)) {
          this.events.notice?.(t('automation.restAway.monstersCame'), AWAY);
          this.phase = { kind: 'idle' };
          return 'took-over';
        }
        // A walk that began during the look has the character, or nothing takes it anywhere now.
        if (this.walkedOn() || this.planner.stayingReason() !== null) {
          this.phase = { kind: 'idle' };
          return 'took-over';
        }
        this.events.notice?.(t('automation.restAway.stepping', { direction, name }), AWAY);
        this.queue.enqueue({
          command: direction,
          priority: 'movement',
          coalesceKey: 'rest:step',
          decision: AWAY,
          expiresAt: this.now() + tuning().rest.peekMs,
          reason: t('automation.restAway.reasonStep', { name })
        });
        this.phase = { kind: 'moving', from, direction, to, since: this.now() };
        return 'took-over';
      }
      this.markTried(from, direction);
      this.events.notice?.(
        t('automation.restAway.notSafe', { name, who: present.join(', ') }),
        AWAY
      );
      this.phase = { kind: 'idle' };
      return 'took-over';
    }
    if (this.now() - since > tuning().rest.peekMs) {
      // Nothing answered the look: not proven safe, so not entered.
      this.markTried(from, direction);
      this.events.notice?.(t('automation.restAway.peekUnanswered', { name }), AWAY);
      this.phase = { kind: 'idle' };
      return 'took-over';
    }
    return 'took-over';
  }

  private moving(here: RoomId | null): RestAwayVerdict {
    if (this.phase.kind !== 'moving') return 'not-mine';
    const { from, direction, to, since } = this.phase;
    if (here === to) {
      this.phase = { kind: 'resting', from, at: to, back: OPPOSITE[direction], held: false };
      this.events.decided?.({
        at: this.now(),
        action: ACTION,
        because: t('automation.restAway.becauseStepped', { direction }),
        acted: true
      });
      return 'not-mine';
    }
    if (here !== null && here !== from) {
      // Landed somewhere else: the realm moved the character, or a door
      // refused; wherever this is, it is not the lair.
      this.phase = { kind: 'idle' };
      return 'not-mine';
    }
    if (this.now() - since > tuning().session.retreatPatienceMs) {
      this.markTried(from, direction);
      this.events.notice?.(t('automation.restAway.stepUnanswered', { direction }), AWAY);
      this.phase = { kind: 'idle' };
      return 'took-over';
    }
    return 'took-over';
  }

  /**
   * Rested next door. Steps back only when nothing else has the character:
   * a lap plans its own leg from wherever it stands, and a walk is somebody
   * else's destination.
   */
  private resting(state: CharacterState, wantsRest: boolean, here: RoomId | null): RestAwayVerdict {
    if (this.phase.kind !== 'resting') return 'not-mine';
    const { from, at, back } = this.phase;
    if (wantsRest || state.vitals.resting) return 'not-mine';
    /*
     * A monster walking in ends the rest too, so no wish to rest is not yet
     * rested: the fight is fought here and the rest finished before the step
     * back. Rayzor stepped back into the nanati lair half-rested, a bladesman
     * swinging at Yang beside him, and the sorceress came in (2027-01-01).
     */
    if (this.monstersHere(state)) {
      if (!this.phase.held) {
        this.phase = { ...this.phase, held: true };
        this.events.notice?.(
          t('automation.restAway.backFight', { direction: back }),
          'rest-away-back-dropped'
        );
      }
      return 'not-mine';
    }
    this.phase = { kind: 'idle' };
    if (this.planner.roomHurts(from) !== null) return 'not-mine';
    /*
     * The way back leads out of the room rested in and nowhere else. Yang
     * rested in Lagoon, Reef, was moved to the Temple by `sys go sil` during
     * the rest, and stepped `sw` there; the refusal ended a walk (2026-12-14).
     */
    if (here === null) {
      return this.notBack(t('automation.restAway.backUnknown', { direction: back }));
    }
    if (here !== at) return this.notBack(t('automation.restAway.backMoved', { direction: back }));
    if (this.planner.walk() !== null) {
      return this.notBack(t('automation.restAway.backWalk', { direction: back }));
    }
    if (this.planner.looping() || this.planner.moveInFlight()) return 'not-mine';
    if (this.planner.stayingReason() !== null) return 'not-mine';
    this.events.notice?.(
      t('automation.restAway.steppingBack', { direction: back }),
      'rest-away-back'
    );
    this.queue.enqueue({
      command: back,
      priority: 'movement',
      coalesceKey: 'rest:step',
      decision: 'rest-away-back',
      expiresAt: this.now() + tuning().rest.peekMs,
      reason: t('automation.restAway.reasonBack')
    });
    return 'not-mine';
  }

  /**
   * Every changed state, ahead of every gate `consider` sits behind: a walk
   * sends its next step from the line it arrives on, so a room seen only by
   * `consider` can be two back. A room unresolved breaks the chain. And the
   * wait for what follows a step is counted from the line the room arrived on.
   */
  noteRoom(state: CharacterState): void {
    this.followers.note(state, this.now());
    const here = this.planner.here();
    if (here === this.lastHere) return;
    this.cameFrom = here === null ? null : this.lastHere;
    this.lastHere = here;
  }

  /** The step back not taken, recorded with why. */
  private notBack(why: string): RestAwayVerdict {
    this.events.notice?.(why, 'rest-away-back-dropped');
    return 'not-mine';
  }

  private sayStaying(here: RoomId, clock: number, why: string): void {
    const key = `${here}|${why}`;
    if (this.stayingSaid === key) return;
    this.stayingSaid = key;
    const seconds = Math.round(clock);
    this.events.notice?.(t('automation.restAway.staying', { seconds, why }), AWAY);
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: t('automation.restAway.becauseClock', { seconds }),
      acted: false,
      refused: why
    });
  }

  private markTried(room: RoomId, direction: Direction): void {
    const set = this.tried.get(room) ?? new Set<Direction>();
    set.add(direction);
    this.tried.set(room, set);
  }
}
