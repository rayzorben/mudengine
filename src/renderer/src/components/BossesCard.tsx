/**
 * Every boss this realm's characters have seen or killed, by where it stands
 * now (Ray, 2026-12-31, mockup A): the next one back over a countdown, then
 * those seen alive, those down, those found missing and those that should be
 * up. Shopkeepers and townsfolk are never listed (`realmBosses`). See
 * `mudengine-ui` › `parts/cards.md` › *The Bosses card*.
 */
import { memo, useMemo, useState } from 'react';

import BentoCard, { type CardChrome } from './BentoCard';
import BossRow from './BossRow';
import BossSpawns from './BossSpawns';
import type { Inspect } from './EntityName';
import { ListTools, useListFilter, type ListFilter } from './ListTools';
import RegenRow from './RegenRow';
import { useCardSize } from '../hooks/useCardSize';
import { useNow } from '../hooks/useNow';
import { bossBell } from '../lib/bossBell';
import { bossFigure, historyText, spawnsText, standingFace } from '../lib/bosses';
import { dayAndTime } from '../lib/clock';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { tuning } from '../lib/tuning';
import {
  BOSS_STANDINGS,
  bossRoom,
  byStanding,
  readBoss,
  type Boss,
  type BossReading,
  type BossStanding
} from '@shared/bosses';
import { clockText } from '@shared/clockText';
import type { SessionId } from '@shared/ipc';
import type { AlertRule } from '@shared/notifications';
import type { PersonalSpawns } from '@shared/personalSpawns';

export interface BossesCardProps extends CardChrome {
  bosses: readonly Boss[];
  /** The bosses this character is flagged for and its summon charges, held still between equal pushes. */
  spawns: PersonalSpawns | null;
  /** Which character is reading, so its filters are remembered per character. */
  session: SessionId;
  /** This character's name, so its own kills say so. */
  self: string | null;
  /** The alert rows in force, for the bell on the next one back; null draws none. */
  alertRules: readonly AlertRule[] | null;
  /** Opens the route panel at a room. Null on a pinned float, which cannot. */
  goToRoom: ((room: string) => void) | null;
  /** Opens the monster's card. */
  inspect?: Inspect;
}

/** One name can hold two regen times, so both make the key. */
const keyOf = ({ boss }: BossReading): string => `${boss.name}|${boss.regenHours}`;

function BossesCard({
  bosses,
  spawns,
  session,
  self,
  alertRules,
  goToRoom,
  inspect,
  ...chrome
}: BossesCardProps): React.JSX.Element {
  const now = useNow({ ticking: bosses.length > 0 || spawns !== null });
  const [open, setOpen] = useState<string | null>(null);
  const [allUp, setAllUp] = useState(false);
  const readings = useMemo(() => bosses.map((boss) => readBoss(boss, now)), [bosses, now]);
  const facets = useMemo(
    () => BOSS_STANDINGS.map((id) => ({ id, label: standingFace(id).chip })),
    []
  );
  const filter = useListFilter<BossReading>({
    rows: readings,
    session,
    name: 'bosses',
    facets,
    facetOf: (reading) => reading.standing,
    fields: (reading) => [
      reading.boss.name,
      reading.boss.say,
      bossRoom(reading).roomName,
      ...reading.boss.events.map((event) => event.roomName)
    ]
  });
  const next = byStanding(readings).down[0];
  const groups = byStanding(filter.kept);

  /** The bosses that should be up are most of a long record, so a few are listed until asked. */
  const shownOf = (standing: BossStanding): BossReading[] =>
    standing === 'up' && !allUp && filter.query === ''
      ? groups.up.slice(0, tuning().bossRowsShown)
      : groups[standing];

  return (
    <BentoCard
      {...chrome}
      badge={
        bosses.length === 0 ? undefined : (
          <span className="chip">{t('cards.bosses.badge', { count: bosses.length })}</span>
        )
      }
      className="bosses-card"
      copyText={() =>
        [...spawnsText(spawns, now), bossesCopyText(filter.kept, self, now)].join('\n')
      }
      paned
      title={t('cards.bosses.title')}
    >
      {bosses.length === 0 ? (
        <div className="scroller">
          {spawns !== null && <BossSpawns now={now} spawns={spawns} />}
          <div className="aside">{t('cards.bosses.none')}</div>
        </div>
      ) : (
        <>
          {next !== undefined && <NextBack alertRules={alertRules} now={now} reading={next} />}
          <Tools filter={filter} />
          <div className="scroller">
            {spawns !== null && <BossSpawns now={now} spawns={spawns} />}
            {BOSS_STANDINGS.map((standing) => {
              const held = groups[standing].length;
              if (held === 0) return null;
              const shown = shownOf(standing);
              const more = standing === 'up' && held > tuning().bossRowsShown;
              return (
                <section className="boss-group" data-standing={standing} key={standing}>
                  <h3>
                    {standingFace(standing).title} <span>{held}</span>
                  </h3>
                  <ul>
                    {shown.map((reading) => {
                      const key = keyOf(reading);
                      return (
                        <BossRow
                          goToRoom={goToRoom}
                          inspect={inspect}
                          key={key}
                          now={now}
                          onToggle={() => setOpen(open === key ? null : key)}
                          open={open === key}
                          reading={reading}
                          self={self}
                        />
                      );
                    })}
                  </ul>
                  {more && filter.query === '' && (
                    <button
                      className="boss-more"
                      data-action="more-bosses"
                      onClick={() => setAllUp(!allUp)}
                      onMouseDown={keepFocus}
                      type="button"
                    >
                      {allUp
                        ? t('cards.bosses.fewer')
                        : t('cards.bosses.more', { count: held - shown.length })}
                    </button>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </BentoCard>
  );
}

/** The find field and the standings' chips, on a card tall enough to leave the list its room under them. */
function Tools({ filter }: { filter: ListFilter<BossReading> }) {
  const large = useCardSize() === 'large';
  return <ListTools chips={large} filter={filter} find={t('cards.bosses.find')} finding={large} />;
}

/** The next boss back, over its countdown. */
function NextBack({
  reading,
  alertRules,
  now
}: {
  reading: BossReading;
  alertRules: readonly AlertRule[] | null;
  now: number;
}) {
  const { boss, due, share } = reading;
  const bell = alertRules === null ? null : bossBell(alertRules, boss.regenHours);
  if (due === null) return null;
  return (
    <RegenRow
      bell={bell}
      share={share}
      what={t('cards.bosses.next', {
        time: dayAndTime(due, now),
        room: bossRoom(reading).roomName ?? t('cards.bosses.noRoom')
      })}
    >
      <b>{clockText((due - now) / 1000)}</b>
      <em>{boss.name}</em>
    </RegenRow>
  );
}

/** The card's clipboard text: a line a boss, in the card's own order. */
export function bossesCopyText(
  readings: readonly BossReading[],
  self: string | null,
  now: number
): string {
  if (readings.length === 0) return t('cards.bosses.none');
  const groups = byStanding(readings);
  return BOSS_STANDINGS.flatMap((standing) =>
    groups[standing].map((reading) => {
      const { figure, note } = bossFigure(reading, now);
      return t('cards.bosses.copyRow', {
        name: reading.boss.name,
        standing: standingFace(standing).chip,
        figure: standing === 'up' ? note : `${figure}, ${note}`,
        room: bossRoom(reading).roomName ?? t('cards.bosses.noRoom'),
        history: historyText(reading.boss, self, now)
      });
    })
  ).join('\n');
}

export default memo(BossesCard);
