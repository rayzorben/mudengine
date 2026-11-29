import { memo, useMemo } from 'react';

import type { Inspect } from './EntityName';
import HuntFights from './HuntFights';
import HuntNeeds from './HuntNeeds';
import Kpi from './viz/Kpi';
import SplitBar, { type SplitPart } from './viz/SplitBar';
import { keepFocus } from '../lib/focus';
import { changeCount } from '../lib/huntNeeds';
import type { HuntPlanStore } from '../lib/huntPlanStore';
import {
  lairRoomsOn,
  loopRuns,
  loopsOver,
  lossShare,
  paceOf,
  REAL_SHARE,
  restShare,
  roomsNeeded,
  worstRound,
  type LairRow,
  type LoopRow,
  type SpotRow
} from '../lib/huntRows';
import type { HuntView } from '../lib/huntView';
import {
  attackLine,
  backIn,
  every,
  fmt,
  minutesOf,
  pct,
  reasonText,
  refillLong
} from '../lib/huntWords';
import { tuning } from '../lib/tuning';
import { t } from '../lib/i18n';
import { isLairGroup, type HuntData } from '@shared/huntData';
import type { HuntSheet } from '@shared/huntSheet';
import { UNKNOWN } from '@shared/template';

/** How many monsters a loop's lair names. */
const NAMED = 3;

const sharePct = (value: number): string => pct(value);

/** Where a spot is and how soon it is back, said for what it is. */
function whereLine(row: SpotRow): string {
  if (row.kind === 'loop') {
    return t('cards.hunting.detail.loopWhere', {
      steps: row.loop.steps,
      rooms: lairRoomsOn(row.loop)
    });
  }
  const { lair } = row;
  const at = lair.rs[0] ?? UNKNOWN;
  switch (lair.via) {
    case undefined:
      return t('cards.hunting.detail.lairWhere', {
        rooms: lair.rs.length,
        first: at,
        refill: refillLong(lair)
      });
    case 'resident':
      return t('cards.hunting.detail.residentWhere', {
        room: lair.name,
        at,
        time: backIn(lair.delay)
      });
    case 'seen':
      return t('cards.hunting.detail.seenWhere', { at, time: backIn(lair.delay) });
    default: {
      const unhandled: never = lair.via;
      return String(unhandled);
    }
  }
}

/** Where the hour goes at a paying spot. */
function hourParts(row: SpotRow): SplitPart[] | null {
  if (!(row.exp > 0)) return null;
  const hour =
    row.kind === 'loop'
      ? 'lap' in row.a
        ? { fight: row.a.attack, walk: row.a.walk, rest: row.a.rest, mana: row.a.mana, wait: 0 }
        : null
      : (() => {
          const pace = paceOf(row.a);
          return pace === null
            ? null
            : {
                fight: pace.attack,
                walk: pace.move,
                rest: pace.rest,
                mana: pace.mana,
                wait: pace.roam
              };
        })();
  if (hour === null) return null;
  return [
    { key: 'fight', label: t('cards.hunting.hour.fight'), tone: 'foe', value: hour.fight },
    { key: 'walk', label: t('cards.hunting.hour.walk'), tone: 'c', value: hour.walk },
    { key: 'rest', label: t('cards.hunting.hour.rest'), tone: 'hp', value: hour.rest },
    { key: 'mana', label: t('cards.hunting.hour.mana'), tone: 'mana', value: hour.mana },
    ...(hour.wait > tuning().huntRefillWaitShare
      ? [
          {
            key: 'wait',
            label: t('cards.hunting.hour.wait'),
            tone: 'quiet' as const,
            value: hour.wait
          }
        ]
      : [])
  ];
}

/** How often the spot kills; null where nothing was priced to say. */
function dyingOf(row: SpotRow): string | null {
  const perHour =
    row.kind === 'loop'
      ? 'lap' in row.a
        ? row.a.deathsPerHour
        : null
      : 'risk' in row.a && row.a.risk !== undefined
        ? row.a.risk.deathsPerHour
        : row.exp > 0
          ? 0
          : null;
  if (perHour === null) return null;
  return perHour > 0 ? every(perHour) : t('cards.hunting.detail.noDeaths');
}

/** Why the spot pays nothing as worn, and what gate stands before it. */
function StopLine({ view, row }: { view: HuntView; row: SpotRow }) {
  const gate =
    row.reach !== 'shut'
      ? null
      : row.kind === 'loop'
        ? t('cards.hunting.row.loopGated')
        : (() => {
            const level = view.reach.opens(row.lair);
            return level === null || level === undefined
              ? t('cards.hunting.row.noWayIn')
              : t('cards.hunting.row.opensAt', { level });
          })();
  const reason =
    row.exp > 0
      ? null
      : row.kind === 'loop'
        ? row.a.blocked === null
          ? t('cards.hunting.detail.loopIdle')
          : t('cards.hunting.detail.loopBlocked', {
              lair: row.a.blocked.lair.name,
              name: view.rated.name,
              reason: reasonText(row.a.blocked.reason, row.a.blocked.risk)
            })
        : t('cards.hunting.row.asWorn', {
            reason: reasonText(row.a.reason, 'risk' in row.a ? row.a.risk : undefined)
          });
  if (gate === null && reason === null) return null;
  return (
    <p className="hunt-stop">
      {reason}
      {reason !== null && gate !== null ? ' ' : null}
      {gate}
    </p>
  );
}

/** What one lair costs in hits, and how many of its rooms the rate needs. */
function LairCost({ row, sheet }: { row: LairRow; sheet: HuntSheet }) {
  const loss = lossShare(row.a, sheet);
  const need = roomsNeeded(row.lair, row.a);
  const figures = {
    loss: loss === null ? UNKNOWN : pct(loss),
    rest: pct(restShare(row.a)),
    worst: Math.round(worstRound(row.a)),
    hits: sheet.hp
  };
  // One room is one fight each time it is back, so there is no lap of rooms to size.
  if (!isLairGroup(row.lair)) {
    return (
      <>
        <p>{t('cards.hunting.detail.costRoom', figures)}</p>
        {need !== null && need.waits > 0 && (
          <p className="quiet-note">
            {t('cards.hunting.detail.oneRoomWaits', { waits: pct(need.waits) })}
          </p>
        )}
      </>
    );
  }
  return (
    <>
      <p>{t('cards.hunting.detail.cost', figures)}</p>
      {need !== null && (
        <p className="quiet-note">
          {need.all
            ? need.waits > 0
              ? t('cards.hunting.detail.needsAllWaits', {
                  rooms: need.rooms,
                  minutes: minutesOf(need.lap),
                  waits: pct(need.waits)
                })
              : t('cards.hunting.detail.needsAll', {
                  rooms: need.rooms,
                  minutes: minutesOf(need.lap)
                })
            : t('cards.hunting.detail.needsSome', {
                rooms: need.rooms,
                of: row.lair.rs.length,
                minutes: minutesOf(need.lap)
              })}
        </p>
      )}
    </>
  );
}

/** The lairs a loop walks: each one's rooms, what it pays alone, and what to attack with there. */
function LoopLairs({
  store,
  data,
  view,
  row
}: {
  store: HuntPlanStore;
  data: HuntData;
  view: HuntView;
  row: LoopRow;
}) {
  const open = view.sets[view.rated.active];
  const backstab = view.rated.char?.backstab ?? false;
  return (
    <section>
      <h3>{t('cards.hunting.detail.lairsWalked')}</h3>
      <ul className="hunt-lairs">
        {row.lairs.map((lair) => {
          const a = open?.lairs.get(lair.g);
          const rooms = row.loop.groups[lair.g] ?? 0;
          const mobs = a?.rows
            .filter((one) => one.share > REAL_SHARE)
            .slice(0, NAMED)
            .map((one) => one.mob.name)
            .join(', ');
          return (
            <li key={lair.g}>
              <button
                className="lookup"
                data-opens
                onClick={() => store.choose({ lair: lair.g })}
                onMouseDown={keepFocus}
                type="button"
              >
                {lair.name}
              </button>
              <small>
                {a === undefined
                  ? t('cards.hunting.detail.lairRooms', { rooms })
                  : a.expPerHour > 0
                    ? t('cards.hunting.detail.lairAlone', { rooms, exp: fmt(a.expPerHour) })
                    : t('cards.hunting.detail.lairStops', {
                        rooms,
                        reason: reasonText(a.reason, 'risk' in a ? a.risk : undefined)
                      })}
              </small>
              {a !== undefined && a.rtk > 0 && (
                <span>
                  {t('cards.hunting.detail.attackAgainst', {
                    attack: attackLine(data, a, backstab),
                    mobs: mobs ?? ''
                  })}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The loops on the shelf that walk a lair's rooms, and whether each can be run as worn. */
function LairLoops({ store, view, row }: { store: HuntPlanStore; view: HuntView; row: LairRow }) {
  const over = loopsOver(row.lair, view.list?.loops ?? []);
  const planning = view.state.realm?.planning === true;
  return (
    <section>
      <h3>{t('cards.hunting.detail.loopsOver')}</h3>
      {over.length === 0 ? (
        <p className="quiet-note">
          {planning ? t('cards.hunting.detail.loopsPlanning') : t('cards.hunting.detail.noLoop')}
        </p>
      ) : (
        <ul className="hunt-lairs">
          {over.map(({ row: loop, rooms }) => (
            <li key={loop.key}>
              <button
                className="lookup"
                data-opens
                onClick={() => store.choose({ loop: loop.loop.name })}
                onMouseDown={keepFocus}
                type="button"
              >
                {loop.loop.name}
              </button>
              <small>
                {t('cards.hunting.detail.loopWalks', {
                  rooms,
                  of: row.lair.rs.length,
                  steps: loop.loop.steps
                })}
              </small>
              {loopRuns(loop) ? (
                loop.exp > 0 && (
                  <span>{t('cards.hunting.detail.loopPays', { exp: fmt(loop.exp) })}</span>
                )
              ) : (
                <span className="hunt-stop">
                  {loop.a.blocked === null
                    ? t('cards.hunting.row.loopGated')
                    : t('cards.hunting.row.walksThrough', {
                        lair: loop.a.blocked.lair.name,
                        reason: reasonText(loop.a.blocked.reason, loop.a.blocked.risk)
                      })}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="quiet-note hunt-roomlist">
        {t('cards.hunting.detail.rooms', { rooms: row.lair.rs.join(', ') })}
      </p>
    </section>
  );
}

export interface HuntSpotDetailProps {
  store: HuntPlanStore;
  view: HuntView;
  data: HuntData;
  sheet: HuntSheet;
  row: SpotRow;
  inspect?: Inspect;
}

/**
 * Everything about the selected spot: what it pays as worn and with the gear
 * it needs, how often it kills, where the hour goes, what to attack with,
 * the gear changes, and for a loop its lairs, for a lair its loops, rooms and
 * fights.
 */
function HuntSpotDetail({ store, view, data, sheet, row, inspect }: HuntSpotDetailProps) {
  const check = view.state.checks.get(row.key);
  const needs = check?.needs ?? null;
  const parts = useMemo(() => hourParts(row), [row]);
  const changes = needs === null ? 0 : changeCount(needs);
  const backstab = view.rated.char?.backstab ?? false;
  const none = t('cards.hunting.detail.noDeaths');
  const dying = dyingOf(row);
  return (
    <>
      <p className="quiet-note">{whereLine(row)}</p>
      <div className="kpis">
        <Kpi
          label={t('cards.hunting.detail.asWorn')}
          tone="accent"
          value={row.exp > 0 ? fmt(row.exp) : '0'}
        />
        <Kpi
          hint={
            needs === null
              ? t('cards.hunting.detail.tryingGear')
              : changes === 0
                ? t('cards.hunting.detail.noBetterGear')
                : changes === 1
                  ? t('cards.hunting.detail.withChanges.one')
                  : t('cards.hunting.detail.withChanges.many', { count: changes })
          }
          label={t('cards.hunting.detail.withGear')}
          value={needs === null ? null : fmt(needs.exp)}
        />
        <Kpi
          hint={dying === none ? t('cards.hunting.detail.noDeathsHint') : undefined}
          label={t('cards.hunting.detail.dying')}
          value={dying}
        />
      </div>
      <StopLine row={row} view={view} />
      {parts !== null && (
        <SplitBar format={sharePct} label={t('cards.hunting.hour.label')} parts={parts} />
      )}
      {row.kind === 'lair' && row.a.rtk > 0 && (
        <p>
          <b>{attackLine(data, row.a, backstab)}</b>
        </p>
      )}
      {row.kind === 'lair' && row.exp > 0 && <LairCost row={row} sheet={sheet} />}
      <HuntNeeds
        check={check}
        data={data}
        inspect={inspect}
        rated={view.rated}
        row={row}
        store={store}
      />
      {row.kind === 'loop' ? (
        <LoopLairs data={data} row={row} store={store} view={view} />
      ) : (
        <>
          {isLairGroup(row.lair) && <LairLoops row={row} store={store} view={view} />}
          <HuntFights
            data={data}
            inspect={inspect}
            row={row}
            session={store.session}
            sheet={sheet}
            store={store}
            swaps={view.state.swaps}
            view={view}
          />
        </>
      )}
    </>
  );
}

export default memo(HuntSpotDetail);
