import Icon, { type IconName } from './Icon';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { WeaponAttack } from '@shared/weaponSwings';

/** Each attack's glyph: on its switch, and beside each figure it makes. */
export const ATTACK_ICON: Readonly<Record<WeaponAttack, IconName>> = {
  attack: 'sword',
  bash: 'hammer',
  smash: 'bolt',
  backstab: 'eyeOff'
};

export function attackWord(attack: WeaponAttack): string {
  switch (attack) {
    case 'attack':
      return t('cards.slotPeek.method.attack');
    case 'bash':
      return t('cards.slotPeek.method.bash');
    case 'smash':
      return t('cards.slotPeek.method.smash');
    case 'backstab':
      return t('cards.slotPeek.method.backstab');
    default: {
      const unhandled: never = attack;
      return String(unhandled);
    }
  }
}

export interface WeaponAttackPicksProps {
  /** The attacks this character can make. */
  offered: readonly WeaponAttack[];
  chosen: readonly WeaponAttack[];
  toggle(attack: WeaponAttack): void;
}

/**
 * Which attacks the weapon list is ranked by, a switch each. The last one on
 * stays on: with none, no weapon has a figure to be ranked by.
 */
export default function WeaponAttackPicks({ offered, chosen, toggle }: WeaponAttackPicksProps) {
  return (
    <div
      aria-label={t('cards.slotPeek.attacksLabel')}
      className="chip-row weapon-attacks"
      role="group"
    >
      {offered.map((attack) => {
        const on = chosen.includes(attack);
        return (
          <button
            aria-pressed={on}
            className="chip pick"
            data-attack={attack}
            disabled={on && chosen.length === 1}
            key={attack}
            onClick={() => toggle(attack)}
            onMouseDown={keepFocus}
            type="button"
          >
            <Icon name={ATTACK_ICON[attack]} />
            {attackWord(attack)}
          </button>
        );
      })}
    </div>
  );
}
