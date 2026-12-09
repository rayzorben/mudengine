/**
 * The game view's paper doll on the Self card, from large: the art server's
 * drawing where the body is, a square per worn slot round it with the item
 * and its name, the lines in the region colours (`WornSlots`). Scaled down to
 * the card's width, never up. A press on the drawing shows it whole.
 */
import { memo, useMemo } from 'react';

import type { CharacterState } from '@shared/character';
import type { PortraitView } from '@shared/portrait';
import { useFitScale } from '../hooks/useFitScale';
import { useItemArt } from '../hooks/useItemArt';
import { DOLL_BOX } from '../lib/paperDoll';
import { wornSlotsOf } from '../lib/wornSlots';
import type { Inspect } from './EntityName';
import WornSlots from './game/WornSlots';

function SelfDoll({
  character,
  portrait,
  name,
  onView,
  inspect
}: {
  character: CharacterState;
  portrait: PortraitView;
  /** Whose drawing, for its alt text. */
  name: string;
  /** The drawing pressed: shown whole over the window. */
  onView(): void;
  inspect?: Inspect;
}) {
  const art = useItemArt();
  const worn = useMemo(() => wornSlotsOf(character.inventory), [character.inventory]);
  const [box, scale] = useFitScale<HTMLDivElement>(DOLL_BOX.width);
  return (
    <div className="self-doll" ref={box}>
      <div style={{ zoom: scale }}>
        <WornSlots
          art={art}
          drawing={portrait.picture}
          inspect={inspect}
          name={name}
          onOpen={onView}
          realm={character.realm}
          worn={worn}
        />
      </div>
    </div>
  );
}

export default memo(SelfDoll);
