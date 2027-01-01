/**
 * Drops a raft nothing ahead needs (Ray, 2026-12-29): a carried log raft takes
 * 125 off Stealth, so every `sn` is refused until it is gone, and it was
 * dropped by hand after each crossing. Two switches, both off as shipped:
 * `drop.raftToSneak`, once the character has been through the water with it
 * and is trying to sneak, and `drop.raftBeforeLoop`, as a loop is started.
 * What a raft is and whether the way ahead needs one is `RaftReads`
 * (`session/RaftNeeds.ts`). At a loop's start the lap waits for the drop,
 * since a leg planned with a raft carried goes down the river for free.
 * `mudengine-automation` › `parts/gear.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { holdsPerfectStealth } from '../../shared/abilities';
import type { Block } from '../../shared/blocks';
import { restingOrMeditating, type CharacterState } from '../../shared/character';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { dropListNames } from '../../shared/dropList';
import { bareName } from '../../shared/items';
import type { DropConfig, SupplyItem } from '../../shared/packConfig';
import type { QuestKeep } from '../../shared/questKeep';
import { stockCeiling, supplyFor } from '../../shared/supplies';
import { errorMessage } from '../../shared/values';
import type { RoomId, RouteStep } from '../../shared/world';
import { taken, type CommandQueue } from './CommandQueue';
import type { SessionModule } from './Module';

/** A raft in the pack, with how many of it. */
export interface CarriedRaft {
  id: number;
  name: string;
  copies: number;
}

/** The stop a lap heads for, and its rooms in the order walked, back to the first. */
export interface LapRooms {
  joins: RoomId;
  rooms: readonly RoomId[];
}

/** Where the character is going, as far as a raft is concerned. */
export interface WayAhead {
  /** Names the walk and the lap, so one is judged once. */
  key: string;
  /** What is left of the walk under way; empty standing still. */
  steps: readonly RouteStep[];
  /**
   * The lap's rooms, read when a raft is judged and not on every state; it
   * answers null where a stop is no room the realm knows. Null with no lap.
   */
  lap: (() => LapRooms | null) | null;
  /** The character has reached its loop, so the legs ahead are the lap's own. */
  onLap: boolean;
  /** What the lap keeps in the pack (`Loop.supplies`). */
  supplies: readonly SupplyItem[];
}

/** Why a raft stays: the way ahead goes through its water, or it could not be replaced or settled. */
export type RaftKept = 'way' | 'lap' | 'noShop' | 'noWayBack' | 'unread';

export interface RaftReads {
  /** The rafts carried, one row each; none for a pack nobody has listed. */
  rafts(state: CharacterState): readonly CarriedRaft[];
  /** Whether any of these rooms is one this raft protects its carrier in. */
  protects(raft: CarriedRaft, rooms: readonly RoomId[]): boolean;
  /** Whether any step left goes through such a room. */
  onTheWay(raft: CarriedRaft, steps: readonly RouteStep[]): boolean;
  /** Why it is still needed, or null where it can go. */
  judge(raft: CarriedRaft, state: CharacterState, ahead: WayAhead): Promise<RaftKept | null>;
}

export interface RaftDropParts {
  readonly queue: Pick<CommandQueue, 'offer' | 'cancel'>;
  readonly reads: RaftReads;
  readonly quests: QuestKeep;
  state(): CharacterState;
  settings(): {
    enabled: boolean;
    drop: Pick<DropConfig, 'raftToSneak' | 'raftBeforeLoop'>;
    sneak: boolean;
    supplies: readonly SupplyItem[];
    /** The names auto-loot takes (`loot.items`): a raft among them would be picked up again. */
    loot: readonly string[];
  };
  /** The room stood in; null while a move is unanswered or the client cannot place it. */
  here(): RoomId | null;
  /** Whether the character goes its own way: no leader, no trip, no escape. */
  free(): boolean;
  /** A walk or a lap is under way. */
  moving(): boolean;
  /** Where the character is going; null where it is not `free` or a route stopped part way. */
  ahead(): WayAhead | null;
  notice: NoticeSink;
}

/** A loop's start waiting for the rafts to go. */
interface Hold {
  readonly loop: string;
  readonly ahead: WayAhead;
  readonly go: () => void;
  readonly timer: NodeJS.Timeout;
  /** The raft whose `drop` is out, and the copies it was sent at. */
  asked: CarriedRaft | null;
}

/** What a raft was judged for, and until when a raft kept stays so. */
interface Judged {
  key: string;
  until: number;
}

/** A raft nothing ahead needs, until its `drop` has gone out. */
interface Cleared {
  ahead: WayAhead;
  reason: string;
  /** The rooms walked since may answer differently, so it is judged again after this. */
  until: number;
}

/** Why a raft stays, and whether that holds for as long as the way does. */
interface Kept {
  words: string;
  lasts: boolean;
}

const KIND: DecisionKind = 'drop-raft';
const COALESCE = 'drop-raft:';

export class RaftDrop implements SessionModule {
  /** The rafts carried through a room they protect in, by row. */
  private readonly used = new Set<number>();
  /** An `sn` was refused with a raft carried, so the player is trying to sneak. */
  private triedToSneak = false;
  /**
   * The lap a raft is still owed to, one started where nothing could be
   * dropped (a fight, a rest): `next` until it is running, then its key.
   */
  private owedTo: string | null = null;
  private hold: Hold | null = null;
  /** What each raft was judged for last, so one way is judged once; an answer still out included. */
  private readonly judged = new Map<number, Judged>();
  /** The way each raft was last seen to be needed on, so a line that moves nothing reads no rooms. */
  private readonly looked = new Map<number, string>();
  /** The room last read for `used`. */
  private stoodIn: RoomId | null = null;
  /**
   * The rafts judged needless and not dropped yet. A walk sends its next step
   * while one is judged, and nothing is dropped with a move unanswered, so the
   * `drop` goes from the next room, ahead of the step out of it: Yang's was
   * taken back ten times in 95 s (OCI, 2027-01-01).
   */
  private readonly cleared = new Map<number, Cleared>();
  /** Each raft kept and why, said once until it leaves the pack. */
  private readonly said = new Set<string>();

  constructor(private readonly parts: RaftDropParts) {}

  /** A loop's start waits on a drop, which Stop ends. */
  get holding(): boolean {
    return this.hold !== null;
  }

  reset(): void {
    this.letGo(t('session.walk.stoppedConnectionClosed'));
    this.forget();
  }

  dispose(): void {
    this.release();
  }

  /**
   * Another movement, a Stop or a death took the place of what a raft was to
   * be dropped for: a drop still queued is taken back, and a loop whose start
   * was waiting is not started, said with `reason`.
   */
  letGo(reason: string): void {
    const hold = this.hold;
    this.release();
    this.owedTo = null;
    this.judged.clear();
    this.cleared.clear();
    this.parts.queue.cancel((intent) => intent.coalesceKey?.startsWith(COALESCE) === true);
    if (hold === null) return;
    this.parts.notice(t('automation.drop.raftLoopOff', { loopName: hold.loop, reason }), KIND);
  }

  onBlock(block: Block): void {
    if (block.type !== 'user-sneak-failed' || this.triedToSneak) return;
    if (this.parts.reads.rafts(this.parts.state()).length > 0) this.triedToSneak = true;
  }

  /**
   * Before the loop named starts: true where its start waits for a raft to be
   * judged and dropped, and `go` starts it. In a fight or a rest nothing is
   * dropped, so the loop starts and the raft goes once that is over.
   */
  beforeLap(loop: string, ahead: WayAhead, go: () => void): boolean {
    this.letGo(t('session.loop.stoppedForLoop'));
    const state = this.parts.state();
    const { enabled, drop } = this.parts.settings();
    if (!enabled || !drop.raftBeforeLoop) return false;
    const [raft] = this.parts.reads.rafts(state);
    if (raft === undefined) return false;
    if (!this.parts.free()) {
      this.keep(raft, t('automation.drop.raftNotFree', { item: raft.name }));
      return false;
    }
    if (busyHere(state) || this.parts.here() === null) {
      this.owedTo = 'next';
      return false;
    }
    const timer = setTimeout(() => this.overdue(), tuning().drop.raftWaitMs);
    timer.unref?.();
    this.hold = { loop, ahead, go, timer, asked: null };
    this.parts.notice(t('automation.drop.raftChecking', { loopName: loop }), KIND);
    void this.shedForLap(this.hold);
    return true;
  }

  onCharacter(state: CharacterState): void {
    const rafts = this.parts.reads.rafts(state);
    const hold = this.hold;
    if (hold !== null) {
      const asked = hold.asked;
      // The `drop` was answered: the next raft, or the loop.
      if (asked !== null && copiesOf(rafts, asked) < asked.copies) {
        hold.asked = null;
        void this.shedForLap(hold);
      }
      return;
    }
    if (rafts.length === 0) return this.forget();
    const here = this.parts.here();
    if (here === null) return;
    if (here !== this.stoodIn) {
      for (const raft of rafts) if (this.parts.reads.protects(raft, [here])) this.used.add(raft.id);
      this.stoodIn = here;
    }
    const { enabled, drop, sneak } = this.parts.settings();
    if (!enabled || busyHere(state)) return;
    // With PerfectStealth `sn` never rolls, so a raft costs nothing (`SneakGiveUp`).
    const rolls = holdsPerfectStealth(state.abilities) !== true;
    const toSneak = drop.raftToSneak && rolls && (sneak || this.triedToSneak);
    if (this.owedTo === null && !toSneak) return;
    const ahead = this.parts.ahead();
    if (ahead === null) return;
    const forLap = this.owes(ahead) && drop.raftBeforeLoop;
    if (!forLap && !toSneak) return;
    for (const raft of rafts) {
      // Bought and not yet used, with no lap to say where the character goes: it is for a way to come.
      if (!forLap && !ahead.onLap && !this.used.has(raft.id)) continue;
      const item = raft.name;
      const reason = forLap
        ? t('automation.drop.raftBeforeLoop', { item })
        : t('automation.drop.raftToSneak', { item });
      this.consider(raft, state, ahead, here, reason);
    }
  }

  /** Whether a raft is owed to the lap ahead; the debt ends with that lap. */
  private owes(ahead: WayAhead): boolean {
    if (this.owedTo === null) return false;
    if (this.owedTo === 'next' && ahead.lap !== null) this.owedTo = ahead.key;
    if (this.owedTo !== ahead.key) this.owedTo = null;
    return this.owedTo !== null;
  }

  /** One raft, judged once for the way ahead, and dropped for `reason` where nothing on it needs one. */
  private consider(
    raft: CarriedRaft,
    state: CharacterState,
    ahead: WayAhead,
    here: RoomId,
    reason: string
  ): void {
    const { reads } = this.parts;
    if (this.dropCleared(raft)) return;
    const key = [raft.copies, ahead.key].join('|');
    const last = this.judged.get(raft.id);
    if (last?.key === key && Date.now() < last.until) return;
    const spot = [ahead.key, here, ahead.steps.length].join('|');
    if (this.looked.get(raft.id) === spot) return;
    if (reads.protects(raft, [here]) || reads.onTheWay(raft, ahead.steps)) {
      this.looked.set(raft.id, spot);
      return;
    }
    const judged: Judged = { key, until: Number.POSITIVE_INFINITY };
    this.judged.set(raft.id, judged);
    void this.settle(raft, state, ahead).then((kept) => {
      if (this.judged.get(raft.id) !== judged) return;
      if (kept !== null) {
        // The rooms walked since may answer differently: asked again after a while.
        if (!kept.lasts) judged.until = Date.now() + tuning().drop.raftAgainMs;
        this.keep(raft, kept.words);
        return;
      }
      const until = Date.now() + tuning().drop.raftAgainMs;
      this.cleared.set(raft.id, { ahead, reason, until });
      this.dropCleared(raft);
    });
  }

  /**
   * The `drop` of a raft judged needless, offered again until it is sent.
   * False where there is none, or the way has moved on and is to be judged afresh.
   */
  private dropCleared(raft: CarriedRaft): boolean {
    const cleared = this.cleared.get(raft.id);
    if (cleared === undefined) return false;
    const { ahead, reason, until } = cleared;
    if (Date.now() >= until || !this.stillAhead(raft, ahead)) {
      this.cleared.delete(raft.id);
      this.judged.delete(raft.id);
      return false;
    }
    if (this.mayDrop(raft)) this.drop(raft, reason, () => this.stillAhead(raft, ahead));
    return true;
  }

  /** Whether the character is still on the way judged, with none of the raft's water on what is left of it. */
  private stillAhead(raft: CarriedRaft, judged: WayAhead): boolean {
    const now = this.parts.ahead();
    return now !== null && now.key === judged.key && !this.parts.reads.onTheWay(raft, now.steps);
  }

  /** Every raft the lap does without, one at a time; then the loop starts. */
  private async shedForLap(hold: Hold): Promise<void> {
    const state = this.parts.state();
    const here = this.parts.here();
    const same = (): boolean =>
      this.hold === hold &&
      this.parts.free() &&
      !this.parts.moving() &&
      here !== null &&
      this.parts.here() === here;
    for (const raft of this.parts.reads.rafts(state)) {
      const kept = await this.settle(raft, state, hold.ahead);
      if (this.hold !== hold) return;
      if (kept !== null) {
        this.keep(raft, kept.words);
        continue;
      }
      // Moved by hand or by a leader while it was judged: the lap that starts here judges it again.
      if (!same()) {
        this.owedTo = 'next';
        break;
      }
      if (this.drop(raft, t('automation.drop.raftBeforeLoop', { item: raft.name }), same)) {
        hold.asked = raft;
        return;
      }
    }
    this.start(hold);
  }

  /** Why this raft stays, or null where it goes. */
  private async settle(
    raft: CarriedRaft,
    state: CharacterState,
    ahead: WayAhead
  ): Promise<Kept | null> {
    const item = raft.name;
    const quest = this.parts.quests.wantedBy(raft);
    if (quest !== null) {
      return { words: t('automation.quests.stillNeeds', { quest, item }), lasts: false };
    }
    const { supplies, loot } = this.parts.settings();
    const listed = [...supplies, ...ahead.supplies].filter((row) => stockCeiling(row) > 0);
    if (supplyFor(listed, item) !== null || dropListNames(loot, bareName(item))) {
      return { words: t('automation.drop.raftListed', { item }), lasts: false };
    }
    try {
      const why = await this.parts.reads.judge(raft, state, ahead);
      return why === null ? null : { words: keptWords(why, item), lasts: why === 'lap' };
    } catch (error) {
      const words = t('automation.drop.raftFailed', { item, error: errorMessage(error) });
      return { words, lasts: false };
    }
  }

  /**
   * One copy by its bare name, which every server reads. Whether the queue
   * took it; `stillFree` is asked again as the line goes. Above walking, so it
   * goes ahead of the step out of this room, and said once it has gone.
   */
  private drop(raft: CarriedRaft, reason: string, stillFree: () => boolean): boolean {
    const cleared = this.cleared.get(raft.id);
    const offered = this.parts.queue.offer({
      command: `drop ${raft.name}`,
      priority: 'look',
      coalesceKey: `${COALESCE}${raft.id}`,
      expiresAt: Date.now() + tuning().drop.expiresMs,
      reason,
      decision: KIND,
      stillWanted: () => stillFree() && this.mayDrop(raft),
      onSent: () => {
        this.cleared.delete(raft.id);
        this.parts.notice(reason, KIND);
      },
      // Thrown away by the server, so it is still to go.
      onFumbled: () => {
        if (cleared !== undefined) this.cleared.set(raft.id, cleared);
      }
    });
    if (taken(offered)) return true;
    this.keep(raft, t('automation.drop.raftRefused', { item: raft.name, why: offered }));
    return false;
  }

  /** Still carried, out of a fight, and not in its water. */
  private mayDrop(raft: CarriedRaft): boolean {
    const state = this.parts.state();
    const here = this.parts.here();
    if (here === null || busyHere(state) || this.parts.reads.protects(raft, [here])) return false;
    return copiesOf(this.parts.reads.rafts(state), raft) > 0;
  }

  private keep(raft: CarriedRaft, why: string): void {
    const key = `${raft.id}|${why}`;
    if (this.said.has(key)) return;
    this.said.add(key);
    this.parts.notice(why, KIND);
  }

  /** No answer in time: the loop starts, and the raft goes when it can. */
  private overdue(): void {
    const hold = this.hold;
    if (hold === null) return;
    this.owedTo = 'next';
    this.parts.notice(t('automation.drop.raftOverdue'), KIND);
    this.start(hold);
  }

  private start(hold: Hold): void {
    this.release();
    hold.go();
  }

  private release(): void {
    if (this.hold !== null) clearTimeout(this.hold.timer);
    this.hold = null;
  }

  private forget(): void {
    this.used.clear();
    this.said.clear();
    this.triedToSneak = false;
    this.owedTo = null;
    this.judged.clear();
    this.looked.clear();
    this.cleared.clear();
    this.stoodIn = null;
  }
}

/** A `drop` in a fight costs the round, and whether one breaks a rest is unmeasured (`AutoDrop`). */
function busyHere(state: CharacterState): boolean {
  return state.phase !== 'in-game' || state.inCombat || restingOrMeditating(state.vitals);
}

function copiesOf(rafts: readonly CarriedRaft[], raft: CarriedRaft): number {
  return rafts.find((each) => bareName(each.name) === bareName(raft.name))?.copies ?? 0;
}

function keptWords(why: RaftKept, item: string): string {
  switch (why) {
    case 'way':
      return t('automation.drop.raftKeptWay', { item });
    case 'lap':
      return t('automation.drop.raftKeptLap', { item });
    case 'noShop':
      return t('automation.drop.raftKeptNoShop', { item });
    case 'noWayBack':
      return t('automation.drop.raftKeptNoWayBack', { item });
    case 'unread':
      return t('automation.drop.raftKeptUnread', { item });
    default: {
      const never: never = why;
      return never;
    }
  }
}
