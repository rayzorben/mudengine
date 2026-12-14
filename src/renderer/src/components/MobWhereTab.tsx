/**
 * A monster card's Where tab: where to go for one. The realm's two placements
 * are two different claims and are two rows: `Rooms.NPC` says this creature
 * *lives* here, while a lair says it is one candidate for a regeneration slot.
 * Stating the second as the first would promise a monster that is one of five
 * the room might have up.
 */
import PlacesIn from './PlacesIn';
import type { MobPaneProps } from './mobPane';
import { t } from '../lib/i18n';

function spawnChoose(room: string): string {
  return t('cards.reference.mob.spawnChooseTitle', { room });
}

export default function MobWhereTab({
  entry,
  onRoom,
  onResize
}: Pick<MobPaneProps, 'entry' | 'onRoom' | 'onResize'>) {
  const { places } = entry;
  /*
   * Split at the point of display rather than in two fields on the wire: it is
   * one index and one cap over the realm's placements, and which of the two
   * claims each carries is `via`. The overflow count belongs to the list as a
   * whole and the ranking puts every resident ahead of every lair, so it can
   * only ever have come off the lair end.
   */
  const residents = places?.spawns.filter((spawn) => spawn.via === 'npc') ?? [];
  const lairs = places?.spawns.filter((spawn) => spawn.via === 'lair') ?? [];
  return (
    <dl className="readout">
      {residents.length > 0 && (
        <>
          <dt>{t('cards.reference.mob.livesLabel')}</dt>
          <PlacesIn
            choose={spawnChoose}
            more={0}
            onResize={onResize}
            onRoom={onRoom}
            spawns={residents}
          />
        </>
      )}
      {lairs.length > 0 && (
        <>
          <dt>{t('cards.reference.mob.spawnsLabel')}</dt>
          <PlacesIn
            choose={spawnChoose}
            more={places?.more ?? 0}
            onResize={onResize}
            onRoom={onRoom}
            spawns={lairs}
          />
        </>
      )}
    </dl>
  );
}
