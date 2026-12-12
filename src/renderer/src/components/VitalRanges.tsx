/**
 * The Combat Stats card's HP and mana ranges: the least, the mean over time
 * and the most each read since the last reset, as figures and as a band on
 * the vital's own scale. `vitalRows` is the one reading of them, so the
 * readout's rows and this drawing cannot disagree. See `mudengine-ui` ›
 * *The Combat Stats card*.
 */
import type { Vitals } from '@shared/character';
import { VITALS, meanOf, type Vital, type VitalRanges as Ranges } from '@shared/vitalRange';
import { t } from '../lib/i18n';
import { figure } from '../lib/stats';
import RangeBar from './viz/RangeBar';
import type { VizTone } from './viz/tones';

export interface VitalRow {
  key: Vital;
  /** The statline's own word: `HP`, `MA` or `KAI`. */
  label: string;
  tone: VizTone;
  least: number;
  most: number;
  mean: number;
  /** The scale's ends: zero or the least if lower, and the maximum or the most if higher. */
  floor: number;
  top: number;
}

/** A row for each vital read in the scope, HP first. A vital not read has no row. */
export function vitalRows(ranges: Ranges, vitals: Vitals, now: number): VitalRow[] {
  const kai = vitals.manaType === 'KAI';
  const words: Record<Vital, { label: string; tone: VizTone; max: number | null }> = {
    hp: { label: t('cards.stats.vital.hp'), tone: 'hp', max: vitals.hpMax },
    mana: {
      label: kai ? t('cards.stats.vital.kai') : t('cards.stats.vital.mana'),
      tone: kai ? 'kai' : 'mana',
      max: vitals.manaMax
    }
  };
  return VITALS.flatMap((key) => {
    const range = ranges[key];
    if (range === null) return [];
    const { label, tone, max } = words[key];
    return [
      {
        key,
        label,
        tone,
        least: range.least,
        most: range.most,
        mean: meanOf(range, now),
        floor: Math.min(0, range.least),
        top: Math.max(max ?? range.most, range.most)
      }
    ];
  });
}

/** `45–245`, or the one figure where the vital never moved. */
export function vitalSpan(row: VitalRow): string {
  return row.least === row.most
    ? figure(row.least)
    : t('cards.stats.span', { least: figure(row.least), most: figure(row.most) });
}

/** `HP: min 45, avg 180.2, max 245`: the bar's label, and the line the face copies. */
export function vitalText(row: VitalRow): string {
  return t('cards.stats.vitalFigure', {
    vital: row.label,
    least: figure(row.least),
    mean: figure(row.mean, 1),
    most: figure(row.most)
  });
}

function VitalRanges({ rows }: { rows: readonly VitalRow[] }) {
  const [first, second] = rows;
  if (first === undefined) return null;
  const head =
    second === undefined
      ? t('cards.stats.vitalsLabel.one', { vital: first.label })
      : t('cards.stats.vitalsLabel.many', { first: first.label, second: second.label });
  return (
    <div className="stats-split vital-ranges">
      <span className="stats-head">{head}</span>
      {rows.map((row) => {
        const figures = [
          { key: 'min', word: t('cards.stats.vitalMin'), value: figure(row.least) },
          { key: 'avg', word: t('cards.stats.vitalAvg'), value: figure(row.mean, 1) },
          { key: 'max', word: t('cards.stats.vitalMax'), value: figure(row.most) }
        ];
        return (
          <div className="vital-range" data-vital={row.key} key={row.key}>
            <span className="vital-range-word">{row.label}</span>
            <RangeBar
              floor={row.floor}
              label={vitalText(row)}
              least={row.least}
              mean={row.mean}
              most={row.most}
              tone={row.tone}
              top={row.top}
            />
            <ul className="vital-range-figures">
              {figures.map((each) => (
                <li data-figure={each.key} key={each.key}>
                  <em>{each.word}</em>
                  <b>{each.value}</b>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

export default VitalRanges;
