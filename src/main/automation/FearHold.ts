/**
 * No heal, blessing or cure while the server refuses casts for fear
 * (todo 20261227-2200-01). Stock MajorMUD answers every spell sent while
 * afraid `You are too afraid!` and takes no mana (Soul on themajorbbs,
 * 2026-12-28 UTC: 22 heals in 105 s, every one refused); GreaterMUD's rule is
 * on `afraid-refused`. Nothing is held until a cast is refused for fear. A
 * wear-off line, any one, ends the hold, and so does `tuning.spells.fearProbeMs`
 * without one, so a missed wear-off costs one cast a probe and never the heals
 * for good. `mudengine-automation` › parts/recovery.md.
 */
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';

/** Why a hold ended: a spell wore off, or the probe time passed without one. */
export type FearHoldEnd = 'wore-off' | 'probe';

export class FearHold {
  /** When a cast was last refused for fear; null while nothing is held. */
  private since: number | null = null;

  constructor(
    private readonly ended: (why: FearHoldEnd) => void,
    private readonly now: () => number = () => Date.now()
  ) {}

  /**
   * Every block. `castAnswered` is whether a cast was waiting for its answer
   * when this block came: a refusal is the cast's only then.
   */
  onBlock(block: Block, castAnswered: boolean): void {
    if (block.type === 'afraid-refused' && castAnswered) this.since = this.now();
    // Any spell ending may be the fear's; a cast still refused sets the hold again.
    else if (block.type === 'user-buff-expired' && this.since !== null) this.end('wore-off');
  }

  /** Whether a cast sent now would be refused for fear. */
  holds(): boolean {
    if (this.since === null) return false;
    if (this.now() - this.since < tuning().spells.fearProbeMs) return true;
    this.end('probe');
    return false;
  }

  reset(): void {
    this.since = null;
  }

  private end(why: FearHoldEnd): void {
    this.since = null;
    this.ended(why);
  }
}
