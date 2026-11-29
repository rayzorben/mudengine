/**
 * How the Hunting card says a figure and a result: exp an hour, a share of
 * the hour, a refill, how often a lair kills, why a spot pays nothing and
 * what to attack with. One place, so the card's rows, the selected spot and
 * the sheet say each the same way. Unknown is `?`, never 0.
 */
import { t } from './i18n';
import { compact } from './rates';
import { UNKNOWN } from '@shared/template';
import {
  isSpellMethod,
  spellOf,
  type HuntMethod,
  type HuntSlotId,
  type HuntSwing
} from '@shared/huntCharacter';
import {
  REFILL_CREDIT_MINUTES,
  type HuntData,
  type HuntItem,
  type HuntLair
} from '@shared/huntData';
import type { HuntLairReason } from '@shared/huntLair';
import type { HuntPricedLair } from '@shared/huntLoop';
import type { HuntRisk } from '@shared/huntRisk';

/** What stands where there is nothing to state: a lair that pays nothing, a monster nothing is swung at. Never an unknown. */
export const NONE = '\u2014';

/** Exp and other large figures in the client's one form (`compact`); not a figure is unknown. */
export const fmt = (value: number): string => (Number.isFinite(value) ? compact(value) : UNKNOWN);

/** A share as a whole percent. */
export const pct = (share: number): string =>
  t('cards.stats.percent', { value: Math.round(share * 100) });

/** Seconds as minutes to a tenth, for a lap. */
export const minutesOf = (seconds: number): string => (seconds / 60).toFixed(1);

/**
 * From here up a wait is said in hours. A monster's own clock is whole hours
 * (`RegenTime`) less the half minute of `REFILL_CREDIT_MINUTES`; the lair
 * delays of both shipped worlds stop at 20 minutes and start again at 120.
 */
const HOURS_FROM_MINUTES = 45;

/** When a room with this delay, in minutes, holds monsters again. */
export function backIn(delay: number): string {
  const minutes = Math.max(0, delay - REFILL_CREDIT_MINUTES);
  if (minutes < 1) return t('cards.hunting.time.seconds', { count: Math.round(minutes * 60) });
  // A monster's own clock is hours, which read badly as minutes.
  if (minutes >= HOURS_FROM_MINUTES) {
    return t('cards.hunting.time.hours', { count: Number((minutes / 60).toFixed(1)) });
  }
  return t('cards.hunting.time.minutes', {
    count: Number.isInteger(minutes) ? minutes : minutes.toFixed(1)
  });
}

/** A lair's delays as [delay, rooms], the lair's one delay where it lists none. */
export const delaysOf = (lair: HuntLair): readonly (readonly [number, number])[] =>
  lair.delays.length > 0 ? lair.delays : [[lair.delay, lair.n]];

/** How soon a lair's rooms are back, each delay with its rooms where they differ. */
export function refillLong(lair: HuntLair): string {
  const delays = delaysOf(lair);
  const [first] = delays;
  if (first === undefined) return UNKNOWN;
  if (delays.length === 1) return t('cards.hunting.refill.each', { time: backIn(first[0]) });
  return t('cards.hunting.refill.mixed', {
    parts: delays
      .map(([delay, rooms]) => t('cards.hunting.refill.part', { time: backIn(delay), rooms }))
      .join(', ')
  });
}

/** How often something happens, from its count an hour. */
export function every(perHour: number): string {
  if (!(perHour > 0)) return t('cards.hunting.every.never');
  const hours = 1 / perHour;
  if (hours < 1) {
    return t('cards.hunting.every.minutes', { count: Math.max(1, Math.round(hours * 60)) });
  }
  if (hours > 500) return t('cards.hunting.every.over');
  return t('cards.hunting.every.hours', {
    count: hours < 10 ? hours.toFixed(1) : Math.round(hours)
  });
}

function swingWord(swing: HuntSwing): string {
  switch (swing) {
    case 'attack':
      return t('cards.hunting.method.attack');
    case 'bash':
      return t('cards.hunting.method.bash');
    case 'smash':
      return t('cards.hunting.method.smash');
    case 'punch':
      return t('cards.hunting.method.punch');
    case 'kick':
      return t('cards.hunting.method.kick');
    case 'jumpkick':
      return t('cards.hunting.method.jumpkick');
    default: {
      const unhandled: never = swing;
      return String(unhandled);
    }
  }
}

/** A way of attacking: the swing's word, or the spell's own name and what is typed to cast it. */
export function methodWord(D: HuntData, method: HuntMethod): string {
  if (!isSpellMethod(method)) return swingWord(method);
  const spell = D.spells[spellOf(method)];
  if (spell === undefined) return method;
  return spell.sh ? `${spell.name} (${spell.sh})` : spell.name;
}

/** What to attack with at a priced lair, as a sentence's start: "Attack with bash", "Cast lightning bolt (lbol)". */
export function attackLine(D: HuntData, a: HuntPricedLair, backstab: boolean): string {
  if (a.method === 'party') {
    return 'methods' in a
      ? a.methods.join('; ')
      : t('cards.hunting.attack.party', { count: a.party.length });
  }
  const word = methodWord(D, a.method);
  const spell = isSpellMethod(a.method);
  const base = spell
    ? t('cards.hunting.attack.cast', { spell: word })
    : backstab && a.rows.some((row) => row.surprise > 0)
      ? t('cards.hunting.attack.backstabThen', { method: word })
      : t('cards.hunting.attack.with', { method: word });
  if ('drag' in a && a.drag !== undefined) {
    return t('cards.hunting.attack.dragging', { attack: base, rooms: a.drag.rooms });
  }
  return a.area ? t('cards.hunting.attack.wholeRoom', { attack: base }) : base;
}

/** Why a lair or a loop pays nothing, as the end of "As worn: …". */
export function reasonText(reason: HuntLairReason | 'no exp', risk: HuntRisk | undefined): string {
  switch (reason) {
    case 'deadly': {
      if (risk === undefined) return t('cards.hunting.reason.deadly');
      const often = every(risk.deathsPerHour);
      const [walker] = risk.walkIn;
      return risk.wander > risk.own && walker !== undefined
        ? t('cards.hunting.reason.diesWalkIn', { often, name: walker.name })
        : t('cards.hunting.reason.dies', { often });
    }
    case 'immune':
      return t('cards.hunting.reason.immune');
    case 'no damage':
      return t('cards.hunting.reason.noDamage');
    case 'too dangerous':
      return t('cards.hunting.reason.tooDangerous');
    case 'out of mana':
      return t('cards.hunting.reason.outOfMana');
    case '':
    case 'no exp':
      return t('cards.hunting.reason.noExp');
    default: {
      const unhandled: never = reason;
      return String(unhandled);
    }
  }
}

/** A slot's name, as the server prints it beside a worn item. */
export function slotWord(slot: HuntSlotId): string {
  switch (slot) {
    case 'head':
      return t('cards.hunting.slot.head');
    case 'ears':
      return t('cards.hunting.slot.ears');
    case 'eyes':
      return t('cards.hunting.slot.eyes');
    case 'face':
      return t('cards.hunting.slot.face');
    case 'neck':
      return t('cards.hunting.slot.neck');
    case 'back':
      return t('cards.hunting.slot.back');
    case 'torso':
      return t('cards.hunting.slot.torso');
    case 'arms':
      return t('cards.hunting.slot.arms');
    case 'wrist1':
    case 'wrist2':
      return t('cards.hunting.slot.wrist');
    case 'hands':
      return t('cards.hunting.slot.hands');
    case 'finger1':
    case 'finger2':
      return t('cards.hunting.slot.finger');
    case 'waist':
      return t('cards.hunting.slot.waist');
    case 'legs':
      return t('cards.hunting.slot.legs');
    case 'feet':
      return t('cards.hunting.slot.feet');
    case 'worn':
      return t('cards.hunting.slot.worn');
    case 'offhand':
      return t('cards.hunting.slot.offhand');
    case 'weapon':
      return t('cards.hunting.slot.weapon');
    default: {
      const unhandled: never = slot;
      return String(unhandled);
    }
  }
}

/** What an item gives, in the figures a player compares: a weapon's swing, armour, accuracy, weight. */
export function itemSummary(item: HuntItem): string {
  const parts: string[] = [];
  if (item.t === 1) {
    parts.push(t('cards.hunting.item.swing', { min: item.mn, max: item.mx, speed: item.sp }));
    parts.push(
      item.wt === 1 || item.wt === 3
        ? t('cards.hunting.item.twoHanded')
        : t('cards.hunting.item.oneHanded')
    );
  }
  if (item.ac !== 0 || item.dr !== 0) {
    parts.push(t('cards.hunting.item.armour', { ac: item.ac / 10, dr: item.dr / 10 }));
  }
  if (item.acc !== 0) {
    parts.push(
      t('cards.hunting.item.accuracy', { value: item.acc > 0 ? `+${item.acc}` : item.acc })
    );
  }
  if (item.enc !== 0) parts.push(t('cards.hunting.item.weight', { weight: item.enc }));
  if (item.lim !== 0) parts.push(t('cards.hunting.item.limit', { count: item.lim }));
  return parts.join(', ');
}

/** Who a character is in one line: its level, race and class, by the realm's names. */
export function whoLine(
  D: HuntData,
  char: { readonly level: number; readonly cls: number | null; readonly race: number | null }
): string {
  const cls = D.classes.find((one) => one.n === char.cls)?.name ?? UNKNOWN;
  const race = D.races.find((one) => one.n === char.race)?.name ?? UNKNOWN;
  return t('cards.hunting.who', { level: char.level, race, cls });
}
