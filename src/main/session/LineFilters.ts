/**
 * The player's line filters, applied to each framed line before anything
 * reads it: a filtered line is not classified, not painted and not acted on.
 * A line a filter names as the one above its own is held, with the tail,
 * until the next line decides it or `tuning.session.filterHoldMs` passes;
 * then it is published as it came. The session log and the capture are fed
 * from the decoded stream, so they keep every line, and each line left out is
 * recorded by its filter's name.
 *
 * See `mudengine-session` › `parts/terminal.md` › *A filtered line is left
 * out before anything reads it*.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { plainText, type FramedLine, type LineTokenizer } from '../net/LineTokenizer';
import type { NoticeSink } from '../../shared/decisionSettings';
import {
  activeFilters,
  filterAnswer,
  type ActiveFilter,
  type LineFilter
} from '../../shared/filters';
import type { Paint } from './Paint';
import type { TerminalFeed } from './TerminalFeed';

/** What the filters stand in front of: the tail's source, the feed and the paint. */
export interface FilterParts {
  readonly tokenizer: Pick<LineTokenizer, 'buffered'>;
  readonly feed: Pick<TerminalFeed, 'partial' | 'filtered' | 'packet' | 'heldSince'>;
  readonly paint: Pick<Paint, 'afterChunk' | 'lineFramed'>;
}

/** A line to read: classified, fed and acted on (`SessionManager.publishLine`). */
export type PublishLine = (framed: FramedLine, at: number) => void;

interface Held {
  framed: FramedLine;
  plain: string;
  at: number;
  /** The packet it was framed in: it answers no command sent after that one. */
  packet: number;
  timer: NodeJS.Timeout;
}

export class LineFilters {
  private filters: ActiveFilter[] = [];
  /** The line waiting for the one under it. */
  private held: Held | null = null;

  constructor(
    private readonly parts: FilterParts,
    private readonly publish: PublishLine,
    /** Recorded and not printed (`line-filtered`): a notice a minute would bury the console. */
    private readonly notice: NoticeSink
  ) {}

  /** The player's list changed. A line held for the old list is decided by the new one. */
  configure(filters: readonly LineFilter[]): void {
    this.filters = activeFilters(filters);
  }

  /** A framed line arrived: left out, held for the next line, or published. */
  line(framed: FramedLine, at: number): void {
    const plain = plainText(framed);
    const above = this.take();
    const answer = filterAnswer(this.filters, plain, above?.plain ?? null);
    if (above !== null) {
      if (answer.kind === 'drop' && answer.withAbove) this.leaveOut(above.framed, answer.by);
      else this.publishHeld(above);
    }
    switch (answer.kind) {
      case 'drop':
        this.leaveOut(framed, answer.by);
        return;
      case 'hold':
        this.held = { framed, plain, at, packet: this.parts.feed.packet, timer: this.clock() };
        return;
      case 'pass':
        this.publish(framed, at);
        return;
      default: {
        const never: never = answer;
        return never;
      }
    }
  }

  /**
   * The unterminated tail after a chunk. While a line is held the tail waits
   * with it, since painting it would put it ahead of the held line.
   */
  partial(pending: string): void {
    if (this.held === null) this.parts.feed.partial(pending);
  }

  /** A new connection: a line held from the last one is let go. */
  reset(): void {
    this.take();
  }

  dispose(): void {
    this.take();
  }

  private leaveOut(framed: FramedLine, by: string): void {
    this.notice(t('notices.session.filters.leftOut', { name: by }), 'line-filtered');
    this.parts.paint.lineFramed();
    this.parts.feed.filtered(framed.text, framed.terminator);
  }

  /** A held line no filter took, read as of the packet it came in. */
  private publishHeld(held: Held): void {
    this.parts.feed.heldSince(held.packet, () => this.publish(held.framed, held.at));
  }

  /** The held line, no longer held, with its clock stopped. */
  private take(): Held | null {
    const held = this.held;
    this.held = null;
    if (held !== null) clearTimeout(held.timer);
    return held;
  }

  /**
   * The line under a held one never came: the held line is published as it
   * came, then the tail that waited behind it is fed and painted, outside any
   * chunk.
   */
  private clock(): NodeJS.Timeout {
    const timer = setTimeout(() => {
      const held = this.take();
      if (held === null) return;
      this.notice(t('notices.session.filters.heldShown'), 'line-filtered');
      this.publishHeld(held);
      this.parts.feed.partial(this.parts.tokenizer.buffered);
      this.parts.paint.afterChunk(Date.now());
    }, tuning().session.filterHoldMs);
    // Never the reason a process stays alive.
    timer.unref?.();
    return timer;
  }
}
