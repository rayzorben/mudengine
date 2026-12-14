/**
 * *Can I fight this?*, under the regen time on every tab of a monster card,
 * tinted as the danger it states. The same `Verdict` auto-combat ranks on
 * (`src/shared/verdict.ts`), so this box and the engine's choice cannot
 * disagree. Three figures with the provenance in the words: what it costs to
 * leave standing, what it costs to kill, and the health the fight is expected
 * to take, each *up to* because each is a bound in the cautious direction. A
 * missing half reads as unknown, never as a number.
 */
import Icon from './Icon';
import { t } from '../lib/i18n';
import type { Verdict } from '@shared/verdict';

export default function MobVerdict({ verdict }: { verdict: Verdict | null }) {
  if (verdict === null || verdict.menace === null) {
    return (
      <div className="mob-verdict" data-known="false">
        <Icon name="alertTriangle" />
        <div className="mob-verdict-text">
          <span className="mob-verdict-label">{t('cards.verdict.label')}</span>
          <span className="quiet-note">{t('cards.verdict.unknown')}</span>
        </div>
      </div>
    );
  }
  const { menace, rounds, cost } = verdict;
  return (
    <div className="mob-verdict" data-known="true">
      <Icon name="alertTriangle" />
      <div className="mob-verdict-text">
        <span className="mob-verdict-label">{t('cards.verdict.label')}</span>
        <b>{t('cards.verdict.perRound', { hp: Math.round(menace.perRound) })}</b>
        <span className="quiet">
          {rounds === null
            ? t('cards.verdict.roundsUnknown')
            : rounds.from === 'bound'
              ? t('cards.verdict.roundsBound', { rounds: Math.ceil(rounds.value) })
              : t('cards.verdict.roundsAbout', { rounds: Math.round(rounds.value) })}
          {cost !== null && (
            <>
              {' · '}
              {cost.from === 'bound'
                ? t('cards.verdict.costBound', { hp: Math.round(cost.value) })
                : t('cards.verdict.costAbout', { hp: Math.round(cost.value) })}
            </>
          )}
        </span>
      </div>
    </div>
  );
}
