/**
 * The attack and weapon a monster's row says to fight it with (`MobRule.attack`,
 * `MobRule.wield`), at an opening: the row's weapon goes in hand, or the notice
 * says why it stays in the pack. Once that monster is gone the character's own
 * weapon goes back, and no other is attacked until it is on
 * (`EquipmentManager.owedBack`). The putting on and off is `EquipmentManager`'s. See `mudengine-automation` › `parts/gear.md`.
 */
import { t } from '../app/i18n';
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { sameItem } from '../../shared/items';
import { mobArmsFor, rowName, type MobArmsSettings, type RowNamed } from '../../shared/mobRules';
import type { RowDecline, WeaponReach, WieldReason } from '../../shared/reach';
import { mobKey } from '../../shared/world';

export interface RowArmsEvents {
  /** Put `weapon` in hand ahead of the attack on `target` (`EquipmentManager.wieldFor`). */
  wield?(state: CharacterState, weapon: string, target: string, why: WieldReason): void;
  /** Why the weapon `target`'s row names stays in the pack; null where it goes in or nothing is known (`handReach`). */
  rowDecline?(state: CharacterState, target: string, wanted: string): RowDecline | null;
  /** The weapon lent for an earlier monster stays in hand for `target` (`EquipmentManager.keepFor`). */
  keepWeapon?(state: CharacterState, target: string): void;
  notice?: NoticeSink;
}

export class RowArms {
  /** Why each row's weapon was last said to stay in the pack, so a heal's `*Combat Off*` does not say it again. */
  private readonly said = new Map<string, RowDecline>();

  constructor(
    private readonly events: RowArmsEvents,
    private readonly settings: () => MobArmsSettings
  ) {}

  /** The attack word the monster's row names, or null for the character's own. */
  attack(who: RowNamed): string | null {
    return mobArmsFor(this.settings(), who).attack;
  }

  /** The weapon the opening asks for by name: the row's, the smash weapon for a row that smashes, or null. */
  wanted(who: RowNamed): string | null {
    return mobArmsFor(this.settings(), who).wield;
  }

  /** Why the reach puts a weapon in hand, or null where it puts none there. */
  reason(who: RowNamed, reach: WeaponReach): WieldReason | null {
    if (reach.kind !== 'swap') return null;
    const wanted = this.wanted(who);
    return wanted !== null && sameItem(reach.weapon, wanted) ? 'row' : 'reach';
  }

  /** The opening's weapon goes in hand; a row's weapon left in the pack is said with why, whatever goes in instead. */
  arm(state: CharacterState, target: string, who: RowNamed, reach: WeaponReach): void {
    const why = this.reason(who, reach);
    const byRow = this.wanted(who);
    if (byRow !== null && why !== 'row') this.sayDeclined(state, target, who, byRow);
    if (why !== null && reach.kind === 'swap') {
      this.events.wield?.(state, reach.weapon, target, why);
    } else if (byRow !== null) {
      // Asked for by name and not put in: what is in hand is this monster's weapon now.
      this.events.keepWeapon?.(state, target);
    }
  }

  reset(): void {
    this.said.clear();
  }

  /** Once per monster, weapon and reason, until the weapon can go in hand again. */
  private sayDeclined(state: CharacterState, target: string, who: RowNamed, weapon: string): void {
    // Null is an unread pack or the weapon already in hand.
    const declined = this.events.rowDecline?.(state, target, weapon) ?? null;
    const key = `${mobKey(typeof who === 'string' ? who : rowName(who))}|${weapon.toLowerCase()}`;
    if (declined === null) {
      this.said.delete(key);
    } else if (this.said.get(key) !== declined) {
      this.said.set(key, declined);
      this.events.notice?.(rowDeclineWords(declined, weapon, target), 'row-weapon');
    }
  }
}

/** One sentence per reason a row's weapon stays in the pack. */
function rowDeclineWords(why: RowDecline, weapon: string, target: string): string {
  switch (why) {
    case 'missing':
      return t('automation.gear.rowWeaponMissing', { weapon, target });
    case 'not-weapon':
      return t('automation.gear.rowWeaponNotWeapon', { weapon, target });
    case 'barred':
      return t('automation.gear.rowWeaponBarred', { weapon, target });
    case 'refused':
      return t('automation.gear.rowWeaponRefused', { weapon, target });
    case 'misses':
      return t('automation.gear.rowWeaponMisses', { weapon, target });
    default: {
      const unhandled: never = why;
      return unhandled;
    }
  }
}
