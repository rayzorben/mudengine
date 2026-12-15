/**
 * A run for health waits for one heal first (the user, 2026-12-15; Rayzor on
 * Paradigm): a round took him from 273 to 90 of 293, the godheal chosen at 176
 * was held for the chunk's end, the run went from the middle of the chunk and
 * stood the heal down, and he hung up at 32% with mana for six heals. Held
 * while this character's heal is due and the round has a cast, then while that
 * heal waits for its answer; let go once it is answered, so the run is decided
 * on the health it left, or at `tuning.session.healFirstMs`, on a clock of its
 * own. See `mudengine-automation` › parts/safety.md.
 */
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';

export interface HealFirstParts {
  readonly heal: {
    /** This character's own heal would go once the round has a cast (`AutoHeal`). */
    selfHealDue(state: CharacterState): boolean;
    /** This character's own heal left at or after `at`. */
    selfHealSentSince(at: number): boolean;
  };
  /** The one cast a round (`CastRound`). */
  readonly round: { unspent(): boolean; readonly answering: boolean };
  /** The hold ran out with no line to ask the run again: ask it now. */
  lapse(): void;
}

/**
 * `began` is a new hold, said once; `held` one already said; `lapsed` the
 * heal had its time and was not answered, said once; `free` lets the run decide.
 */
export type HealHold = 'began' | 'held' | 'lapsed' | 'free';

export class HealFirst {
  /** When this hold began; null for none since the last `drop`. */
  private since: number | null = null;
  /** The last answer `holds` gave held the run. */
  private held = false;
  /** The hold's time ran out; `lapsed` is said once. */
  private expired = false;
  private lapseSaid = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly parts: HealFirstParts) {}

  /**
   * Whether the run for health waits on the heal now. Asked only where health
   * is the run's one reason: a heal mends no company, mana or `escape` row.
   * One heal a hold: once it is answered, the run goes on the health it left.
   */
  holds(state: CharacterState, now: number): HealHold {
    const hold = this.decide(state, now);
    this.held = hold === 'began' || hold === 'held';
    if (!this.held) this.disarm();
    return hold;
  }

  /** The hang-up waits on the same heal (`Safety.waitForTheHeal`). */
  holding(now: number): boolean {
    return (
      this.held &&
      !this.expired &&
      this.since !== null &&
      now - this.since < tuning().session.healFirstMs
    );
  }

  /** Health back over the line, the run sent or the character staying: the next drop starts a new hold. */
  drop(): void {
    this.disarm();
    this.since = null;
    this.held = false;
    this.expired = false;
    this.lapseSaid = false;
  }

  private decide(state: CharacterState, now: number): HealHold {
    const { heal, round } = this.parts;
    if (this.since === null) {
      if (!heal.selfHealDue(state) || !round.unspent()) return 'free';
      this.since = now;
      this.arm();
      return 'began';
    }
    const sent = heal.selfHealSentSince(this.since);
    // Answered: the run decides on the health the heal left.
    if (sent && !round.answering) return 'free';
    if (this.expired || now - this.since >= tuning().session.healFirstMs) {
      this.expired = true;
      if (this.lapseSaid) return 'free';
      this.lapseSaid = true;
      return 'lapsed';
    }
    if (sent) return 'held';
    return heal.selfHealDue(state) && round.unspent() ? 'held' : 'free';
  }

  private arm(): void {
    this.disarm();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.expired = true;
      this.parts.lapse();
    }, tuning().session.healFirstMs);
  }

  private disarm(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}
