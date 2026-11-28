/**
 * A realm small enough to read in a test: two lairs and a loop over one of
 * them, a class and a race, and three items. Priced results are written out
 * rather than simulated, so a test says what a lair pays and reads it back.
 */
import { readHuntCharacter, type HuntCharacter } from '@shared/huntCharacter';
import type { HuntData, HuntItem, HuntLair, HuntLoop, HuntMonster } from '@shared/huntData';
import type { HuntLairPaced, HuntLairRow, HuntLairUnpaced } from '@shared/huntLair';
import type { HuntLoopLap, HuntLoopResult } from '@shared/huntLoop';
import type { HuntSelf } from '@shared/huntRealm';
import type { HuntSavedCharacter } from '@shared/huntSaved';

export function monster(n: number, name: string): HuntMonster {
  return {
    n,
    name,
    ac: 10,
    dr: 0,
    mr: 0,
    exp: 100,
    xm: 1,
    hp: 50,
    en: 1000,
    hpr: 0,
    bs: 0,
    fol: 0,
    al: 0,
    und: 0,
    lim: 0,
    ab: [],
    att: [],
    mid: [],
    bd: 0,
    ba: 0
  };
}

export function lair(
  g: string,
  name: string,
  mobs: readonly number[],
  rooms: readonly string[]
): HuntLair {
  return {
    g,
    name,
    mobs,
    n: rooms.length,
    delay: 2,
    walk: 3,
    lw: 0,
    maxes: [[2, rooms.length]],
    delays: [[2, rooms.length]],
    rs: rooms,
    names: [name],
    near: []
  };
}

export function item(n: number, name: string, over: Partial<HuntItem> = {}): HuntItem {
  return {
    n,
    name,
    t: 0,
    w: 2,
    ac: 10,
    dr: 0,
    mn: 0,
    mx: 0,
    sp: 0,
    acc: 0,
    sr: 0,
    enc: 5,
    wt: 0,
    at: 0,
    lim: 0,
    ab: [],
    cr: [],
    rr: [],
    neg: [],
    ...over
  };
}

export const KOBOLDS = lair('1-10-12', 'Kobold Warren', [1], ['1/10', '1/11', '1/12']);
export const OOZE = lair('2-5-5', 'Ooze Pit', [2], ['2/5']);
export const WARREN_LOOP: HuntLoop = {
  name: 'Warren',
  file: 'WARREN.MP',
  steps: 20,
  groups: { [KOBOLDS.g]: 3 }
};

export function data(over: Partial<HuntData> = {}): HuntData {
  return {
    classes: [{ n: 1, name: 'Warrior', combat: 3, wt: 9, at: 9, mag: 0, mlvl: 0, ab: [] }],
    races: [{ n: 1, name: 'Human', ab: [] }],
    items: [
      item(10, 'iron helm'),
      item(11, 'steel helm', { ac: 20 }),
      item(20, 'broadsword', { t: 1, w: 0, mn: 4, mx: 12, sp: 1500, wt: 0 })
    ],
    monsters: [monster(1, 'kobold slave'), monster(2, 'rotting ooze')],
    spells: {},
    lairs: [KOBOLDS, OOZE],
    loops: [WARREN_LOOP],
    ...over
  };
}

export const character = (over: Record<string, unknown> = {}): HuntCharacter =>
  readHuntCharacter({
    level: 20,
    cls: 1,
    race: 1,
    align: 'neutral',
    base: { str: 60, agi: 60, int: 40, wil: 40, hea: 70, chm: 40 },
    hp: 200,
    ...over
  });

export const self = (over: Partial<HuntSelf> = {}): HuntSelf => ({
  name: 'Festus',
  char: character(),
  gear: { head: 10 },
  found: [{ kind: 'stats' }],
  missing: [],
  ...over
});

export const savedCharacter = (over: Partial<HuntSavedCharacter> = {}): HuntSavedCharacter => ({
  id: 'c1',
  name: 'Cretin',
  guessed: false,
  char: character({ level: 9 }),
  sets: [{ name: 'Wearing now', gear: {} }],
  active: 0,
  party: [],
  excluded: [],
  noLimited: false,
  lair: null,
  loop: null,
  ...over
});

function row(mob: HuntMonster): HuntLairRow {
  return {
    mob,
    dmg: { avg: 4, phys: 4, spell: 0, max: 12 },
    exp: mob.exp,
    out: { immune: false, avg: 30, first: 30, min: 10, mana: 0, best: null },
    rtk: 2,
    rtt: 2,
    share: 1,
    surprise: 0
  };
}

/** A lair nobody was priced an hour at; `reason` says why. */
export function unpaced(
  D: HuntData,
  at: HuntLair,
  over: Partial<HuntLairUnpaced> = {}
): HuntLairUnpaced {
  return {
    lair: at,
    avgExp: 100,
    avgHP: 50,
    avgDmg: 4,
    numMobs: 2,
    fill: 1,
    liveRooms: at.rs.length,
    regen: 0,
    expPerLair: 200,
    hpPerLair: 100,
    rows: at.mobs.flatMap((n) => {
      const mob = D.monsters.find((one) => one.n === n);
      return mob === undefined ? [] : [row(mob)];
    }),
    immune: 0,
    unhurt: 0,
    dmgOut: 30,
    firstOut: 30,
    rtk: 2,
    method: 'attack',
    area: false,
    manaRound: 0,
    expPerHour: 0,
    reason: 'too dangerous',
    ...over
  };
}

/** A lair priced at `exp` an hour. */
export function paced(
  D: HuntData,
  at: HuntLair,
  exp: number,
  over: Partial<HuntLairPaced> = {}
): HuntLairPaced {
  return {
    ...unpaced(D, at, { expPerHour: exp, reason: '' }),
    lairsPerHour: 60,
    supply: Number.POSITIVE_INFINITY,
    rtc: 4,
    hpLost: 20,
    perMobDmg: 4,
    mpSpent: 0,
    healedByMana: 0,
    attack: 0.5,
    move: 0.3,
    rest: 0.2,
    mana: 0,
    roam: 0,
    cycle: 60,
    attackSecs: 30,
    moveSecs: 18,
    restPerLair: 12,
    medPerLair: 0,
    overhead: 0,
    ...over
  };
}

/** A loop priced at `exp` an hour, none of its lairs stopping it. */
export function lap(loop: HuntLoop, exp: number): HuntLoopLap {
  return {
    loop,
    expPerHour: exp,
    blocked: null,
    parts: [],
    lap: 120,
    walk: 0.4,
    attack: 0.4,
    rest: 0.2,
    mana: 0,
    expPerLap: exp / 30,
    lairsPerLap: 3,
    hpLost: 60,
    deathsPerHour: 0
  };
}

/** A loop one lair stops. */
export const stopped = (loop: HuntLoop, at: HuntLair): HuntLoopResult => ({
  loop,
  expPerHour: 0,
  blocked: { lair: at, reason: 'too dangerous' },
  parts: []
});
