/**
 * A monster card's Record tab: this character's own fights with it, from its
 * fight log (`FightSummary`), and what fighting taught of its health
 * (`MobLoreEntry`). The same sentences the regen time's hover carries.
 */
import Kpi from './viz/Kpi';
import type { MobPaneProps } from './mobPane';
import { useAgoNow } from '../hooks/useNow';
import { t } from '../lib/i18n';
import { foughtText, learnedText } from '../lib/mobRecord';
import { ago } from '../lib/players';

export default function MobRecordTab({ entry }: Pick<MobPaneProps, 'entry'>) {
  const { fights, learned } = entry;
  const now = useAgoNow(fights !== null);
  return (
    <>
      {fights !== null && (
        <div className="kpis mob-record">
          <Kpi label={t('cards.reference.mob.record.fights')} value={String(fights.fights)} />
          <Kpi label={t('cards.reference.mob.record.kills')} value={String(fights.kills)} />
          <Kpi label={t('cards.reference.mob.record.last')} value={ago(fights.latest, now)} />
        </div>
      )}
      <div className="mob-record-lines">
        {fights !== null && <p>{foughtText(fights, now)}</p>}
        {learned !== null && <p>{learnedText(learned)}</p>}
      </div>
    </>
  );
}
