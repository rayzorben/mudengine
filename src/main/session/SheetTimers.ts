/**
 * The time left after each line of the `st` sheet that restates a buff, on a
 * realm whose sheet prints none: Paramud writes `You feel safe from evil!
 * (90s)` itself, MajorMUD writes the sentence alone. Counted from this
 * character's own cast and how long the spell lasted the last time it was
 * measured, and kept as the time left when the line was printed, so it stays
 * true in the backscroll. It is drawn as a decoration after the line and
 * leaves the server's cells as printed (`mudengine-session` ›
 * `parts/terminal.md`, *A marked line's id rides in the painted text*).
 */
import { t } from '../app/i18n';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { LineMarks } from './MarkBook';
import type { Block } from '../../shared/blocks';
import { writeTimeLeft } from '../../shared/timeLeft';
import type { LineId } from '../../shared/types';

/** The buff a sheet line restates, and where its ids are issued. */
export interface SheetTimersParts {
  readonly tracker: Pick<CharacterTracker, 'sheetTimeLeft'>;
  readonly book: Pick<LineMarks, 'issue'>;
}

export class SheetTimers {
  constructor(private readonly parts: SheetTimersParts) {}

  /** The id of a sheet line with a buff's time left on it; undefined on every other line. */
  markFor(block: Block): LineId | undefined {
    const left = this.parts.tracker.sheetTimeLeft(block.text.trim(), block.at);
    if (left === null) return undefined;
    const seconds = Math.floor(left.seconds);
    return this.parts.book.issue({
      label: t('terminal.timeLeftTitle', { spell: left.spell, left: writeTimeLeft(seconds) }),
      timeLeft: seconds
    });
  }
}
