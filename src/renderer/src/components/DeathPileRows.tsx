import CountedNames, { type CountedNamesProps } from './CountedNames';
import { RoomName } from './EntityName';
import Sentence from './Sentence';
import { t } from '../lib/i18n';
import { owed, pileRoom, type DeathPiles } from '@shared/deathPile';
import { countedLabel } from '@shared/items';

export interface DeathPileRowsProps {
  piles: DeathPiles;
  inspect: CountedNamesProps['inspect'];
  /** Opens the route panel at a pile's room. Null on a pinned float, which cannot. */
  goToRoom: ((room: string) => void) | null | undefined;
}

const when = (at: number): string => new Date(at).toLocaleString();

/**
 * The Inventory card's Death Pile row: each death's list with the room died
 * in, what is still out as names that open their cards, and what is back
 * struck through. Nothing where no list is open.
 */
export default function DeathPileRows({
  piles,
  inspect,
  goToRoom
}: DeathPileRowsProps): React.JSX.Element | null {
  if (piles.length === 0) return null;
  return (
    <>
      <dt>{t('cards.inventory.deathPileLabel')}</dt>
      <dd className="death-pile">
        {piles.map((pile) => {
          const at = pileRoom(pile);
          const out = owed(pile).map((item) => ({ ...item, count: item.left }));
          // Coins have no card to open: they follow the items as plain words.
          const things = out.filter((item) => item.coin === undefined);
          const coins = out.filter((item) => item.coin !== undefined).map(countedLabel);
          const back = pile.items
            .filter((item) => item.left < item.count)
            .map((item) => countedLabel({ name: item.name, count: item.count - item.left }));
          return (
            <div
              key={pile.at}
              title={
                pile.acquiredAt === null
                  ? t('cards.inventory.deathPileTooltip', { died: when(pile.at) })
                  : t('cards.inventory.deathPileTooltipAcquired', {
                      died: when(pile.at),
                      acquired: when(pile.acquiredAt)
                    })
              }
            >
              <Sentence
                parts={{
                  items: (
                    <>
                      <CountedNames inspect={inspect} items={things} />
                      {things.length > 0 && coins.length > 0 && ', '}
                      {coins.join(', ')}
                    </>
                  ),
                  room: (
                    <RoomName open={goToRoom} room={at}>
                      {pile.name ?? at}
                    </RoomName>
                  )
                }}
                text={t('cards.inventory.deathPileRoom')}
              />
              {back.length > 0 && <s> {back.join(', ')}</s>}
            </div>
          );
        })}
      </dd>
    </>
  );
}
