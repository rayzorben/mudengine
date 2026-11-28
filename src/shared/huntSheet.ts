/**
 * The whole sheet for a character wearing a set of gear: MMUD Explorer's
 * CalcCharacterStats (frmMain.frm) with CalcEncum, CalculateAccuracy,
 * CalcDodge, CalcMovementSpeed and CalcRestingRate (modMMudFunc.bas). Where
 * this leaves Explorer on purpose is marked DEVIATION, as in the planner's
 * sim.js it is ported from.
 */
import {
  HUNT_USUAL,
  SLOTS,
  twoHanded,
  type HuntCharacter,
  type HuntGear,
  type HuntSlot,
  type HuntStats,
  type HuntTriple
} from './huntCharacter';
import {
  GMUD_HIT_MIN,
  SEC_PER_ROUND,
  STOCK_HIT_MIN,
  index,
  isStock,
  type HuntAbility,
  type HuntClass,
  type HuntData,
  type HuntItem,
  type HuntRace
} from './huntData';
import { fix, idiv, vbRound } from './huntMath';
import { castChance, castRoll, grownAtLevel, grownIfRising, spellLevel } from './huntSpell';

export interface HuntResists {
  readonly col: number;
  readonly fir: number;
  readonly sto: number;
  readonly lit: number;
  readonly wat: number;
}

/** Punch, kick and jumpkick: the skill, and what `st a` shows past what the gear adds up to. */
export interface HuntMartial {
  readonly skill: HuntTriple;
  readonly dmg: HuntTriple;
  readonly accy: HuntTriple;
  readonly minAdj: HuntTriple;
  readonly maxAdj: HuntTriple;
}

export interface HuntSheet {
  readonly level: number;
  /** Absent where the data has no such class or race. */
  readonly cls?: HuntClass;
  readonly race?: HuntRace;
  readonly stats: HuntStats;
  readonly combat: number;
  readonly ac: number;
  readonly dr: number;
  readonly acRaw: number;
  readonly drRaw: number;
  readonly accyItems: number;
  readonly accyAbils: number;
  readonly accuracy: number;
  readonly accuracyBash: number;
  readonly accuracySmash: number;
  /** Critical hit chance before quick and deadly, which depends on the swing. */
  readonly critNoQnD: number;
  readonly dodge: number;
  readonly mr: number;
  readonly maxDmg: number;
  readonly minDmg: number;
  /** Protection from evil and from good. */
  readonly prev: number;
  readonly prgd: number;
  readonly res: HuntResists;
  /** Spells the gear keeps off its wearer. */
  readonly neg: ReadonlySet<number>;
  readonly poisonImmune: boolean;
  readonly hp: number;
  readonly hpRegen: number;
  readonly encCur: number;
  readonly encMax: number;
  readonly encPct: number;
  readonly quick: number;
  /** Seconds a room. */
  readonly walkSpeed: number;
  readonly hitMagic: number;
  readonly hitMagicNoWeapon: number;
  readonly weapon: HuntItem | null;
  /** Least chance in a hundred that a monster's blow lands. */
  readonly hitMin: number;
  /** Hits healed a round, the mana a round that and the kept-up spells cost, and hits a point of mana buys. */
  readonly heal: number;
  readonly healMana: number;
  readonly healPerMana: number;
  readonly mag: number;
  readonly mlvl: number;
  readonly sc: number;
  readonly maxMana: number;
  readonly mpRegen: number;
  readonly medRate: number;
  readonly mpRest: number;
  readonly meditate: boolean;
  /** Share of hits to rest from and to. */
  readonly restFrom: number;
  readonly restTo: number;
  readonly spellDmg: number;
  readonly stealth: number;
  readonly classStealth: boolean;
  readonly raceStealth: boolean;
  readonly bsAccy: number;
  readonly bsMin: number;
  readonly bsMax: number;
  readonly ma: HuntMartial;
  readonly canBash: boolean;
  readonly canSmash: boolean;
  readonly mystic: boolean;
}

export function calcEncum(str: number, bonusPct: number): number {
  if (str < 0) return 0;
  let e = str < 101 ? str * 48 : 4800 + (str - 100) * 84;
  if (bonusPct > 0) e += e * (bonusPct / 100);
  return vbRound(e);
}

export function calcAccuracy(
  cls: HuntClass | undefined,
  level: number,
  stats: HuntStats,
  accyWorn: number,
  plusAccy: number,
  encumPct: number,
  attackType: number,
  stock: boolean
): number {
  const { str, agi, int, chm } = stats;
  // Stock reads strength and agility the same way for every attack, the way GreaterMUD does for bash and smash.
  const bash = stock || attackType === 6 || attackType === 7;
  if (accyWorn === 0 && (stock || plusAccy === 0)) accyWorn = 1; // "pity accy"
  if (encumPct === 0) encumPct = 1;
  if (accyWorn < 0) accyWorn = 0;
  let acc = 0;
  if (encumPct < 33) acc += 15 - fix(encumPct / 10);
  if (stock) acc = fix(acc / 2) * 2; // ...how it is in the dll
  let base = level > 0 ? fix(Math.sqrt(level)) : 0;
  if (stock) while ((base + 1) * (base + 1) <= level) base++;
  if (cls) {
    const combatLevel = cls.combat + 2;
    base = base * (combatLevel - 1);
    base = (base + combatLevel * 2 + fix(level / 2) - 2) * 2;
  }
  acc += base;
  if (str > 0 && bash) acc += fix((str - 50) / 3);
  if (agi > 0) acc += bash ? fix((agi - 50) / 6) : fix((agi - 50) / 3);
  if (int > 0 && !bash) acc += fix((int - 50) / 6);
  if (chm > 0 && !bash) acc += fix((chm - 50) / 10);
  let total = acc + accyWorn + plusAccy;
  if (!stock && attackType === 7) total = fix((total * 3) / 2);
  return total;
}

function calcDodge(
  level: number,
  agi: number,
  chm: number,
  plus: number,
  encCur: number,
  encMax: number
): number {
  let d = fix(level / 5) + fix((chm - 50) / 5) + fix((agi - 50) / 3) + plus;
  if (encMax > 0) {
    const pct = fix((encCur / encMax) * 100);
    if (pct < 33) d += 10 - fix(pct / 10);
  }
  return fix(d);
}

export function calcMovementSpeed(
  encPct: number,
  quick: number,
  slow: number,
  stock: boolean
): number {
  if (stock) {
    let ms = encPct > 66 ? 2000 : 1000;
    if (slow > 0) ms *= 2;
    if (quick > 0) ms = idiv(ms, 2);
    return ms < 1000 ? 1000 : ms;
  }
  let ms = 1100;
  if (encPct > 0) ms += Math.pow(encPct / 100, 2) * 2000;
  if (slow > 0) ms += slow * 7;
  if (quick > 0) ms -= quick * 10;
  ms = vbRound(ms);
  return ms < 1000 ? 1000 : ms;
}

function calcRestingRate(
  level: number,
  hea: number,
  regenPct: number,
  resting: boolean,
  stock: boolean
): number {
  let r = fix(((level + 20) * hea) / (stock ? 750 : 500));
  if (r < 1) r = 1;
  if (resting) r *= 3;
  return fix(((regenPct + 100) * r) / 100);
}

type StatKey = keyof HuntStats;
type ResistKey = keyof HuntResists;
const STAT_ABIL: Readonly<Record<number, StatKey>> = {
  44: 'int',
  45: 'wil',
  46: 'str',
  47: 'hea',
  48: 'agi',
  49: 'chm'
};
const RESIST_ABIL: Readonly<Record<number, ResistKey>> = {
  3: 'col',
  5: 'fir',
  65: 'sto',
  66: 'lit',
  147: 'wat'
};

/** Where an ability comes from. `bless` is a spell kept up on the character. */
type Source = 'class' | 'race' | 'item' | 'bless';

/** What the abilities of a class, a race, the gear and the kept-up spells add up to. */
interface Tally {
  st: Record<StatKey, number>;
  res: Record<ResistKey, number>;
  neg: Set<number>;
  ac: number;
  dr: number;
  accyItems: number;
  accyAbils: number;
  plusDodge: number;
  plusMR: number;
  crit: number;
  maxDmg: number;
  minDmg: number;
  prev: number;
  prgd: number;
  hpPlus: number;
  hpRegenPct: number;
  quick: number;
  hitMagic: number;
  weaponHitMagic: number;
  encBonus: number;
  shadow: boolean;
  poisonImmune: boolean;
  mana: number;
  sc: number;
  mpRegenPct: number;
  spellDmg: number;
  maSkill: [number, number, number];
  maAccy: [number, number, number];
  maDmg: [number, number, number];
  stealthPlus: number;
  bsAccy: number;
  bsMin: number;
  bsMax: number;
  classStealth: boolean;
  raceStealth: boolean;
  bash: boolean;
  smash: boolean;
  blur: number;
}

function blankTally(base: HuntStats): Tally {
  return {
    st: {
      str: base.str,
      agi: base.agi,
      int: base.int,
      wil: base.wil,
      hea: base.hea,
      chm: base.chm
    },
    res: { col: 0, fir: 0, sto: 0, lit: 0, wat: 0 },
    neg: new Set(),
    ac: 0,
    dr: 0,
    accyItems: 0,
    accyAbils: 0,
    plusDodge: 0,
    plusMR: 0,
    crit: 0,
    maxDmg: 0,
    minDmg: 0,
    prev: 0,
    prgd: 0,
    hpPlus: 0,
    hpRegenPct: 0,
    quick: 0,
    hitMagic: 0,
    weaponHitMagic: 0,
    encBonus: 0,
    shadow: false,
    poisonImmune: false,
    mana: 0,
    sc: 0,
    mpRegenPct: 0,
    spellDmg: 0,
    maSkill: [0, 0, 0],
    maAccy: [0, 0, 0],
    maDmg: [0, 0, 0],
    stealthPlus: 0,
    bsAccy: 0,
    bsMin: 0,
    bsMax: 0,
    classStealth: false,
    raceStealth: false,
    bash: false,
    smash: false,
    blur: 0
  };
}

/** One ability from a class, a race, a worn item or a spell kept up on the character. */
function apply(s: Tally, stock: boolean, ab: number, v: number, kind: Source): void {
  // Stock takes shadow's 10 AC from a spell only, and a stat from a spell, a class or a race, never from an item.
  if (ab === 9) {
    if (!stock || kind === 'bless') s.shadow = true;
    return;
  }
  const stat = STAT_ABIL[ab];
  if (stat) {
    if (!stock || kind !== 'item') s.st[stat] += v;
    return;
  }
  const resist = RESIST_ABIL[ab];
  if (resist) {
    s.res[resist] += v;
    return;
  }
  switch (ab) {
    case 21:
      s.poisonImmune = true;
      break;
    case 103:
      s.classStealth = true;
      break;
    case 31:
      s.bash = true;
      break;
    case 32:
      s.smash = true;
      break;
    case 102:
      s.raceStealth = true;
      break;
    case 2:
      s.ac += v;
      break;
    case 7:
      s.dr += v / 10;
      break;
    case 10:
      s.blur += v;
      break;
    case 4:
      s.maxDmg += v;
      break;
    case 22:
    case 105:
    case 106:
      // Stock counts only the highest accuracy ability; GreaterMUD adds them up.
      if (stock) {
        if (v > s.accyAbils) s.accyAbils = v;
      } else if (kind === 'bless' || v > 0) s.accyAbils += v;
      break;
    case 24:
      s.prev += v;
      break;
    case 25:
      s.prgd += v;
      break;
    case 34:
      s.plusDodge += v;
      break;
    case 36:
      s.plusMR += v;
      break;
    case 58:
      s.crit += v;
      break;
    case 67:
      s.quick += v;
      break;
    case 88:
      s.hpPlus += v;
      break;
    case 96:
      s.encBonus += v;
      break;
    case 123:
      s.hpRegenPct += v;
      break;
    case 142:
      // Stock is cumulative.
      if (stock) s.hitMagic += v;
      else if (v > s.hitMagic) s.hitMagic = v;
      break;
    case 69:
      s.mana += v;
      break;
    case 70:
      s.sc += v;
      break;
    case 145:
      s.mpRegenPct += v;
      break;
    case 165:
      s.spellDmg += v;
      break;
    case 29:
      s.maSkill[0] += v;
      break;
    case 30:
      s.maSkill[1] += v;
      break;
    case 35:
      s.maSkill[2] += v;
      break;
    case 89:
      s.maAccy[0] += v;
      break;
    case 90:
      s.maAccy[1] += v;
      break;
    case 91:
      s.maAccy[2] += v;
      break;
    case 92:
      s.maDmg[0] += v;
      break;
    case 93:
      s.maDmg[1] += v;
      break;
    case 94:
      s.maDmg[2] += v;
      break;
    case 27:
      s.stealthPlus += v;
      break;
    case 116:
      s.bsAccy += v;
      break;
    case 117:
      s.bsMin += v;
      break;
    case 118:
      s.bsMax += v;
      break;
    default:
      break;
  }
}

/** A spell's abilities as a bless: one with no value of its own takes the middle of the spell's roll. */
function bless(s: Tally, stock: boolean, ab: readonly HuntAbility[], mn: number, mx: number): void {
  for (const [sa, sv] of ab) apply(s, stock, sa, sv === 0 ? vbRound((mn + mx) / 2) : sv, 'bless');
}

type Worn = readonly [slot: HuntSlot, item: HuntItem];

function wornOf(D: HuntData, gear: HuntGear): Worn[] {
  const ix = index(D);
  const held = gear.weapon === undefined ? undefined : ix.item.get(gear.weapon);
  const worn: Worn[] = [];
  for (const slot of SLOTS) {
    const n = gear[slot.id];
    const item = n ? ix.item.get(n) : undefined;
    if (!item) continue;
    if (slot.id === 'offhand' && twoHanded(held)) continue; // a two-hander leaves no off-hand
    worn.push([slot, item]);
  }
  return worn;
}

/** Adds what is worn to the tally, and its weight to `enc`. */
function applyWorn(
  D: HuntData,
  s: Tally,
  stock: boolean,
  level: number,
  worn: readonly Worn[],
  enc: number
): number {
  for (const [slot, item] of worn) {
    enc += item.enc;
    s.ac += item.ac / 10;
    s.dr += item.dr / 10;
    s.accyItems += item.acc;
    for (const n of item.neg) s.neg.add(n);
    for (const [ab, v] of item.ab) {
      if (v === 0 && ab !== 9 && ab !== 21 && ab !== 31 && ab !== 32) continue;
      if (slot.id === 'weapon' && (ab === 28 || ab === 142)) {
        s.weaponHitMagic = v;
        continue;
      }
      if (ab === 43) {
        // DEVIATION: Explorer leaves a spell a worn item casts on its wearer to be added by hand as a bless.
        // The game keeps it up for as long as the item is worn, so it is counted here.
        if (item.t !== 0) continue;
        const sp = D.spells[v];
        if (!sp) continue;
        const lvl = spellLevel(sp, level, false);
        bless(
          s,
          stock,
          sp.ab,
          grownAtLevel(sp.mnb, sp.mni, sp.mnl, lvl),
          grownAtLevel(sp.mxb, sp.mxi, sp.mxl, lvl)
        );
        continue;
      }
      apply(s, stock, ab, v, 'item');
    }
  }
  return enc;
}

/** Spells kept up on the character, by itself or by a party member: Explorer's "bless" slots. Returns their mana a round. */
function applyBuffs(D: HuntData, s: Tally, stock: boolean, char: HuntCharacter): number {
  let mana = 0;
  for (const n of char.buffs) {
    const sp = D.spells[n];
    if (!sp) continue;
    const lvl = spellLevel(sp, char.level, false);
    bless(
      s,
      stock,
      sp.ab,
      grownIfRising(sp.mnb, sp.mni, sp.mnl, lvl),
      grownIfRising(sp.mxb, sp.mxi, sp.mxl, lvl)
    );
    const dur = grownIfRising(sp.dur, sp.di, sp.dl, lvl);
    // One tick of a spell's duration is 3 seconds; its mana is spread over the rounds it lasts.
    if (char.buffsCast && dur > 0) mana += (sp.mana * SEC_PER_ROUND) / (dur * 3);
  }
  return mana;
}

/** Adds to `enc` the pieces owned but not worn in this set, which ride in the pack. */
function withPack(D: HuntData, char: HuntCharacter, worn: readonly Worn[], enc: number): number {
  if (!char.owned) return enc;
  const ix = index(D);
  const on = new Map<number, number>();
  for (const [, item] of worn) on.set(item.n, (on.get(item.n) ?? 0) + 1);
  for (const [n, count] of char.owned) {
    const it = ix.item.get(n);
    const left = count - (on.get(n) ?? 0);
    if (it && left > 0) enc += it.enc * left;
  }
  return enc;
}

function blurAC(blur: number, stock: boolean, encPct: number, worn: readonly Worn[]): number {
  if (!blur) return 0;
  if (stock) {
    // Explorer's stock blur is cut by the heaviest thing worn, which it reads from ItemType, not ArmourType.
    let heaviest = 0;
    for (const [slot, item] of worn)
      if (slot.id !== 'weapon' && item.t > heaviest) heaviest = item.t;
    const t = heaviest - 3 >= 6 ? fix(blur / 4) : heaviest - 3 >= 4 ? fix(blur / 3) : fix(blur / 2);
    return t > 0 ? t : 0;
  }
  let t = blur;
  if (encPct > 0) t = fix((t * (100 - encPct)) / 10);
  t = vbRound(t / 10, 1);
  return t > 0 ? t : 0;
}

function critBeforeQnD(s: Tally, level: number, combat: number, stock: boolean): number {
  const st = s.st;
  let base = 0;
  for (const t of [
    fix(level / 10),
    fix((st.agi - 50) / 20),
    fix((st.int - 50) / 10),
    fix((st.chm - 50) / 30)
  ])
    if (t > 0) base += t;
  if (stock && base > 75) base = 75;
  if (base < 1) base = 1;
  if (!stock && combat > 0 && combat < 5) base += 5 - combat;
  return base;
}

interface Magic {
  readonly sc: number;
  readonly maxMana: number;
  readonly mpRegen: number;
  readonly medRate: number;
  readonly spellDmg: number;
}

/** CalcMaxMana, CalcSpellCasting, CalcManaRegen. */
function magicOf(
  s: Tally,
  adj: HuntCharacter['adj'],
  L: number,
  mag: number,
  mlvl: number,
  stock: boolean
): Magic {
  const st = s.st;
  let sc = 0;
  let mpBase = 0;
  if (mag === 1) {
    sc = fix((st.int * 3 + st.wil) / 6);
    mpBase = st.int;
  } else if (mag === 2) {
    sc = fix((st.wil * 3 + st.int) / 6);
    mpBase = st.wil;
  } else if (mag === 3) {
    sc = fix((st.wil + st.int) / 3);
    mpBase = fix((st.int + st.wil) / 2);
  } else if (mag === 4) {
    sc = fix((st.chm * 3 + st.wil) / 6);
    mpBase = st.chm;
  } else if (mag === 5) sc = 500;
  if (mag) sc += L * 2 + mlvl * 5 + s.sc + adj.sc;
  let medRate = 0;
  let mpRegen = 0;
  if (mag === 5) {
    mpRegen = fix((s.mpRegenPct + 100) / 100);
    medRate = mpRegen;
  } else if (mag) {
    medRate = fix(((L + 20) * mpBase * (mlvl + 2)) / 1650);
    mpRegen = stock
      ? fix(((s.mpRegenPct + 100) * medRate) / 100)
      : medRate + fix((s.mpRegenPct * medRate) / 100);
  }
  mpRegen = Math.max(0, mpRegen + adj.mpRegen);
  const maxMana = mag ? Math.max(0, mlvl * L * 2 + 6 + s.mana + adj.maxMana) : 0;
  const spellDmg = s.spellDmg + (!stock && sc >= 150 ? idiv(sc - 100, 50) : 0) + adj.spellDmg;
  return { sc, maxMana, mpRegen, medRate, spellDmg };
}

/** CalculateStealth. */
function stealthOf(
  s: Tally,
  adjStealth: number,
  L: number,
  encPct: number,
  stock: boolean
): number {
  if (!s.classStealth && !s.raceStealth) return 0;
  const st = s.st;
  let stealth = (L <= 15 ? L * 2 : fix(((L - 15) * 2) / 2) + 30) + 20;
  stealth += stock
    ? fix(st.agi / 4) + fix(st.int / 8) + fix(st.chm / 6)
    : vbRound(st.agi / 4 + st.int / 8 + st.chm / 6);
  if (s.classStealth && s.raceStealth) stealth += 10;
  else if (s.raceStealth) stealth -= 15;
  if (!stock && encPct > 0) stealth -= Math.min(15, Math.max(0, fix((encPct * 15) / 100)));
  return stealth + (s.stealthPlus + adjStealth);
}

interface Healing {
  readonly heal: number;
  readonly healMana: number;
  readonly healPerMana: number;
}

/** Healing kept up in a fight: a chosen spell cast every so many rounds or as needed, plus any flat figure. */
function healingOf(D: HuntData, char: HuntCharacter, magic: Magic, stock: boolean): Healing {
  let heal = char.heal;
  let healMana = 0;
  let healPerMana = 0;
  const hs = char.healSpell ? D.spells[char.healSpell] : undefined;
  if (hs && magic.maxMana > 0) {
    const every = Math.max(1, char.healEvery || HUNT_USUAL.healEvery);
    const roll = castRoll(hs, char.level);
    const fixed = hs.ab.find(([x]) => x === 18);
    const amount =
      fixed && fixed[1]
        ? fixed[1]
        : fix(
            vbRound((roll.mn + roll.mx) / 2) *
              (magic.spellDmg > 0 ? 1 + vbRound(magic.spellDmg / 100, 2) : 1)
          );
    const chance = castChance(hs, magic.sc, stock);
    if (char.healMode === 'every') {
      heal += (amount * chance) / 100 / every;
      healMana = hs.mana / every;
    } else healPerMana = hs.mana > 0 ? (amount * chance) / 100 / hs.mana : 0;
  }
  return { heal, healMana, healPerMana };
}

/** The whole sheet for a character wearing `gear`. */
export function buildSheet(D: HuntData, char: HuntCharacter, gear: HuntGear): HuntSheet {
  const ix = index(D);
  const stock = isStock(D);
  const cls = char.cls === null ? undefined : ix.cls.get(char.cls);
  const race = char.race === null ? undefined : ix.race.get(char.race);
  const adj = char.adj;
  const s = blankTally(char.base);
  const st = s.st;
  if (cls) for (const [ab, v] of cls.ab) apply(s, stock, ab, v, 'class');
  if (race) for (const [ab, v] of race.ab) apply(s, stock, ab, v, 'race');

  const worn = wornOf(D, gear);
  const wornWeight = applyWorn(D, s, stock, char.level, worn, char.carried);
  const buffMana = applyBuffs(D, s, stock, char);
  const encCur = withPack(D, char, worn, wornWeight);

  let encMax = calcEncum(st.str, s.encBonus) + adj.encMax;
  if (encMax < 48) encMax = 48;
  let encPct = fix((encCur / encMax) * 100);
  if (encPct > 100) encPct = 100;
  if (encPct < 0) encPct = 0;
  s.ac += blurAC(s.blur, stock, encPct, worn);
  if (s.shadow) s.ac += 10;
  s.ac += adj.ac;
  s.dr += adj.dr;
  if (stock) {
    // Strength on the swing, weak arms included. Under GreaterMUD the server's `st a` row carries it in the
    // adjustments; a stock server prints no such row, so it is worked out here.
    s.maxDmg += fix((st.str - 50) / 10);
    const more = fix((st.str - 100) / 10) * 2;
    if (more > 0) s.minDmg += more;
  }
  s.maxDmg += adj.maxDmg;
  s.minDmg += adj.minDmg;
  s.prev += adj.prev;
  s.accyAbils += adj.accy;
  s.plusDodge += adj.dodge;
  s.plusMR += adj.mr;
  s.hpRegenPct += adj.hpRegenPct;

  const combat = cls ? cls.combat : 1;
  const critNoQnD = Math.max(0, critBeforeQnD(s, char.level, combat, stock) + s.crit + adj.crit);
  const weapon = (gear.weapon === undefined ? undefined : ix.item.get(gear.weapon)) ?? null;
  const hitMagic = stock ? s.hitMagic + s.weaponHitMagic : Math.max(s.hitMagic, s.weaponHitMagic);
  const mag = cls ? cls.mag : 0;
  const mlvl = cls ? cls.mlvl : 0;
  const magic = magicOf(s, adj, char.level, mag, mlvl, stock);
  const stealth = stealthOf(s, adj.stealth, char.level, encPct, stock);
  const healing = healingOf(D, char, magic, stock);
  const dodge = calcDodge(char.level, st.agi, st.chm, s.plusDodge, encCur, encMax);
  const walkMs = calcMovementSpeed(encPct, s.quick, 0, stock);
  const accuracyFor = (attackType: number): number =>
    calcAccuracy(cls, char.level, st, s.accyItems, s.accyAbils, encPct, attackType, stock);
  const [accy0, accy1, accy2] = s.maAccy;
  const ma = char.maAdj;
  return {
    level: char.level,
    cls,
    race,
    stats: st,
    combat,
    ac: vbRound(s.ac),
    dr: vbRound(s.dr),
    acRaw: s.ac,
    drRaw: s.dr,
    accyItems: s.accyItems,
    accyAbils: s.accyAbils,
    accuracy: accuracyFor(5),
    accuracyBash: accuracyFor(6),
    accuracySmash: accuracyFor(7),
    critNoQnD,
    dodge,
    mr: fix((st.int + st.wil * 3) / 4) + s.plusMR,
    maxDmg: s.maxDmg,
    minDmg: s.minDmg,
    prev: s.prev,
    prgd: s.prgd,
    res: s.res,
    neg: s.neg,
    poisonImmune: s.poisonImmune,
    hp: Math.max(1, char.hp + s.hpPlus + adj.hp),
    hpRegen: Math.max(1, calcRestingRate(char.level, st.hea, s.hpRegenPct, true, stock)),
    encCur,
    encMax,
    encPct,
    quick: s.quick,
    walkSpeed: stock ? vbRound(walkMs / 1000) : vbRound(walkMs / 1000, 2),
    hitMagic,
    weapon,
    hitMin: stock ? STOCK_HIT_MIN : GMUD_HIT_MIN - (cls && cls.at <= 6 ? 1 : 0),
    heal: healing.heal,
    healMana: healing.healMana + buffMana,
    healPerMana: healing.healPerMana,
    mag,
    mlvl,
    sc: magic.sc,
    maxMana: magic.maxMana,
    mpRegen: magic.mpRegen,
    medRate: magic.medRate,
    mpRest: char.mpRest !== null ? char.mpRest : vbRound(magic.mpRegen * 1.2),
    meditate: char.meditate,
    restFrom: Math.min(0.95, Math.max(0.05, (char.restFrom || HUNT_USUAL.restFrom) / 100)),
    restTo: Math.min(1, Math.max(0.1, (char.restTo || HUNT_USUAL.restTo) / 100)),
    spellDmg: magic.spellDmg,
    stealth,
    classStealth: s.classStealth,
    raceStealth: s.raceStealth,
    bsAccy: s.bsAccy,
    bsMin: s.bsMin,
    bsMax: s.bsMax,
    hitMagicNoWeapon: s.hitMagic,
    ma: {
      skill: s.maSkill,
      dmg: s.maDmg,
      accy: [accy0 + ma.accy[0], accy1 + ma.accy[1], accy2 + ma.accy[2]],
      minAdj: ma.min,
      maxAdj: ma.max
    },
    // The server lets a character bash or smash only with that ability (31, 32), and punch, kick or jumpkick only
    // as a Mystic (GreaterMUD AttackCommand.cs). No class, race or item in the Paradigm data carries smash.
    canBash: s.bash,
    canSmash: s.smash || char.smash,
    mystic: char.cls === 15
  };
}
