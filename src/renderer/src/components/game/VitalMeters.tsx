/**
 * HP and mana or kai as stacked bars with the totals on them, Run and Rest
 * marked on the HP bar (todo 140): the game view's player bar and the Self
 * card both draw these. An unknown figure is `?`, never 0.
 */
import { memo, type ReactNode } from 'react';

import type { Vitals } from '@shared/character';
import { t } from '../../lib/i18n';

const share = (value: number | null, max: number | null): number | null =>
  value === null || max === null || max <= 0 ? null : Math.max(0, Math.min(1, value / max));

const figure = (value: number | null): string => (value === null ? '?' : String(value));

interface Mark {
  at: number;
  tone: 'run' | 'rest';
  title: string;
}

function Meter({
  label,
  value,
  max,
  tone,
  small,
  marks,
  note
}: {
  label: string;
  value: number | null;
  max: number | null;
  tone: 'hp' | 'mana' | 'kai';
  small?: boolean;
  marks?: readonly Mark[];
  note?: ReactNode;
}) {
  const filled = share(value, max);
  return (
    <div
      className="gv-meter"
      data-tone={tone}
      data-size={small === true ? 'small' : undefined}
      data-unknown={filled === null ? 'true' : undefined}
    >
      <i className="gv-meter-fill" style={{ width: `${(filled ?? 0) * 100}%` }} />
      {marks?.map((mark) => (
        <i
          className="gv-meter-mark"
          data-tone={mark.tone}
          key={mark.tone}
          style={{ left: `${mark.at * 100}%` }}
          title={mark.title}
        />
      ))}
      <span className="gv-meter-text">
        <span>{label}</span>
        {note}
        <span>
          {figure(value)}
          <small> / {figure(max)}</small>
        </span>
      </span>
    </div>
  );
}

function VitalMeters({
  vitals,
  runBelow,
  restBelow,
  notes
}: {
  vitals: Vitals;
  /** Run and Rest, as shares of health; null while unknown. */
  runBelow: number | null;
  restBelow: number | null;
  /** Drawn on each bar beside its figure: the Self card's last change. */
  notes?: { hp: ReactNode; mana: ReactNode };
}) {
  const marks: Mark[] = [
    ...(restBelow === null
      ? []
      : [
          {
            at: restBelow,
            tone: 'rest' as const,
            title: t('game.bar.restMark', { percent: Math.round(restBelow * 100) })
          }
        ]),
    ...(runBelow === null
      ? []
      : [
          {
            at: runBelow,
            tone: 'run' as const,
            title: t('game.bar.runMark', { percent: Math.round(runBelow * 100) })
          }
        ])
  ];
  return (
    <>
      <Meter
        label={t('game.bar.hp')}
        marks={marks}
        max={vitals.hpMax}
        note={notes?.hp}
        tone="hp"
        value={vitals.hp}
      />
      {vitals.manaType !== null && (
        <Meter
          label={vitals.manaType === 'KAI' ? t('game.bar.kai') : t('game.bar.mana')}
          max={vitals.manaMax}
          note={notes?.mana}
          small
          tone={vitals.manaType === 'KAI' ? 'kai' : 'mana'}
          value={vitals.mana}
        />
      )}
    </>
  );
}

export default memo(VitalMeters);
