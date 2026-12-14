/**
 * A monster card's Fight tab: the tiles of what it is in a fight, the health
 * note where there is one, and how it fights (`MobFight`).
 */
import MobFight from './MobFight';
import MobHealthNote from './MobHealthNote';
import ReferenceFacts from './ReferenceFacts';
import type { MobPaneProps } from './mobPane';

export default function MobFightTab({
  entry,
  names,
  strip,
  realm
}: Pick<MobPaneProps, 'entry' | 'names' | 'strip' | 'realm'>) {
  return (
    <>
      <ReferenceFacts entry={entry} names={strip} />
      <dl className="readout">
        <MobHealthNote learned={entry.learned} mob={entry.mob} />
        <MobFight mob={entry.mob} names={names} realm={realm} spells={entry.spells} />
      </dl>
    </>
  );
}
