import { memo, useCallback, useEffect, useMemo } from 'react';

import CardTable, { type Column, type RowAttrs } from './CardTable';
import { keepFocus } from '../lib/focus';
import type { GearCheck } from '../lib/huntGearChecks';
import { changeCount } from '../lib/huntNeeds';
import type { HuntPlanStore } from '../lib/huntPlanStore';
import { gateFacts, lairRoomsOn, REAL_SHARE, spotTitle, type SpotRow } from '../lib/huntRows';
import type { HuntView } from '../lib/huntView';
import { attackLine, backIn, fmt, minutesOf, NONE, reasonText } from '../lib/huntWords';
import { t } from '../lib/i18n';
import type { HuntData } from '@shared/huntData';
import type { SessionId } from '@shared/ipc';
import { UNKNOWN } from '@shared/template';

/** How many of a lair's monsters, and of a loop's ways of attacking, a row names. */
const NAMED = 3;
/** How many of the lairs the next level opens the gate note names. */
const GATE_NAMED = 6;

/** What to attack with: a lair's one way, or a loop's by lair where they differ. */
function attackOf(D: HuntData, view: HuntView, row: SpotRow): string | null {
  const backstab = view.rated.char?.backstab ?? false;
  if (row.kind === 'lair') return row.a.rtk > 0 ? attackLine(D, row.a, backstab) : null;
  const open = view.sets[view.rated.active];
  const ways = [
    ...new Set(
      row.lairs.flatMap((lair) => {
        const a = open?.lairs.get(lair.g);
        return a !== undefined && a.rtk > 0 ? [attackLine(D, a, backstab)] : [];
      })
    )
  ];
  const [only] = ways;
  if (only === undefined) return null;
  if (ways.length === 1) return only;
  const named = ways.slice(0, NAMED).join('; ');
  return ways.length > NAMED
    ? t('cards.hunting.row.byLairMore', { ways: named, count: ways.length - NAMED })
    : t('cards.hunting.row.byLair', { ways: named });
}

/** Why a row pays nothing or cannot be walked to, or null where it does and can. */
function stopOf(view: HuntView, row: SpotRow): string | null {
  if (row.kind === 'loop') {
    if (row.reach === 'shut') return t('cards.hunting.row.loopGated');
    const { blocked } = row.a;
    if (blocked === null) return null;
    return t('cards.hunting.row.walksThrough', {
      lair: blocked.lair.name,
      reason: reasonText(blocked.reason, blocked.risk)
    });
  }
  if (row.reach === 'shut') {
    const level = view.reach.opens(row.lair);
    return level === null || level === undefined
      ? t('cards.hunting.row.noWayIn')
      : t('cards.hunting.row.opensAt', { level });
  }
  if (row.exp > 0) return null;
  return t('cards.hunting.row.asWorn', {
    reason: reasonText(row.a.reason, 'risk' in row.a ? row.a.risk : undefined)
  });
}

function subOf(row: SpotRow): string {
  if (row.kind === 'loop') {
    const base = { steps: row.loop.steps, rooms: lairRoomsOn(row.loop) };
    return 'lap' in row.a
      ? t('cards.hunting.row.loopSubLap', { ...base, minutes: minutesOf(row.a.lap) })
      : t('cards.hunting.row.loopSub', base);
  }
  const { lair } = row;
  const at = lair.rs[0] ?? UNKNOWN;
  const real = row.a.rows.filter((one) => one.share > REAL_SHARE);
  const named = real
    .slice(0, NAMED)
    .map((one) => one.mob.name)
    .join(', ');
  const mobs = real.length > NAMED ? `${named} +${real.length - NAMED}` : named;
  switch (lair.via) {
    case undefined:
      return t('cards.hunting.row.lairSub', { mobs, rooms: lair.rs.length, first: at });
    case 'resident':
      return t('cards.hunting.row.residentSub', {
        room: lair.name,
        at,
        time: backIn(lair.delay)
      });
    case 'seen':
      return t('cards.hunting.row.seenSub', { mobs, at, time: backIn(lair.delay) });
    default: {
      const unhandled: never = lair.via;
      return String(unhandled);
    }
  }
}

/** The tag under a row: whether other gear does better there, once that has been looked into. */
function GearTag({ check, exp }: { check: GearCheck | undefined; exp: number }) {
  if (check === undefined || check.failed) return null;
  if (check.needs === null) {
    return (
      <span className="hunt-tag" data-tag="checking">
        {t('cards.hunting.tag.checking')}
      </span>
    );
  }
  const count = changeCount(check.needs);
  if (count === 0) {
    return exp > 0 ? (
      <span className="hunt-tag" data-tag="enough">
        {t('cards.hunting.tag.enough')}
      </span>
    ) : null;
  }
  const figure = fmt(check.needs.exp);
  const text =
    check.needs.base.exp > 0
      ? count === 1
        ? t('cards.hunting.tag.needs.one', { exp: figure })
        : t('cards.hunting.tag.needs.many', { count, exp: figure })
      : count === 1
        ? t('cards.hunting.tag.pays.one', { exp: figure })
        : t('cards.hunting.tag.pays.many', { count, exp: figure });
  return (
    <span className="hunt-tag" data-tag="changes">
      {text}
    </span>
  );
}

/** How many of the kind listed the filters leave, and for whom. */
function countLine(view: HuntView, count: number, total: number): string {
  const set = (view.rated.sets[view.rated.active] ?? view.rated.sets[0]).name;
  const params = { count, total, name: view.rated.name, set };
  switch (view.kind) {
    case 'loops':
      return t('cards.hunting.count.loops', params);
    case 'lairs':
      return t('cards.hunting.count.lairs', params);
    case 'singles':
      return t('cards.hunting.count.singles', params);
    default: {
      const unhandled: never = view.kind;
      return String(unhandled);
    }
  }
}

function emptyLine(kind: HuntView['kind']): string {
  switch (kind) {
    case 'loops':
      return t('cards.hunting.empty.loops');
    case 'lairs':
      return t('cards.hunting.empty.lairs');
    case 'singles':
      return t('cards.hunting.empty.singles');
    default: {
      const unhandled: never = kind;
      return String(unhandled);
    }
  }
}

/** What stands behind a level gate, under the rows. */
function GateNote({ view }: { view: HuntView }) {
  const { data } = view;
  const facts =
    data === null ? null : gateFacts(data, view.state.realm?.unreached ?? null, view.kind);
  if (data === null) return null;
  // Reach not known is said once, above the rows (`HuntingCard`).
  if (facts === null || facts.shut === 0) return null;
  const singles = view.kind === 'singles';
  if (facts.next === null) {
    return (
      <p className="quiet-note">
        {singles
          ? t('cards.hunting.gate.noWaySingles', { count: facts.shut })
          : t('cards.hunting.gate.noWay', { count: facts.shut })}
      </p>
    );
  }
  const next = {
    count: facts.shut,
    opening: facts.next.lairs.length,
    level: facts.next.level,
    names: [...new Set(facts.next.lairs.map((lair) => lair.name))].slice(0, GATE_NAMED).join(', ')
  };
  return (
    <p className="quiet-note">
      {singles ? t('cards.hunting.gate.nextSingles', next) : t('cards.hunting.gate.next', next)}
    </p>
  );
}

export interface HuntSpotListProps {
  session: SessionId;
  store: HuntPlanStore;
  view: HuntView;
  /** The key of the spot whose slide-out is open, or null. */
  openKey: string | null;
  /** A row chosen: its slide-out opens beside the card. */
  onOpen(row: SpotRow, control: HTMLElement): void;
  returnFocus?: () => void;
}

/**
 * The ranked spots, best first for the rated character in its open gear set:
 * the name, what is there, what to attack with, what stops it, whether other
 * gear does better, and exp an hour. The rows on screen are the ones checked
 * for gear, so the list grows by a page at a time.
 */
function HuntSpotList({ session, store, view, openKey, onOpen, returnFocus }: HuntSpotListProps) {
  const { data, list, state } = view;
  const all = list?.rows;
  const shown = useMemo(() => all?.slice(0, state.limit) ?? [], [all, state.limit]);
  // `checksEpoch` moves when every check was dropped, which the rows alone do not show.
  useEffect(() => store.checkGear(shown), [store, shown, state.checksEpoch]);
  const showMore = useCallback(() => store.showMore(), [store]);

  const columns = useMemo((): Column<SpotRow>[] => {
    if (data === null) return [];
    return [
      {
        id: 'spot',
        label: t('cards.hunting.columns.spot'),
        wide: true,
        unsortable: true,
        value: spotTitle,
        cell: (row) => {
          const attack = attackOf(data, view, row);
          const stop = stopOf(view, row);
          return (
            <span className="hunt-spot">
              <button
                aria-expanded={row.key === openKey}
                className="lookup"
                data-opens
                onClick={(event) => onOpen(row, event.currentTarget)}
                onMouseDown={keepFocus}
                type="button"
              >
                {spotTitle(row)}
              </button>
              <small>{subOf(row)}</small>
              {attack !== null && <span className="hunt-attack">{attack}</span>}
              {stop !== null && <span className="hunt-stop">{stop}</span>}
              <GearTag check={state.checks.get(row.key)} exp={row.exp} />
            </span>
          );
        }
      },
      {
        id: 'exp',
        label: t('cards.hunting.columns.exp'),
        numeric: true,
        unsortable: true,
        value: (row) => row.exp,
        cell: (row) => <b className="hunt-exp">{row.exp > 0 ? fmt(row.exp) : NONE}</b>
      }
    ];
  }, [data, view, openKey, onOpen, state.checks]);

  const rowAttrs = useCallback(
    (row: SpotRow): RowAttrs =>
      row.key === openKey
        ? { 'data-spot': row.key, 'data-open': 'true' }
        : { 'data-spot': row.key },
    [openKey]
  );
  const keyOf = useCallback((row: SpotRow) => row.key, []);

  if (list === null || all === undefined) return null;
  return (
    <CardTable
      after={
        <div className="hunt-after">
          {all.length > state.limit && (
            <button className="quiet" onClick={showMore} onMouseDown={keepFocus} type="button">
              {t('cards.hunting.showMore')}
            </button>
          )}
          {all.length > 0 && (
            <p className="quiet-note">{countLine(view, all.length, list.total)}</p>
          )}
          <GateNote view={view} />
        </div>
      }
      caption={t('cards.hunting.caption')}
      className="hunt-table"
      columns={columns}
      empty={emptyLine(view.kind)}
      keyOf={keyOf}
      name="hunt-spots"
      returnFocus={returnFocus}
      rowAttrs={rowAttrs}
      rows={shown}
      session={session}
    />
  );
}

export default memo(HuntSpotList);
