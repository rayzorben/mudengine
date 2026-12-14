/**
 * The health tile states the figure. This row is drawn only where there is
 * something to say against it: the rows sharing the name disagree, the
 * figures are one row's of several, or this character's fights have seen it
 * survive more. What else fighting taught is on a hover, and on the Record tab.
 */
import { t } from '../lib/i18n';
import { learnedText } from '../lib/mobRecord';
import { mobHealth } from '../lib/reference';
import type { MobLoreEntry } from '@shared/lore';
import type { WorldMob } from '@shared/world';

export default function MobHealthNote({
  mob,
  learned
}: {
  mob: WorldMob;
  learned: MobLoreEntry | null;
}) {
  /*
   * Seen to survive more than the realm says it has: against the low end of a
   * range, because the bar works from the high end and a monster the rows
   * disagree about is the one whose figure is least to be trusted.
   */
  const outlived = learned !== null && learned.survived > (mob.span?.[0] ?? mob.hp);
  if (mob.span === undefined && mob.row === undefined && !outlived) return null;
  return (
    <>
      <dt>{t('cards.player.detail.health')}</dt>
      <dd title={learned === null ? undefined : learnedText(learned)}>
        {mobHealth(mob)}
        {mob.span && <span className="quiet">{t('cards.reference.mob.healthRangeNote')}</span>}
        {/*
          And which of the realm's rows these figures are, where the room the
          reader is standing in resolved the name to one of several. A card
          showing one row's numbers under a name that holds two is making a
          claim, so it says which row and on what evidence: the room's own
          lair, or the next row sharing the name being a long way off.
        */}
        {mob.row !== undefined && (
          <span className="quiet">
            {mob.row.how === 'here'
              ? t('cards.reference.mob.rowHere', { id: mob.row.id })
              : t('cards.reference.mob.rowNearest', {
                  id: mob.row.id,
                  steps: mob.row.steps,
                  far: mob.row.beyond ?? 0
                })}
          </span>
        )}
        {outlived && learned !== null && (
          <span className="chip warn">
            {t('cards.reference.mob.learnedSurvived', { hp: learned.survived })}
          </span>
        )}
      </dd>
    </>
  );
}
