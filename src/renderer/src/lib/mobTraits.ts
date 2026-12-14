/**
 * What a monster card's Traits and Pays tabs list, read once for the tab and
 * for the count its tab wears (`mobTabs`), so the two cannot disagree.
 */
import { avoidNote } from './avoid';
import { t } from './i18n';
import { cashText, type ReferenceEntry } from './reference';
import { DISPOSITION_WORD, STATIONARY_TYPE, UNCHARMABLE_LEVEL } from '@shared/mobs';
import type { RowPeace } from '@shared/mobRules';
import type { MobAsk, WorldMob } from '@shared/world';

type MobEntry = Extract<ReferenceEntry, { kind: 'mob' }>;

export interface TraitChip {
  key: string;
  text: string;
  /** `bad` for a monster that attacks on sight, `warn` for an alignment cost. */
  tone: 'bad' | 'warn' | null;
}

/** The Reference card's words for each claim a row can make (todo 818); a new claim must be worded. */
const TEMPER_ROW: Record<RowPeace, () => string> = {
  friend: () => t('cards.reference.mob.temperRowFriend'),
  'not-hostile': () => t('cards.reference.mob.temperRowNotHostile')
};

/** How it behaves: the realm's word for its temper and each note on it, its cost, undead. */
export function traitChips(entry: MobEntry): TraitChip[] {
  const { mob, peace } = entry;
  const chips: TraitChip[] = [
    {
      key: 'temper',
      text:
        mob.disposition === null
          ? t('cards.reference.mob.temperUnknown')
          : DISPOSITION_WORD[mob.disposition],
      tone: mob.disposition === 'hostile' ? 'bad' : null
    }
  ];
  if (mob.uncertain) {
    chips.push({
      key: 'uncertain',
      text: t('cards.reference.mob.temperUncertainNote'),
      tone: null
    });
  }
  // The character's own row, beside the realm's word (todo 818).
  if (peace !== null) chips.push({ key: 'peace', text: TEMPER_ROW[peace](), tone: null });
  if (mob.avoid !== undefined) chips.push({ key: 'avoid', text: avoidNote(mob.avoid), tone: null });
  if (mob.realmTypes?.every((type) => type === STATIONARY_TYPE) === true) {
    chips.push({ key: 'stationary', text: t('cards.reference.mob.stationaryNote'), tone: null });
  }
  if (mob.charmLevel !== undefined && mob.charmLevel >= UNCHARMABLE_LEVEL) {
    chips.push({ key: 'charm', text: t('cards.reference.mob.charmNeverNote'), tone: null });
  }
  if (mob.undead === true) {
    chips.push({ key: 'undead', text: t('cards.reference.mob.undeadLabel'), tone: null });
  }
  if (mob.costly !== 'never') {
    chips.push({
      key: 'cost',
      text:
        mob.costly === 'always'
          ? t('cards.reference.mob.costAlways')
          : t('cards.reference.mob.costMaybe'),
      tone: 'warn'
    });
  }
  return chips;
}

export interface MobPays {
  cash: string | null;
  drops: readonly string[];
  asks: readonly MobAsk[];
}

/** What a kill pays beyond its experience: the cash, the drops, what it can be asked. */
export function mobPays(mob: Pick<WorldMob, 'coins' | 'drops' | 'asks'>): MobPays {
  return { cash: cashText(mob.coins), drops: mob.drops ?? [], asks: mob.asks ?? [] };
}

/** How many rows that is. */
export function paysCount(pays: MobPays): number {
  return (pays.cash === null ? 0 : 1) + pays.drops.length + pays.asks.length;
}
