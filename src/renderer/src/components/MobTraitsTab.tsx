/**
 * A monster card's Traits tab: how it behaves, as chips (`traitChips`: the
 * realm's word for its temper and each note on it, the alignment cost,
 * undead), then what it resists and ignores (`EffectRows`, format 14). The
 * realm file carries every value every row sharing the name states, and
 * `effectValues` reduces here: the cautious end of a magnitude, every member
 * of a set.
 */
import EffectRows from './EffectRows';
import type { MobPaneProps } from './mobPane';
import { traitChips } from '../lib/mobTraits';

export default function MobTraitsTab({
  entry,
  names,
  realm
}: Pick<MobPaneProps, 'entry' | 'names' | 'realm'>) {
  return (
    <>
      <div className="mob-traits">
        {traitChips(entry).map((chip) => (
          <span
            className={chip.tone === null ? 'chip' : `chip ${chip.tone}`}
            data-trait={chip.key}
            key={chip.key}
          >
            {chip.text}
          </span>
        ))}
      </div>
      <dl className="readout">
        <EffectRows names={names} pairs={entry.mob.abilities ?? []} realm={realm} table="mob" />
      </dl>
    </>
  );
}
