/**
 * A monster card's Pays tab: what a kill is worth. Experience and experience
 * for each hit point (the figure monsters are compared by) as tiles, then the
 * cash it is made with, what it drops and what it can be asked about.
 */
import Kpi from './viz/Kpi';
import MobAsks from './MobAsks';
import RealmNames from './RealmNames';
import type { MobPaneProps } from './mobPane';
import { meanText } from '../lib/figures';
import { t } from '../lib/i18n';
import { mobPays } from '../lib/mobTraits';

export default function MobPaysTab({
  entry,
  names,
  onAsk
}: Pick<MobPaneProps, 'entry' | 'names' | 'onAsk'>) {
  const { mob } = entry;
  const { cash, drops, asks } = mobPays(mob);
  const experience = mob.experience ?? null;
  return (
    <>
      {/* Drawn whatever the world data states: an experience it does not state is a quiet dash. */}
      <div className="kpis mob-pays">
        <Kpi
          label={t('cards.reference.race.expLabel')}
          value={experience === null ? null : experience.toLocaleString()}
        />
        <Kpi
          label={t('cards.reference.mob.expPerHpLabel')}
          // `hp` is the most the name's rows state, the end that flatters it least.
          value={experience === null || mob.hp <= 0 ? null : meanText(experience / mob.hp)}
        />
      </div>
      <dl className="readout">
        {cash !== null && (
          <>
            <dt>{t('cards.reference.mob.cashLabel')}</dt>
            <dd>{cash}</dd>
          </>
        )}
        {drops.length > 0 && (
          <>
            <dt>{t('cards.reference.mob.dropsLabel')}</dt>
            {/*
              The reverse of an item's "dropped by", and the other of the two
              questions anybody asks about a monster. Capped at six by the build,
              so this is a lead rather than a drop table.
            */}
            <RealmNames names={drops} onName={names.onName} />
          </>
        )}
        {asks.length > 0 && <MobAsks asks={asks} onAsk={onAsk} />}
      </dl>
    </>
  );
}
