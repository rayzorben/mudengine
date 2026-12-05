/**
 * The Loops page: the loop running with its Stop, then every loop there is,
 * found by name, area or a room it visits (`LoopRow.search`). Choosing a row
 * goes where the Loops modal's choice goes (`useLoopJoin`), unfiled.
 */
import { memo, useEffect, useMemo, useState } from 'react';

import { t } from '../../lib/i18n';
import { loopMatches, type LoopChoice, type LoopDestination, type LoopRow } from '../../lib/loops';
import PhoneLoopCard, { type LoopFacts } from './PhoneLoopCard';

/** Rows drawn at once: a shelf is hundreds, and a phone reads a screenful. */
const SHOWN = 40;

export interface PhoneLoopsProps {
  rows: readonly LoopRow[];
  loading: boolean;
  /** What the running loop's card is drawn from, with the room's picture behind it. */
  loop: LoopFacts;
  art: string | null;
  choose(choice: LoopChoice, destination: LoopDestination): void;
  /** Asks for the shelf: this tab has no modal whose opening would. */
  load(): void;
}

function PhoneLoops({ rows, loading, loop, art, choose, load }: PhoneLoopsProps) {
  const [query, setQuery] = useState('');
  useEffect(load, [load]);
  const found = useMemo(() => loopMatches(rows, query), [rows, query]);
  return (
    <div className="phone-loops">
      <PhoneLoopCard {...loop} art={art} />
      <input
        aria-label={t('phone.loops.findAria')}
        className="phone-glass phone-find"
        enterKeyHint="search"
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('phone.loops.find')}
        type="search"
        value={query}
      />
      {loading && <p className="phone-quiet">{t('phone.loops.loading')}</p>}
      {!loading && found.length === 0 && <p className="phone-quiet">{t('phone.loops.none')}</p>}
      <ul>
        {found.slice(0, SHOWN).map((row) => (
          <li className="phone-glass phone-row" key={row.key}>
            <div>
              <b>{row.shortName}</b>
              <small>{t('phone.loops.rowDetail', { area: row.category, stops: row.stops })}</small>
            </div>
            <button onClick={() => choose(row.choice, 'none')} type="button">
              {t('phone.loops.run')}
            </button>
          </li>
        ))}
      </ul>
      {found.length > SHOWN && (
        <p className="phone-quiet">{t('phone.loops.more', { count: found.length - SHOWN })}</p>
      )}
    </div>
  );
}

export default memo(PhoneLoops);
