/**
 * The time left after each line of the `st` sheet that restates a buff, on a
 * realm whose sheet prints none: Paramud writes `You feel safe from evil!
 * (90s)` itself, MajorMUD writes the sentence alone. Counted from the effect's
 * landing and its length in the world database (`EffectClocks`), else from this
 * character's own cast and how long the spell lasted the last time it was
 * measured, which a cancelled one cuts short. Kept as the time left when the
 * line was printed, so it stays true in the backscroll, and drawn after the
 * line, which leaves the server's cells as printed (`mudengine-session` ›
 * `parts/terminal.md`, *A marked line's id rides in the painted text*).
 */
import { t } from '../app/i18n';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { LineMarks } from './MarkBook';
import type { EffectClocks } from './EffectClocks';
import type { Block } from '../../shared/blocks';
import { writeTimeLeft } from '../../shared/timeLeft';
import type { LineId } from '../../shared/types';

/** The buff a sheet line restates, the effects timed from their landing, and where its ids are issued. */
export interface SheetTimersParts {
  readonly tracker: Pick<CharacterTracker, 'sheetTimeLeft'>;
  readonly book: Pick<LineMarks, 'issue'>;
  /** Absent where nothing says what a sentence means: only measured casts are timed. */
  readonly clocks: Pick<EffectClocks, 'heard' | 'left'> | null;
}

export class SheetTimers {
  constructor(private readonly parts: SheetTimersParts) {}

  /** Every printed line, before its mark is asked for: what lands is read off them. */
  heard(block: Block): void {
    this.parts.clocks?.heard(block);
  }

  /** The id of a sheet line with a buff's or an effect's time left on it; undefined on every other line. */
  markFor(block: Block): LineId | undefined {
    const { tracker, clocks } = this.parts;
    const line = block.text.trim();
    const landed = clocks?.left(line, block.at) ?? null;
    const left = landed ?? tracker.sheetTimeLeft(line, block.at);
    if (left === null) return undefined;
    const seconds = Math.floor(left.seconds);
    const said = { spell: left.spell, left: writeTimeLeft(seconds) };
    return this.parts.book.issue({
      label:
        landed === null
          ? t('terminal.timeLeftTitle', said)
          : t('terminal.landedTimeLeftTitle', said),
      timeLeft: seconds
    });
  }
}
