/**
 * The game view's player bar (todo 140): name and level; HP and mana or kai as
 * stacked bars with the totals on them and Run and Rest marked on the HP bar;
 * exp with what is owed and the time to level; status icons; exp rate and the
 * coins carried. The view switches stand over its last column (`.gv-switches`,
 * todo 04). An unknown figure is shown as unknown, never as 0.
 */
import { memo } from 'react';

import type { CharacterState } from '@shared/character';
import { experienceOf, levelShare } from '@shared/experience';
import { levelIn, type CombatTally } from '@shared/tally';
import { useNow } from '../../hooks/useNow';
import { coinText } from '../../lib/coins';
import { t } from '../../lib/i18n';
import { compact, statsExpRate } from '../../lib/rates';
import { duration } from '../../lib/stats';
import StatusIcons from './StatusIcons';
import VitalMeters from './VitalMeters';

export interface PlayerBarProps {
  character: CharacterState;
  statsBase: CombatTally | null;
  /** Run and Rest, as shares of health; null while unknown. */
  runBelow: number | null;
  restBelow: number | null;
  /** The character's name as its file states it, until the realm says it. */
  profileName: string | null;
}

function PlayerBar({ character, statsBase, runBelow, restBelow, profileName }: PlayerBarProps) {
  const name = character.name ?? profileName;
  const { vitals, progress } = character;
  const { standing, owed } = experienceOf(progress);
  // The rate falls between kills, when no push redraws the bar.
  const now = useNow();
  const perHour = statsExpRate(character.tally, statsBase, now);
  const toLevel = levelIn(owed.value, perHour);
  const nextAt = standing?.next ?? null;
  const expShare = levelShare(progress);
  const coins = coinText(character.inventory.coins, 2);

  return (
    <header className="gv-hud gv-glass gv-player">
      <div className="gv-player-id">
        <div className="gv-avatar">{(name ?? '?')[0]}</div>
        <div>
          <b>{name ?? t('game.bar.unknownName')}</b>
          <span>
            {[character.className, progress.level === null ? null : String(progress.level)]
              .filter((one) => one !== null)
              .join(' ')}
          </span>
        </div>
      </div>
      <div className="gv-vitals">
        <VitalMeters restBelow={restBelow} runBelow={runBelow} vitals={vitals} />
      </div>
      <div className="gv-exp">
        <div className="gv-exp-row">
          <b>
            {expShare === null ? '?' : Math.floor(expShare * 100)}
            <small>{t('game.bar.expShare')}</small>
          </b>
          <span>
            {owed.value === null
              ? t('game.bar.expOwedUnknown')
              : nextAt === null
                ? t('game.bar.expOwed', { owed: owed.value.toLocaleString() })
                : t('game.bar.expOwedTo', { owed: owed.value.toLocaleString(), level: nextAt })}
            {toLevel === null ? '' : ` · ${duration(toLevel)}`}
          </span>
        </div>
        <div className="gv-thin" data-unknown={expShare === null ? 'true' : undefined}>
          <i style={{ width: `${(expShare ?? 0) * 100}%` }} />
        </div>
      </div>
      <StatusIcons character={character} />
      <div className="gv-figures">
        <div>
          <span>{t('game.bar.expRate')}</span>
          <b>{perHour === null ? '—' : t('game.bar.perHour', { value: compact(perHour) })}</b>
        </div>
        <div>
          <span>{t('game.bar.coins')}</span>
          <b>
            {character.inventory.wealth === null
              ? '?'
              : coins.length > 0
                ? coins
                : t('game.bar.noCoins')}
          </b>
        </div>
      </div>
    </header>
  );
}

export default memo(PlayerBar);
