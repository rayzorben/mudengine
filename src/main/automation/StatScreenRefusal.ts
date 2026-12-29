/**
 * Whether the server refused a `train stats`, read from the prompt after its
 * echo. A prompt alone does not say so: a party leader is taken out of the
 * party before the form is drawn, and each *Yang is no longer following you.*
 * is followed by a prompt (OCI `2026-12-29_04-35-17_yin.mudcap.jsonl`
 * t=672669, the form at t=672692). Reading that prompt as the refusal sent
 * `party` into the family name. A refusal leaves the server at its prompt, so
 * it is one only behind *Your command had no effect.*, or where a prompt is
 * still the last thing read `train.screenMs` after the echo.
 */
import { tuning } from '../app/tuning';
import { isPrompt, type Block } from '../../shared/blocks';

export class StatScreenRefusal {
  private timer: NodeJS.Timeout | null = null;
  private atPrompt = false;

  constructor(private readonly refused: () => void) {}

  /** Whether the form may still be on its way, so a prompt says nothing yet. */
  get waiting(): boolean {
    return this.timer !== null;
  }

  /** The ask was echoed: the server has reached it. */
  start(): void {
    this.cancel();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.atPrompt) this.refused();
    }, tuning().train.screenMs);
  }

  /** A block read while `waiting`. The refusal's own sentence ends the wait: the prompt behind it answers. */
  read(block: Pick<Block, 'type'>): void {
    if (block.type === 'command-no-effect') return this.cancel();
    this.atPrompt = isPrompt(block.type);
  }

  /** The form came, or the ask was dropped. */
  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.atPrompt = false;
  }
}
