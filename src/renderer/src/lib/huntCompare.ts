/**
 * A character's gear sets side by side, figure by figure: what the gear
 * dialog's compare table draws. Each row holds one figure for every set and
 * which sets have the best of it, so the table marks the best without
 * knowing what the figure is.
 */
import { methodWord } from './huntWords';
import { t } from './i18n';
import { damageOutput } from '@shared/huntAttack';
import type { HuntCharacter } from '@shared/huntCharacter';
import { BLANK_TARGET, type HuntData } from '@shared/huntData';
import { optsFor } from '@shared/huntLair';
import type { HuntSheet } from '@shared/huntSheet';
import { calculateAttack } from '@shared/huntSwing';

export const COMPARE_ROWS = [
  'armour',
  'armourEvil',
  'accuracy',
  'crits',
  'swing',
  'swings',
  'best',
  'spellcasting',
  'mana',
  'manaBack',
  'spellDamage',
  'stealth',
  'dodge',
  'magicRes',
  'hits',
  'hitsBack',
  'healing',
  'weight',
  'walk',
  'hitMagic',
  'negated'
] as const;
export type CompareId = (typeof COMPARE_ROWS)[number];

export interface CompareRow {
  readonly id: CompareId;
  /** One for each gear set: the figure as read, and whether it is the best of a row that differs. */
  readonly cells: readonly { readonly text: string; readonly best: boolean }[];
}

/** `calculateAttack`'s type for a weapon's plain attack. */
const ATTACK = 5;

interface Figure {
  /** Left out of the table where no set has it. */
  readonly has?: (sheet: HuntSheet) => boolean;
  readonly text: (sheet: HuntSheet) => string;
  /** Larger is better. */
  readonly rank: (sheet: HuntSheet) => number;
}

function figures(D: HuntData, char: HuntCharacter): Record<CompareId, Figure> {
  const swings = (s: HuntSheet): ReturnType<typeof calculateAttack> =>
    calculateAttack(D, s, ATTACK, 0, 0, 0);
  const best = (s: HuntSheet): { avg: number; text: string } => {
    let top: { avg: number; text: string } = { avg: 0, text: '0' };
    for (const method of optsFor(D, char, s).methods) {
      const out = damageOutput(D, s, BLANK_TARGET, method);
      if (out.avg > top.avg) top = { avg: out.avg, text: `${out.avg} ${methodWord(D, method)}` };
    }
    return top;
  };
  const casts = (s: HuntSheet): boolean => s.maxMana > 0;
  const armed = (s: HuntSheet): boolean => s.weapon !== null;
  return {
    armour: { text: (s) => `${s.ac}/${s.dr}`, rank: (s) => s.ac },
    armourEvil: { text: (s) => String(s.ac + s.prev), rank: (s) => s.ac + s.prev },
    accuracy: { text: (s) => String(s.accuracy), rank: (s) => s.accuracy },
    crits: { text: (s) => `${s.critNoQnD}%`, rank: (s) => s.critNoQnD },
    swing: {
      has: armed,
      text: (s) =>
        s.weapon === null
          ? t('cards.hunting.compare.none')
          : `${Math.max(0, s.weapon.mn + s.minDmg)}-${s.weapon.mx + s.maxDmg}`,
      rank: (s) => (s.weapon === null ? 0 : s.weapon.mx + s.maxDmg)
    },
    swings: {
      has: armed,
      text: (s) => {
        const a = swings(s);
        return a === null
          ? t('cards.hunting.compare.none')
          : t('cards.hunting.compare.swingsValue', { swings: a.swings.toFixed(2), crit: a.crit });
      },
      // A set with no weapon swings nothing, which ranks under any that does.
      rank: (s) => swings(s)?.swings ?? Number.NEGATIVE_INFINITY
    },
    best: { text: (s) => best(s).text, rank: (s) => best(s).avg },
    spellcasting: { has: casts, text: (s) => String(s.sc), rank: (s) => s.sc },
    mana: { has: casts, text: (s) => String(s.maxMana), rank: (s) => s.maxMana },
    manaBack: {
      has: casts,
      text: (s) =>
        s.meditate
          ? t('cards.hunting.compare.meditates', { tick: s.mpRegen })
          : `${s.mpRegen} / ${s.mpRest}`,
      rank: (s) => s.mpRegen
    },
    spellDamage: {
      has: (s) => s.spellDmg !== 0,
      text: (s) => `+${s.spellDmg}%`,
      rank: (s) => s.spellDmg
    },
    stealth: {
      has: (s) => s.stealth !== 0,
      text: (s) => String(s.stealth),
      rank: (s) => s.stealth
    },
    dodge: { text: (s) => String(s.dodge), rank: (s) => s.dodge },
    magicRes: { text: (s) => String(s.mr), rank: (s) => s.mr },
    hits: { text: (s) => String(s.hp), rank: (s) => s.hp },
    hitsBack: { text: (s) => String(s.hpRegen), rank: (s) => s.hpRegen },
    healing: {
      has: (s) => s.heal > 0,
      text: (s) =>
        s.healMana > 0
          ? t('cards.hunting.compare.healingMana', {
              heal: s.heal.toFixed(1),
              mana: s.healMana.toFixed(1)
            })
          : s.heal.toFixed(1),
      rank: (s) => s.heal
    },
    weight: {
      text: (s) => `${s.encCur}/${s.encMax} (${s.encPct}%)`,
      rank: (s) => -s.encPct
    },
    walk: { text: (s) => s.walkSpeed.toFixed(2), rank: (s) => -s.walkSpeed },
    hitMagic: { text: (s) => String(s.hitMagic), rank: (s) => s.hitMagic },
    negated: { text: (s) => String(s.neg.size), rank: (s) => s.neg.size }
  };
}

/** The rows of the compare table for these sheets, one sheet a gear set. */
export function compareSets(
  D: HuntData,
  char: HuntCharacter,
  sheets: readonly HuntSheet[]
): CompareRow[] {
  const all = figures(D, char);
  return COMPARE_ROWS.flatMap((id): CompareRow[] => {
    const figure = all[id];
    if (figure.has !== undefined && !sheets.some(figure.has)) return [];
    const ranks = sheets.map(figure.rank);
    const top = Math.max(...ranks);
    const differs = ranks.some((rank) => rank !== ranks[0]);
    return [
      {
        id,
        cells: sheets.map((sheet, at) => ({
          text: figure.text(sheet),
          best: differs && ranks[at] === top
        }))
      }
    ];
  });
}
