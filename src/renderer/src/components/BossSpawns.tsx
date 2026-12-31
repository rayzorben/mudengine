/**
 * The Bosses card's two boxes for a realm with personal monster spawns: the
 * bosses this character is flagged for, each over the time it still cannot
 * fight it, and its summon charges with what earns the next. Nothing is drawn
 * on a realm that prints neither (`src/shared/personalSpawns.ts`).
 */
import { Fragment } from 'react';

import Icon from './Icon';
import { chargeLabel } from '../lib/bosses';
import { dayAndTime } from '../lib/clock';
import { t } from '../lib/i18n';
import { clockText } from '@shared/clockText';
import { flagsRunning, type PersonalSpawns } from '@shared/personalSpawns';

export default function BossSpawns({ spawns, now }: { spawns: PersonalSpawns; now: number }) {
  const flags = flagsRunning(spawns, now);
  const { charges, listedAt } = spawns;
  return (
    <>
      {flags.length > 0 && (
        <section className="boss-group" data-standing="flagged">
          <h3 title={t('cards.bosses.flagged.hint')}>
            {t('cards.bosses.flagged.title')} <span>{flags.length}</span>
          </h3>
          <ul>
            {/* Two bosses can share a name, and then each has a line. */}
            {flags.map((flag, index) => (
              <li className="boss-row boss-flag" key={`${flag.name}|${index}`}>
                <Icon name="lock" />
                <span className="boss-main">
                  <b>{flag.name}</b>
                </span>
                <span className="boss-figure">
                  <b>{clockText((flag.until - now) / 1000)}</b>
                  {/* `5h` is up to 5h 59m: the server rounds down, so this is the latest it can be. */}
                  <em title={dayAndTime(flag.until, now)}>{t('cards.bosses.atLatest')}</em>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {charges !== null && (
        <section
          className="boss-group"
          data-ready={charges.available.have > 0}
          data-standing="charges"
        >
          <h3 title={t('cards.bosses.charges.hint')}>
            {t('cards.bosses.charges.title')}{' '}
            <span>{t('cards.bosses.charges.count', { ...charges.available })}</span>
          </h3>
          <dl className="readout">
            <dt>{t('cards.bosses.charges.banked')}</dt>
            <dd>{t('cards.bosses.charges.count', { ...charges.banked })}</dd>
            {charges.progress.map(({ source, value, note }) => (
              <Fragment key={source}>
                <dt>{chargeLabel(source)}</dt>
                <dd>
                  {value}
                  {note !== null && <small> {note}</small>}
                </dd>
              </Fragment>
            ))}
          </dl>
          {listedAt !== null && (
            <p className="boss-asked">
              {t('cards.bosses.charges.asOf', { time: dayAndTime(listedAt, now) })}
            </p>
          )}
        </section>
      )}
    </>
  );
}
