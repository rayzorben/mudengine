import type { PartyShort, PartyShortChoice } from '@shared/walk';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import Icon from './Icon';

/**
 * The walk waits on the player: a member has no item an exit asks of everyone,
 * and none could be got. Its two answers are buttons with their words on: as icons in the
 * heading they were not found (Ray, 2027-01-01).
 */
export default function PartyShortAsk({
  short,
  onChoose
}: {
  short: PartyShort;
  onChoose(choice: PartyShortChoice): void;
}) {
  const { who, item, into, anotherWay } = short;
  return (
    <div className="party-short" role="group">
      <p className="party-short-line">
        <Icon name="alertTriangle" />
        <span>
          {t('cards.navigation.route.partyShortLine', { who: who.join(', '), item, into })}
        </span>
      </p>
      <div className="loop-controls">
        <button
          className="primary"
          data-action="party-get"
          onClick={() => onChoose('get')}
          onMouseDown={keepFocus}
          type="button"
        >
          {t('cards.navigation.actions.getForParty', { item })}
        </button>
        {anotherWay && (
          <button
            className="quiet"
            data-action="party-another-way"
            onClick={() => onChoose('another-way')}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('cards.navigation.actions.anotherWay')}
          </button>
        )}
      </div>
    </div>
  );
}
