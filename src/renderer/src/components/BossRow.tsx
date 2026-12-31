/**
 * One boss on the Bosses card: its mark, its room, what happened to it and
 * its one figure; pressed, its regen time, how it appears, the sightings and
 * kills on record, and the way there.
 */
import type { Inspect } from './EntityName';
import Icon from './Icon';
import MapGlyph from './MapGlyph';
import Ring from './viz/Ring';
import { bossFigure, eventText, historyText, placingText, standingFace } from '../lib/bosses';
import { dayAndTime } from '../lib/clock';
import { hoursClockText } from '../lib/clockText';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { GlyphName } from '../lib/mapGlyphs';
import { bossRoom, type BossReading } from '@shared/bosses';

export interface BossRowProps {
  reading: BossReading;
  self: string | null;
  now: number;
  open: boolean;
  onToggle(): void;
  goToRoom: ((room: string) => void) | null;
  inspect?: Inspect | undefined;
}

export default function BossRow(props: BossRowProps) {
  const { reading, self, now, open, onToggle } = props;
  const { boss, standing, share } = reading;
  const { glyph, tone } = standingFace(standing);
  const { figure, note } = bossFigure(reading, now);
  return (
    <li className="boss-row" data-open={open}>
      <button
        aria-expanded={open}
        className="boss-press"
        onClick={onToggle}
        onMouseDown={keepFocus}
        type="button"
      >
        <span className="boss-mark" data-ring={glyph === 'skull'}>
          {glyph === 'skull' && <Ring arcs={[{ fraction: share, tone }]} />}
          <Glyph name={glyph} />
        </span>
        <span className="boss-main">
          <b>{boss.name}</b>
          <span className="boss-where">
            {bossRoom(reading).roomName ?? t('cards.bosses.noRoom')}
            {boss.say !== null && <code>{boss.say}</code>}
          </span>
          <span className="boss-line">{historyText(boss, self, now)}</span>
        </span>
        <span className="boss-figure">
          <b>{figure}</b>
          <em>{note}</em>
        </span>
      </button>
      {open && <Detail {...props} />}
    </li>
  );
}

function Detail({ reading, self, now, goToRoom, inspect }: BossRowProps) {
  const { boss } = reading;
  const { room } = bossRoom(reading);
  return (
    <div className="boss-detail">
      <dl className="readout">
        <dt>{t('cards.bosses.regenLabel')}</dt>
        <dd>{t('cards.bosses.regen', { clock: hoursClockText(boss.regenHours) })}</dd>
        <dt>{t('cards.bosses.placingLabel')}</dt>
        <dd>{placingText(boss)}</dd>
      </dl>
      <ol className="boss-log">
        {boss.events.map((event) => (
          <li data-kind={event.kind} key={`${event.kind}${event.at}`}>
            {event.kind === 'killed' ? (
              <Glyph name="skull" />
            ) : (
              <Icon name={event.kind === 'seen' ? 'eye' : 'eyeOff'} />
            )}
            <span>{eventText(event, self)}</span>
            <span className="boss-log-room">
              {event.roomName} {event.room !== null && <small>{event.room}</small>}
            </span>
            <time>{dayAndTime(event.at, now)}</time>
          </li>
        ))}
      </ol>
      <div className="boss-acts">
        {goToRoom !== null && room !== null && (
          <button onClick={() => goToRoom(room)} onMouseDown={keepFocus} type="button">
            <Icon name="route" />
            {t('cards.bosses.goThere')}
          </button>
        )}
        {inspect !== undefined && (
          <button
            onClick={(event) => inspect(boss.name, event.currentTarget, 'mob')}
            onMouseDown={keepFocus}
            type="button"
          >
            <Icon name="search" />
            {t('cards.bosses.monsterCard')}
          </button>
        )}
      </div>
    </div>
  );
}

/** One of the map's glyphs outside a map: the crown and skull its boss badge wears. */
function Glyph({ name }: { name: GlyphName }) {
  return (
    <svg aria-hidden="true" className="boss-glyph" viewBox={GLYPH_BOX}>
      <MapGlyph name={name} size={GLYPH_UNITS} x={GLYPH_UNITS / 2} y={GLYPH_UNITS / 2} />
    </svg>
  );
}

/** The units a glyph's path is written in. */
const GLYPH_UNITS = 24;
const GLYPH_BOX = `0 0 ${GLYPH_UNITS} ${GLYPH_UNITS}`;
