/**
 * What this character's own records say about a monster, as one sentence each:
 * the fight record and what fighting taught of its health. The monster card
 * shows them on a hover, beside the figure each one is about.
 */
import { meanText } from './figures';
import { t } from './i18n';
import { ago } from './players';
import type { FightSummary } from '@shared/fights';
import type { MobLoreEntry } from '@shared/lore';

/** Fights and kills, the averages of a fight, and when the last one was. */
export function foughtText(fights: FightSummary, now: number): string {
  const parts = [
    fights.fights === 1
      ? fights.kills === 1
        ? t('cards.reference.mob.foughtOnceKilled')
        : t('cards.reference.mob.foughtOnceNot')
      : t('cards.reference.mob.foughtTimes', { fights: fights.fights, kills: fights.kills }),
    // A mean under ten keeps a decimal, so a fight in which damage was dealt never reads `0 damage`.
    t('cards.reference.mob.foughtDamage', {
      damage: meanText(fights.meanMine),
      blows: meanText(fights.meanBlows)
    })
  ];
  if (fights.meanMs !== null) {
    parts.push(
      t('cards.reference.mob.foughtDuration', { seconds: Math.round(fights.meanMs / 1000) })
    );
  }
  if (fights.opened < fights.fights) {
    parts.push(t('cards.reference.mob.foughtJoined', { joined: fights.fights - fights.opened }));
  }
  if (fights.followed > 0) {
    parts.push(t('cards.reference.mob.foughtFollowed', { followed: fights.followed }));
  }
  parts.push(t('cards.reference.mob.foughtLast', { agoText: ago(fights.latest, now) }));
  return `${t('cards.reference.mob.foughtLabel')}: ${parts.join('')}`;
}

/** Kills on record and the least damage that made one. */
export function learnedText(learned: MobLoreEntry): string {
  const kills =
    learned.kills === 1
      ? t('cards.reference.mob.learnedKills.one')
      : t('cards.reference.mob.learnedKills.many', { kills: learned.kills });
  const least =
    learned.kill === null ? '' : t('cards.reference.mob.learnedLeastKill', { hp: learned.kill });
  return `${t('cards.reference.mob.learnedLabel')}: ${kills}${least}`;
}
