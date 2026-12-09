/**
 * The Self card's live head: HP and mana or kai as the game view's bars, with
 * Run and Rest marked and the last change on each, the health trace from
 * medium, and the status icons (`StatusIcons`): the fight, resting, spells and
 * afflictions, unknown ones as `?`.
 */
import { memo } from 'react';

import type { CharacterState } from '@shared/character';
import { healthFraction } from '@shared/automation';
import { useLastChange, type LastChange } from '../hooks/useLastChange';
import { signed } from '../lib/figures';
import HealthTrace from './HealthTrace';
import StatusIcons from './game/StatusIcons';
import VitalMeters from './game/VitalMeters';

/** A figure's last move, drawn afresh on each move and faded by CSS. */
function Change({ change }: { change: LastChange | null }) {
  if (change === null) return null;
  return (
    <span className="self-change" data-tone={change.by < 0 ? 'down' : 'up'} key={change.count}>
      {signed(change.by)}
    </span>
  );
}

function SelfVitals({
  character,
  runBelow,
  restBelow
}: {
  character: CharacterState;
  /** Run and Rest, as shares of health, from the character's own file; null while unknown. */
  runBelow: number | null;
  restBelow: number | null;
}) {
  const { vitals } = character;
  const hp = useLastChange(vitals.hp);
  const mana = useLastChange(vitals.manaType === null ? null : vitals.mana);
  return (
    <div className="self-vitals">
      <div className="gv-vitals">
        <VitalMeters
          notes={{ hp: <Change change={hp} />, mana: <Change change={mana} /> }}
          restBelow={restBelow}
          runBelow={runBelow}
          vitals={vitals}
        />
      </div>
      <div className="from-medium">
        <HealthTrace restBelow={restBelow} runBelow={runBelow} share={healthFraction(character)} />
      </div>
      <StatusIcons character={character} />
    </div>
  );
}

export default memo(SelfVitals);
