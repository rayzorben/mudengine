/**
 * A loop that stopped on failed legs is tried again (todo 20261105-1440-02):
 * Rayzor stood in Dark Cavern for three hours after one refused leg, and Soul
 * for four after a teleport left him without a log raft. After
 * `tuning.loop.retryAfterMs`, out of a fight, the stopped lap is walked on from
 * where the character stands. What the way needs and a shop sells is collected
 * first, and from the second try the character first walks back to the last
 * room a leg was planned from. After `walk.retryFailedLoop` tries the stop is
 * restated as given up, which is the alert (`LoopProgress.gaveUp`).
 * `mudengine-automation` › `parts/loops.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { LoopProgress } from '../../shared/loops';
import type { RoomId } from '../../shared/world';

/** Collecting for the stopped lap: nothing is needed, a trip has the character, or why not. */
export type LapCollect =
  { kind: 'nothing' } | { kind: 'collecting'; items: string } | { kind: 'refused'; why: string };

export interface LoopRetryPorts {
  /** `walk.retryFailedLoop`: the tries a stopped loop is given; 0 for none. */
  tries(): number;
  /** The character as it stands, for the clock's own look. */
  state(): CharacterState;
  /**
   * Why a try cannot go now, or null: out of the realm or unplaced, automation
   * off, a fight, a move, a run, a trip, the party's wait.
   */
  held(state: CharacterState): string | null;
  /** Where the character stands; null while the client cannot place it. */
  here(): RoomId | null;
  /** A room as a person reads it. */
  roomName(room: RoomId): string;
  /** Collects what the way to the lap's stop needs (`Travel.collectForLap`). */
  collect(): LapCollect;
  /** Whether that trip still has the character. */
  collecting(): boolean;
  /** Walks to a room as a trip's leg; a refusal, or null once walking or already there. */
  walkTo(room: RoomId): string | null;
  walking(): boolean;
  /** Walks the stopped lap on from here; a refusal, or null once it runs. */
  resume(): string | null;
  /** Says why the stopped lap is not moving, in place of its last reason. */
  restate(reason: string): void;
  notice: NoticeSink;
}

/** Where a lap is on its list, which moves when it reaches a stop and walks on. */
type LapPlace = Pick<LoopProgress, 'stop' | 'laps'>;

type Phase =
  | { kind: 'idle' }
  /** Standing until `dueAt`, then try number `tried + 1`. */
  | { kind: 'waiting'; tried: number; dueAt: number }
  /** Try `tried`: a trip is getting what the way needs, and the lap is walked on when it ends. */
  | { kind: 'collecting'; tried: number }
  /** Try `tried`: walking back to where a leg was last planned from. */
  | { kind: 'walkingBack'; tried: number }
  /** Try `tried`, inside the resume: a lap that gives up again there is heard by `gaveUp`. */
  | { kind: 'resuming'; tried: number }
  /**
   * The lap walks again; the count is kept until it leaves `from`, having
   * reached a stop. `stopped` is a stop seen since that was not on failed legs.
   */
  | { kind: 'watching'; tried: number; from: LapPlace; stopped: boolean }
  /** Nothing tries again (`givenUp`). */
  | { kind: 'gaveUp' };

const DECISION = 'loop-retry';

export class LoopRetry {
  private phase: Phase = { kind: 'idle' };
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The lap as last published: its name, and its place for `watching`. */
  private lap: string | null = null;
  private place: LapPlace = { stop: 0, laps: 0 };
  /** Where this lap's last leg the walker took was planned from. */
  private plannedFrom: RoomId | null = null;
  /**
   * What has held a due step since it last went, each said once: a walk that
   * fights on the way flips between a fight and a move at every monster.
   */
  private heldFor: ReadonlySet<string> = new Set();

  constructor(
    private readonly ports: LoopRetryPorts,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** Whether a try is owed or under way, which Stop ends (`Travel.picksUp`). */
  get pending(): boolean {
    const { kind } = this.phase;
    return kind === 'waiting' || kind === 'collecting' || kind === 'walkingBack';
  }

  /** `LoopEvents.givenUp`. */
  givenUp(): boolean {
    return this.phase.kind === 'gaveUp';
  }

  /** `LoopEvents.legPlanned`. */
  legPlanned(from: RoomId | null): void {
    if (from !== null) this.plannedFrom = from;
  }

  /** `LoopEvents.gaveUp`: the lap stopped on failed legs, for the first time or on a try. */
  gaveUp(reason: string): void {
    this.owe('tried' in this.phase ? this.phase.tried : 0, reason);
  }

  /**
   * The lap published. Another lap's planned room is forgotten. A lap that
   * reached a stop after a try starts its count again, and so does one that
   * stopped for another reason and was walked on, which is Play or the
   * party's. A lap somebody else started, walked on or put down while a try
   * was owed is theirs.
   */
  onLap(progress: Pick<LoopProgress, 'status' | 'name' | 'stop' | 'laps'>): void {
    if (progress.name !== this.lap) {
      this.lap = progress.name;
      this.plannedFrom = null;
    }
    this.place = { stop: progress.stop, laps: progress.laps };
    const phase = this.phase;
    if (phase.kind === 'idle' || phase.kind === 'resuming') return;
    if (phase.kind === 'watching') {
      // A stop on failed legs is followed at once by `gaveUp`, which reads the count.
      if (progress.status === 'stopped') {
        this.phase = { ...phase, stopped: true };
        return;
      }
      const moved = progress.stop !== phase.from.stop || progress.laps !== phase.from.laps;
      if (progress.status === 'idle' || phase.stopped || moved) this.settle();
      return;
    }
    if (progress.status !== 'stopped') this.settle();
  }

  /** Every state: a wait that is over, a trip or a walk back that ended. */
  onCharacter(state: CharacterState): void {
    const phase = this.phase;
    switch (phase.kind) {
      case 'waiting':
        if (this.now() >= phase.dueAt && this.free(state)) this.attempt(phase.tried + 1);
        return;
      case 'collecting':
        if (!this.ports.collecting() && this.free(state)) this.resume(phase.tried);
        return;
      case 'walkingBack':
        if (!this.ports.walking() && this.free(state)) this.resume(phase.tried);
        return;
      case 'idle':
      case 'resuming':
      case 'watching':
      case 'gaveUp':
        return;
      default: {
        const never: never = phase;
        return never;
      }
    }
  }

  /**
   * A person stopped the character, or it died: no try follows. Said where
   * one was owed, since the transport showed Stop for it.
   */
  cancel(why: string): void {
    const owed = this.pending;
    this.settle();
    if (owed) this.ports.notice(t('automation.loopRetry.cancelled', { why }), DECISION);
  }

  /** A step the player typed landed: the character is theirs, as it is for a walk and a lap. */
  notePlayerMoved(): void {
    this.cancel(t('automation.walk.reasonPlayerTookOver'));
  }

  /** The session is closing: the wait's clock fires nothing after it. */
  dispose(): void {
    this.clearTimer();
  }

  /** Back to owing nothing. */
  private settle(): void {
    this.clearTimer();
    this.heldFor = new Set();
    this.phase = { kind: 'idle' };
  }

  /**
   * Whether the next step of a try may go. What holds it is said once for
   * each reason until the step goes, so a try that is due and does not go is
   * on the record. The step going is what says the hold is over.
   */
  private free(state: CharacterState): boolean {
    const why = this.ports.held(state);
    if (why === null) {
      this.heldFor = new Set();
      return true;
    }
    if (!this.heldFor.has(why)) {
      this.ports.notice(t('automation.loopRetry.held', { why }), DECISION);
      this.heldFor = new Set([...this.heldFor, why]);
    }
    return false;
  }

  /**
   * After `tried` tries the lap is stopped for `why`: wait for the next, or
   * give up. `unsaid` is a refusal nothing has said yet, the lap's own stop
   * having said every other; giving up says it in the restated stop.
   */
  private owe(tried: number, why: string, unsaid = false): void {
    this.clearTimer();
    this.heldFor = new Set();
    const tries = this.ports.tries();
    if (tried >= tries) {
      this.phase = { kind: 'gaveUp' };
      // With no try made the stop's own reason stands, and the alert reads it.
      if (tried === 1) this.ports.restate(t('automation.loopRetry.gaveUp.one', { why }));
      if (tried > 1) {
        this.ports.restate(t('automation.loopRetry.gaveUp.many', { tries: tried, why }));
      }
      return;
    }
    const wait = tuning().loop.retryAfterMs;
    this.phase = { kind: 'waiting', tried, dueAt: this.now() + wait };
    this.arm(wait);
    if (unsaid) this.ports.notice(t('automation.loopRetry.notResumed', { why }), DECISION);
    this.ports.notice(
      t('automation.loopRetry.waiting', {
        seconds: Math.round(wait / 1000),
        attempt: tried + 1,
        tries
      }),
      DECISION
    );
  }

  /**
   * The wait's own clock: a character standing in an empty room is sent no
   * state to be asked on. A try that cannot go yet is looked at again after
   * the same wait, and on every state before that.
   */
  private arm(wait: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onCharacter(this.ports.state());
      if (this.in('waiting') && !this.armed) this.arm(wait);
    }, wait);
  }

  /** Read afresh after a port ran, which can move the phase and the clock under its caller. */
  private in(kind: Phase['kind']): boolean {
    return this.phase.kind === kind;
  }

  private get armed(): boolean {
    return this.timer !== null;
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Try number `tried`. What the way needs comes first, since no plan from
   * anywhere goes without it. The first try then plans from here; a later one
   * walks back to where a leg was last planned from, the plan from here
   * having been refused.
   */
  private attempt(tried: number): void {
    this.clearTimer();
    const collect = this.ports.collect();
    if (collect.kind === 'collecting') {
      this.phase = { kind: 'collecting', tried };
      this.ports.notice(t('automation.loopRetry.collecting', { items: collect.items }), DECISION);
      return;
    }
    if (collect.kind === 'refused') {
      this.ports.notice(t('automation.loopRetry.notCollected', { why: collect.why }), DECISION);
    }
    const back = tried > 1 ? this.plannedFrom : null;
    if (back === null || back === this.ports.here()) {
      this.resume(tried);
      return;
    }
    const room = this.ports.roomName(back);
    const refused = this.ports.walkTo(back);
    if (refused !== null) {
      this.ports.notice(t('automation.loopRetry.noWalkBack', { room, why: refused }), DECISION);
      this.resume(tried);
      return;
    }
    this.phase = { kind: 'walkingBack', tried };
    this.ports.notice(t('automation.loopRetry.walkingBack', { room }), DECISION);
  }

  /**
   * Walks the lap on as try `tried`. A lap that gives up inside the resume is
   * `gaveUp`'s, which reads the count off this phase; a resume refused before
   * the lap ran is counted here.
   */
  private resume(tried: number): void {
    this.phase = { kind: 'resuming', tried };
    const refused = this.ports.resume();
    if (!this.in('resuming')) return;
    if (refused !== null) {
      this.owe(tried, refused, true);
      return;
    }
    this.phase = { kind: 'watching', tried, from: this.place, stopped: false };
  }
}
