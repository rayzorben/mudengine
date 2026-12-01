/**
 * A monster's regen time, as the first thing its card states: how long after
 * a kill it comes back, how many the realm keeps up, and, where this character
 * has killed one, how long ago and when it is due. `Monsters.RegenTime` is in
 * hours and counts from the kill (`RegenSlot`), so the due time is the last
 * recorded kill plus the clock. See `mudengine-ui` › `parts/tables.md`.
 */
import { useEffect, useState, type CSSProperties } from 'react';

import { clockText, hoursClockText, regenClockText, residentClockText } from '../lib/clockText';
import { t } from '../lib/i18n';
import { foughtText } from '../lib/mobRecord';
import { ago } from '../lib/players';
import { tuning } from '../lib/tuning';
import type { FightSummary } from '@shared/fights';
import { HOUR_MS } from '@shared/values';
import type { WorldMob } from '@shared/world';

type ClockMob = Pick<WorldMob, 'regenHours' | 'residentHours' | 'gameLimit' | 'rowClocks'>;

/** The clock as text, what it counts from, and its hours where one clock covers the name. */
function clockOf(mob: ClockMob): { figure: string | null; what: string; hours: number | null } {
  const own = regenClockText(mob);
  if (own !== null) {
    return {
      figure: own,
      what: t('cards.reference.mob.clock.after'),
      hours: mob.regenHours ?? null
    };
  }
  const resident = residentClockText(mob);
  if (resident !== null) {
    return {
      figure: resident,
      what: t('cards.reference.mob.clock.resident'),
      hours: mob.residentHours ?? null
    };
  }
  // The rows sharing the name disagree: the clock is some entries' and not the name's.
  const rows = mob.rowClocks ?? [];
  if (rows.length > 0) {
    const clocks = [...new Set(rows.map((row) => hoursClockText(row.regenHours)))];
    const ids = rows.map((row) => row.id).join(', ');
    return {
      figure: clocks.join(' / '),
      what:
        rows.length === 1
          ? t('cards.reference.mob.clock.rows.one', { ids })
          : t('cards.reference.mob.clock.rows.many', { ids }),
      hours: null
    };
  }
  return { figure: null, what: t('cards.reference.mob.clock.none'), hours: null };
}

export default function MobClock({ mob, fights }: { mob: ClockMob; fights: FightSummary | null }) {
  const { figure, what, hours } = clockOf(mob);
  const killed = fights?.latestKill ?? null;
  const due = killed === null || hours === null ? null : killed + hours * HOUR_MS;

  // The band owns its clock, and only while there is a fight to count from.
  const [now, setNow] = useState(Date.now);
  const counting = fights !== null;
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), tuning().clockTickMs);
    return () => clearInterval(timer);
  }, [counting]);

  const share =
    killed === null || due === null
      ? null
      : Math.min(1, Math.max(0, (now - killed) / (due - killed)));
  return (
    <div className="mob-clock">
      {figure !== null && <b className="mob-clock-figure">{figure}</b>}
      <div className="mob-clock-what">
        <em>{t('cards.reference.mob.respawnLabel')}</em>
        <span>
          {what}
          {mob.gameLimit !== undefined && mob.gameLimit > 0 && (
            <span className="quiet">
              {' · '}
              {mob.gameLimit === 1
                ? t('cards.reference.mob.clock.limit.one')
                : t('cards.reference.mob.clock.limit.many', { count: mob.gameLimit })}
            </span>
          )}
        </span>
      </div>
      {fights !== null && (
        // The whole fight record on a hover: fights, kills and what a fight took.
        <div className="mob-clock-due" title={foughtText(fights, now)}>
          {due !== null && (
            <b>
              {due > now
                ? t('cards.reference.mob.clock.back', { clock: clockText((due - now) / 1000) })
                : t('cards.reference.mob.clock.due')}
            </b>
          )}
          <small>
            {killed === null
              ? t('cards.reference.mob.clock.notKilled', { agoText: ago(fights.latest, now) })
              : t('cards.reference.mob.clock.killed', { agoText: ago(killed, now) })}
          </small>
          {share !== null && (
            <span className="mob-clock-bar" style={{ '--share': share } as CSSProperties} />
          )}
        </div>
      )}
    </div>
  );
}
