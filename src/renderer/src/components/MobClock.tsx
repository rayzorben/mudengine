/**
 * A monster's regen time, as the first thing its card states, in one row
 * (user, 2026-12-14): a ring of how much of the clock has run since this
 * character's last kill, the time left as the large figure, and under it the
 * kill, the clock and how many the realm keeps. `Monsters.RegenTime` is in
 * hours and counts from the kill (`RegenSlot`), so the due time is the last
 * recorded kill plus the clock. A boss's bell sits at the end (`MobBell`).
 * See `mudengine-ui` › `parts/tables.md`.
 */
import Ring from './viz/Ring';
import MobBell from './MobBell';
import { useNow } from '../hooks/useNow';
import type { BossBell } from '../lib/bossBell';
import { hoursClockText, regenClockText, residentClockText } from '../lib/clockText';
import { clockText } from '@shared/clockText';
import { t } from '../lib/i18n';
import { foughtText } from '../lib/mobRecord';
import { ago } from '../lib/players';
import { respawnOf } from '@shared/respawn';
import type { FightSummary } from '@shared/fights';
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

export default function MobClock({
  mob,
  fights,
  bell
}: {
  mob: ClockMob;
  fights: FightSummary | null;
  /** The boss alert's bell; null for a monster with no clock of its own, or no rows to read. */
  bell: BossBell | null;
}) {
  const { figure, what, hours } = clockOf(mob);
  const killed = fights?.latestKill ?? null;

  // The row owns its clock, and only while there is a fight to count from.
  const now = useNow({ ticking: fights !== null });

  const respawn = respawnOf(killed, hours, now);
  const limit =
    mob.gameLimit === undefined || mob.gameLimit <= 0
      ? null
      : mob.gameLimit === 1
        ? t('cards.reference.mob.clock.limit.one')
        : t('cards.reference.mob.clock.limit.many', { count: mob.gameLimit });
  const fought =
    fights === null
      ? null
      : killed === null
        ? t('cards.reference.mob.clock.notKilled', { agoText: ago(fights.latest, now) })
        : t('cards.reference.mob.clock.killed', { agoText: ago(killed, now) });
  // Once the time left is the large figure, the clock itself joins the line under it.
  const parts = [
    fought,
    respawn === null || figure === null ? what : `${figure} ${what}`,
    limit
  ].filter((part): part is string => part !== null);
  return (
    // The whole fight record on a hover: fights, kills and what a fight took.
    <div className="mob-clock" title={fights === null ? undefined : foughtText(fights, now)}>
      {respawn !== null && (
        <span className="mob-clock-ring" data-share={respawn.share.toFixed(2)}>
          <Ring arcs={[{ fraction: respawn.share, tone: 'accent' }]}>
            {Math.floor(respawn.share * 100)}%
          </Ring>
        </span>
      )}
      <div className="mob-clock-main">
        <div className="mob-clock-due">
          {respawn === null ? (
            <>
              {figure !== null && <b className="mob-clock-figure">{figure}</b>}
              <em>{t('cards.reference.mob.respawnLabel')}</em>
            </>
          ) : respawn.due > now ? (
            <>
              <b>{clockText((respawn.due - now) / 1000)}</b>
              <em>{t('cards.reference.mob.clock.untilBack')}</em>
            </>
          ) : (
            <b>{t('cards.reference.mob.clock.due')}</b>
          )}
        </div>
        <div className="mob-clock-what">{parts.join(' · ')}</div>
      </div>
      {bell !== null && <MobBell bell={bell} />}
    </div>
  );
}
