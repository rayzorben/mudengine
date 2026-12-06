import { memo, useEffect, useMemo, useState } from 'react';

import Icon from './Icon';
import { FindField } from './ListTools';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import {
  copiesIn,
  isStray,
  outOfPlace,
  type HouseReport,
  type ReportItem,
  type ReportRoom
} from '@shared/houseReport';
import type { SessionId } from '@shared/ipc';
import type { Direction, RoomId } from '@shared/world';

export interface HouseReportViewProps {
  session: SessionId;
  /** Changes as a running sort moves on, so the report is asked for again. */
  stamp: string;
}

/** A room as the report draws it: its number in walking order and what it is for. */
interface Shown {
  room: ReportRoom;
  /** One more than its place in walking order: every room of a house has the same name. */
  number: number;
  /** What it keeps, in the sort's words; a room that keeps nothing says so. */
  kind: string;
  /** The items the find leaves, all of them with nothing typed. */
  items: ReportItem[];
}

/** The ways a line is drawn for: a tile's four sides. A diagonal's line would cross a corner. */
const SIDES: ReadonlySet<Direction> = new Set<Direction>(['n', 's', 'e', 'w']);

/** What a room keeps, in the sort's own words. */
function kindOf(room: ReportRoom): string {
  return room.holds.length === 0 ? t('cards.automations.report.spare') : room.holds.join(' · ');
}

/** The rooms with the find applied: a room whose kind matches keeps its whole list. */
function shownRooms(report: HouseReport, query: string): Shown[] {
  const typed = query.trim().toLowerCase();
  return report.rooms.map((room, at) => {
    const kind = kindOf(room);
    const whole = typed === '' || kind.toLowerCase().includes(typed);
    const items = whole
      ? room.items
      : room.items.filter((item) => item.name.toLowerCase().includes(typed));
    return { room, number: at + 1, kind, items };
  });
}

/** How a tile is tinted: nothing kept, not read yet, holding something out of place, or in order. */
function tileState(room: ReportRoom): 'spare' | 'unseen' | 'flagged' | 'kept' {
  if (room.seenAt === null) return 'unseen';
  if (outOfPlace(room) > 0) return 'flagged';
  return room.holds.length === 0 ? 'spare' : 'kept';
}

interface PlanProps {
  shown: readonly Shown[];
  picked: RoomId | null;
  finding: boolean;
  onPick(room: RoomId): void;
}

interface TileProps extends Omit<PlanProps, 'shown'> {
  each: Shown;
  /** Its grid line east and south, one-based; null for a room the map gave no cell. */
  cell: { column: number; row: number } | null;
}

/** One tile of the map: the room's number, how many copies, what it keeps, how many out of place. */
function Tile({ each, cell, picked, finding, onPick }: TileProps) {
  const { room, number, kind, items } = each;
  const stray = outOfPlace(room);
  return (
    <button
      aria-pressed={picked === room.room}
      className="house-tile"
      data-dim={finding && items.length === 0}
      data-state={tileState(room)}
      onClick={() => onPick(room.room)}
      onMouseDown={keepFocus}
      style={cell === null ? undefined : { gridColumn: cell.column, gridRow: cell.row }}
      type="button"
    >
      <span className="house-tile-number">{number}</span>
      <span className="house-tile-count">
        {room.seenAt === null
          ? t('cards.automations.report.unreadCount')
          : copiesIn(finding ? { items } : room)}
      </span>
      <span className="house-tile-kind">{kind}</span>
      {stray === 0 ? null : (
        <span className="house-tile-stray" title={t('cards.automations.report.stray')}>
          {stray}
        </span>
      )}
      {cell === null
        ? null
        : room.ways
            .filter((way) => SIDES.has(way))
            .map((way) => <span className="house-link" data-way={way} key={way} />)}
    </button>
  );
}

/**
 * The house as the map places it: a tile a room on the map's own cells, a
 * line across the gap for each exit that joins two rooms. Rooms the map gave
 * no cell sit in a row after.
 */
function Plan({ shown, ...tile }: PlanProps) {
  const placed = shown.filter((each) => each.room.place !== null);
  const loose = shown.filter((each) => each.room.place === null);
  // Grid lines start at one, so the house is shifted by its own least column and row.
  const left = Math.min(...placed.map((each) => each.room.place!.x));
  const top = Math.min(...placed.map((each) => each.room.place!.y));
  return (
    <div className="house-plan">
      <div className="house-plan-map">
        {placed.map((each) => {
          const at = each.room.place!;
          const cell = { column: at.x - left + 1, row: at.y - top + 1 };
          return <Tile cell={cell} each={each} key={each.room.room} {...tile} />;
        })}
      </div>
      {loose.length === 0 ? null : (
        <div className="house-plan-loose" title={t('cards.automations.report.unplaced')}>
          {loose.map((each) => (
            <Tile cell={null} each={each} key={each.room.room} {...tile} />
          ))}
        </div>
      )}
    </div>
  );
}

/** The hour and minute a room was read, in the reader's own clock. */
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
/** The day and time a sort last wrote. */
const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** One room's list: its number and kind, when it was read, then a row a kind of item. */
function RoomList({ each, homes }: { each: Shown; homes: ReadonlyMap<RoomId, string> }) {
  const { room, number, kind, items } = each;
  const stray = outOfPlace(room);
  return (
    <section className="house-room" data-room={room.room} data-state={tileState(room)}>
      <header className="house-room-head">
        <span className="house-tile-number">{number}</span>
        <span className="house-room-kind">{kind}</span>
        {room.seenAt === null ? null : (
          <>
            <span className="house-room-seen">
              {t('cards.automations.report.seen', { when: CLOCK.format(room.seenAt) })}
            </span>
            <span className="chip">
              {t('cards.automations.report.copies', { count: copiesIn(room) })}
            </span>
          </>
        )}
        {stray === 0 ? null : (
          <span className="chip warn">
            {t('cards.automations.report.strayCount', { count: stray })}
          </span>
        )}
      </header>
      {room.seenAt === null ? (
        <p className="house-room-note">{t('cards.automations.report.unread')}</p>
      ) : items.length === 0 ? (
        <p className="house-room-note">{t('cards.automations.report.empty')}</p>
      ) : (
        <ul className="house-items">
          {items.map((item) => (
            <li
              className="house-item"
              data-stray={isStray(item)}
              key={`${item.name}:${item.hidden}`}
            >
              <span className="house-item-count">{item.count}</span>
              <span className="house-item-name">
                {item.name}
                {item.hidden ? (
                  <span className="house-item-mark" title={t('cards.automations.report.hidden')}>
                    <Icon name="eye" />
                  </span>
                ) : null}
              </span>
              {item.belongs === null ? null : (
                <span className="chip warn">
                  {t('cards.automations.report.belongs', {
                    room: homes.get(item.belongs) ?? item.belongs
                  })}
                </span>
              )}
              {item.unknown ? (
                <span className="chip warn">{t('cards.automations.report.unknown')}</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The report drawn: the summary, the find, the map and the rooms' lists; a tile picks one room. */
export function HouseReportBody({ report }: { report: HouseReport }) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<RoomId | null>(null);
  const shown = useMemo(() => shownRooms(report, query), [report, query]);
  const homes = useMemo(
    () => new Map(shown.map((each) => [each.room.room, `${each.number} ${each.kind}`] as const)),
    [shown]
  );
  const finding = query.trim() !== '';
  const listed = shown.filter(
    (each) => (picked === null || each.room.room === picked) && (!finding || each.items.length > 0)
  );
  const read = report.rooms.filter((room) => room.seenAt !== null);
  const copies = read.reduce((sum, room) => sum + copiesIn(room), 0);
  const stray = read.reduce((sum, room) => sum + outOfPlace(room), 0);
  return (
    <div className="house-report">
      <p className="house-report-summary">
        <span>{t('cards.automations.report.sorted', { when: DAY.format(report.at) })}</span>
        <span className="chip">
          {t('cards.automations.report.rooms', { read: read.length, count: report.rooms.length })}
        </span>
        <span className="chip">{t('cards.automations.report.copies', { count: copies })}</span>
        {stray === 0 ? null : (
          <span className="chip warn">
            {t('cards.automations.report.strayCount', { count: stray })}
          </span>
        )}
      </p>
      <FindField label={t('cards.automations.report.find')} onChange={setQuery} query={query} />
      <Plan
        finding={finding}
        onPick={(room) => setPicked((was) => (was === room ? null : room))}
        picked={picked}
        shown={shown}
      />
      <div className="house-rooms">
        {listed.length === 0 ? (
          <p className="house-room-note">{t('cards.automations.report.noMatch')}</p>
        ) : (
          listed.map((each) => <RoomList each={each} homes={homes} key={each.room.room} />)
        )}
      </div>
    </div>
  );
}

/**
 * The ganghouse as the character's last sort read it: a map of the rooms by
 * what each keeps, and every room's items under a find. Asked of main when it
 * opens and again as a running sort moves on (`stamp`).
 */
function HouseReportView({ session, stamp }: HouseReportViewProps) {
  const [report, setReport] = useState<HouseReport | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void window.mudengine.houseReport(session).then((answer) => {
      if (live) setReport(answer);
    });
    return () => {
      live = false;
    };
  }, [session, stamp]);

  if (report === undefined) return null;
  if (report === null) {
    return <p className="house-room-note">{t('cards.automations.report.none')}</p>;
  }
  return <HouseReportBody report={report} />;
}

export default memo(HouseReportView);
