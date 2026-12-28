/**
 * The time left after each line of the `st` sheet that restates a buff, on a
 * realm whose sheet prints none: Paramud writes `You feel safe from evil!
 * (90s)` itself, MajorMUD writes the sentence alone. Counted from this
 * character's own cast and how long the spell lasted the last time it was
 * measured, or from a monster's cast and its length in the world database
 * (`MobCastClocks`). Kept as the time left when the line was printed, so it
 * stays true in the backscroll, and drawn as a decoration after the line, which
 * leaves the server's cells as printed (`mudengine-session` ›
 * `parts/terminal.md`, *A marked line's id rides in the painted text*).
 */
import { t } from '../app/i18n';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { LineMarks } from './MarkBook';
import type { MobCastClocks } from './MobCastClocks';
import type { Block } from '../../shared/blocks';
import { writeTimeLeft } from '../../shared/timeLeft';
import type { LineId } from '../../shared/types';

/** The buff a sheet line restates, the monsters' casts, and where its ids are issued. */
export interface SheetTimersParts {
  readonly tracker: Pick<CharacterTracker, 'sheetTimeLeft'>;
  readonly book: Pick<LineMarks, 'issue'>;
  /** Absent where nothing says what a sentence means: only this character's own casts are timed. */
  readonly clocks: Pick<MobCastClocks, 'heard' | 'left'> | null;
}

export class SheetTimers {
  constructor(private readonly parts: SheetTimersParts) {}

  /** Every printed line, before its mark is asked for: a monster's cast is read off them. */
  heard(block: Block): void {
    this.parts.clocks?.heard(block);
  }

  /** The id of a sheet line with a buff's or an effect's time left on it; undefined on every other line. */
  markFor(block: Block): LineId | undefined {
    const { tracker, clocks } = this.parts;
    const line = block.text.trim();
    const own = tracker.sheetTimeLeft(line, block.at);
    const left = own ?? clocks?.left(line, block.at) ?? null;
    if (left === null) return undefined;
    const seconds = Math.floor(left.seconds);
    const said = { spell: left.spell, left: writeTimeLeft(seconds) };
    return this.parts.book.issue({
      label:
        own === null ? t('terminal.mobTimeLeftTitle', said) : t('terminal.timeLeftTitle', said),
      timeLeft: seconds
    });
  }
}
