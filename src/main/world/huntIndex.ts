/**
 * The tables the hunting simulator reads (`src/shared/huntData.ts`), taken
 * from the realm database at conversion: the classes, races, wearable items,
 * every monster in the game, the spells those and a character cast, the lair
 * groups split into the places they cover, and after them each room that
 * places a monster on its own clock. Written as the header's `hunt` (format
 * 88). Explorer's column names are kept so a formula can be checked against
 * its source. See `mudengine-world` › `parts/hunting.md`.
 */
import type {
  HuntAbility,
  HuntClass,
  HuntData,
  HuntFoeAttack,
  HuntFoeBetween,
  HuntItem,
  HuntLair,
  HuntMonster,
  HuntRace,
  HuntSpell
} from '../../shared/huntData';
import { REFILL_NET_MINUTES } from '../../shared/huntData';
import { isRecord } from '../../shared/values';
import {
  asDirection,
  roomId,
  type Requirement,
  type RoomId,
  type WorldExit,
  type WorldRoom
} from '../../shared/world';
import { residentLair } from './huntOneRoom';
import { lairPlacesOf, placesNear } from './navigation/lairPlaces';
import type { SweepRooms } from './navigation/sweep';
import type { RealmSource } from './RealmSource';
import type { PortalExit } from './RoomIndex';
import {
  abilityPairs,
  ATTACK_SLOTS,
  inGame,
  number,
  RESTRICTION_SLOTS,
  statedClock,
  text
} from './values';

/** A lair as the conversion knows it: the walk a recorded loop gives it is found at load. */
export type BuiltHuntLair = Omit<HuntLair, 'lw'>;

/** Format 88: the header's `hunt`. The loops are the client's own and join at load. */
export type BuiltHunt = Omit<HuntData, 'loops' | 'lairs'> & { readonly lairs: BuiltHuntLair[] };

type Row = Record<string, unknown>;

/*
 * Rooms of one group further apart than this are different places (the user,
 * 2026-11-22: 22-40-40 is 49 city rooftops and 13 rooms of the Hilltop
 * Fortress). A thinly spread group is given three times its own spacing.
 */
const APART = 20;
/*
 * Cretin, 2026-11-21: a bloodbear of Ironwood Forest walked into the pixie
 * rooms twice in 2.3 hours, from 5 rooms away. One step past that.
 */
const NEAR = 6;
const DROP_SLOTS = 10;
/** Abilities a kept-up spell adds to the sheet: armour, protection, accuracy, dodge and the like. */
const BUFF_ABILITIES = new Set([
  2, 7, 10, 22, 24, 25, 34, 36, 4, 58, 88, 123, 142, 69, 70, 145, 165, 3, 5, 65, 66, 147, 44, 45,
  46, 47, 48, 49
]);
const ENDS_WITH_SPELL = 151;
const CASTS_SPELL = 43;
const DAMAGE_ABILITIES = [1, 8, 17, 18];
const MAX_DAMAGE = [4];
const ACCURACY = [22, 105, 106];
const KAI_MAGERY = 5;

const num = (value: unknown): number => number(value) ?? 0;
const pairs = (row: Row): HuntAbility[] => abilityPairs(row);
const listed = (row: Row, prefix: string): number[] => {
  const out: number[] = [];
  for (let i = 0; i < RESTRICTION_SLOTS; i += 1) {
    const value = num(row[prefix + i]);
    if (value !== 0) out.push(value);
  }
  return out;
};
/** A room id's map and room; 0 for a part that is no number, which no room carries. */
const partsOf = (id: string): { map: number; room: number } => {
  const [map = 0, room = 0] = id.split('/').map(Number);
  return { map, room };
};
const byRoom = (a: string, b: string): number => {
  const first = partsOf(a);
  const second = partsOf(b);
  return first.map - second.map || first.room - second.room;
};
const tally = <K>(counts: Map<K, number>, key: K): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};
const round2 = (value: number): number => Math.round(value * 100) / 100;

interface HuntRoom {
  readonly name: string;
  readonly max: number;
  readonly delay: number;
  /** The monster the room places (`Rooms.NPC`), 0 for none. */
  readonly npc: number;
}

/** `(Max 2): 966,[11-13-13-2]`: the cap and the group the room belongs to. */
const LAIR_GROUP = /\(Max (\d+)\):.*\[(\d+-\d+-\d+)-\d+\]/;

/** A typed phrase's way. What it asks is not weighed here: any way between two rooms joins them. */
const TYPED_WAY: Requirement = { kind: 'text', raw: '' };

/**
 * The rooms as the engine's sweep reads them, their lair columns, and the
 * rooms of each group in file order.
 */
function readRooms(rooms: readonly Row[]): {
  realm: SweepRooms;
  byKey: Map<RoomId, HuntRoom>;
  groups: Map<string, RoomId[]>;
} {
  const roomsById = new Map<RoomId, WorldRoom>();
  const portals = new Map<RoomId, PortalExit[]>();
  const byKey = new Map<RoomId, HuntRoom>();
  const groups = new Map<string, RoomId[]>();
  for (const room of rooms) {
    const key = roomId(num(room['m']), num(room['r']));
    const exits: WorldExit[] = [];
    if (isRecord(room['x'])) {
      for (const [word, exit] of Object.entries(room['x'])) {
        const direction = asDirection(word);
        if (direction === null || !isRecord(exit)) continue;
        exits.push({ direction, map: num(exit['m']), room: num(exit['r']), requirement: null });
      }
    }
    const landings: PortalExit[] = [];
    const land = (to: unknown): void => {
      if (typeof to === 'string') {
        landings.push({ direction: 'portal', ...partsOf(to), requirement: TYPED_WAY });
      }
    };
    for (const command of Array.isArray(room['cmd']) ? room['cmd'] : []) {
      if (!isRecord(command)) continue;
      land(command['to']);
      for (const landing of Array.isArray(command['landings']) ? command['landings'] : []) {
        if (isRecord(landing)) land(landing['to']);
      }
    }
    const name = text(room['n']);
    roomsById.set(key, { map: num(room['m']), room: num(room['r']), name, exits });
    portals.set(key, landings);
    const lair = LAIR_GROUP.exec(text(room['lair']));
    byKey.set(key, {
      name,
      max: lair === null ? 0 : Number(lair[1]),
      delay: num(room['dl']),
      npc: num(room['npc'])
    });
    if (lair !== null) {
      const group = lair[2] ?? '';
      const held = groups.get(group);
      if (held === undefined) groups.set(group, [key]);
      else held.push(key);
    }
  }
  const realm: SweepRooms = {
    roomsById,
    portalsFrom: (id) => portals.get(id) ?? [],
    beyond: (way) => roomId(way.map, way.room)
  };
  return { realm, byKey, groups };
}

interface LairRow {
  readonly g: string;
  readonly mobs: number[];
  readonly n: number;
  readonly delay: number;
  readonly walk: number;
}

function lairPlaces(
  rows: readonly LairRow[],
  realm: SweepRooms,
  rooms: Map<RoomId, HuntRoom>,
  groups: Map<string, RoomId[]>
): BuiltHuntLair[] {
  const lairs: Array<Omit<BuiltHuntLair, 'near'>> = [];
  for (const row of rows) {
    const rs = groups.get(row.g) ?? [];
    if (rs.length === 0) continue;
    const parts = lairPlacesOf(realm, rs, Math.max(APART, Math.round(3 * row.walk)));
    parts.forEach((part, i) => {
      part.sort(byRoom);
      const names = new Map<string, number>();
      const maxes = new Map<number, number>();
      const delays = new Map<number, number>();
      let rate = 0;
      for (const key of part) {
        const room = rooms.get(key);
        if (room === undefined) continue;
        tally(names, room.name);
        tally(maxes, room.max);
        const delay = room.delay > 0 ? room.delay : row.delay;
        tally(delays, delay);
        // A room is back its delay less half a minute after it is cleared; the simulator adds a quarter.
        rate += 1 / Math.max(REFILL_NET_MINUTES, delay - REFILL_NET_MINUTES);
      }
      const top = [...names.entries()].sort((a, b) => b[1] - a[1]);
      const ascending = (counts: Map<number, number>): Array<[number, number]> =>
        [...counts.entries()].sort((a, b) => a[0] - b[0]);
      lairs.push({
        g: parts.length > 1 ? `${row.g}/${i + 1}` : row.g,
        name: top[0]?.[0] ?? '',
        names: top.slice(0, 4).map(([name]) => name),
        mobs: row.mobs,
        n: parts.length > 1 ? part.length : row.n,
        // The one delay that refills as many rooms an hour as these rooms' own delays do.
        delay: round2(part.length / rate + REFILL_NET_MINUTES),
        walk: row.walk,
        maxes: ascending(maxes),
        delays: ascending(delays),
        rs: part
      });
    });
  }
  const near = placesNear(
    realm,
    lairs.map((lair) => lair.rs),
    NEAR
  );
  return lairs.map((lair, i) => ({ ...lair, near: near[i] ?? [] }));
}

/**
 * A row for each room that places a monster in the game that pays experience
 * and states a clock, in room order. A room that is a lair as well keeps its
 * lair place: the two refill on different clocks.
 */
function residentPlaces(
  rooms: ReadonlyMap<RoomId, HuntRoom>,
  monsters: ReadonlyMap<number, Row>
): BuiltHuntLair[] {
  const places: BuiltHuntLair[] = [];
  for (const [key, room] of rooms) {
    const row = room.npc > 0 ? monsters.get(room.npc) : undefined;
    if (row === undefined || !inGame(row) || !(num(row['EXP']) > 0)) continue;
    const hours = statedClock(row);
    if (hours === null) continue;
    places.push(residentLair({ ...partsOf(key), name: room.name }, room.npc, hours));
  }
  return places.sort((a, b) => byRoom(a.rs[0] ?? '', b.rs[0] ?? ''));
}

/**
 * Explorer's CalculateMonsterItemBonuses: a monster's weapon and its drops add
 * their own figure to its blows where the item is not limited, a drop by the
 * share of kills that carry it.
 */
function itemBonus(monster: Row, abilities: readonly number[], items: Map<number, Row>): number {
  const of = (item: number, ability: number): number | null => {
    const row = items.get(item);
    if (row === undefined) return null;
    const hit = pairs(row).find(([which]) => which === ability);
    return hit === undefined ? null : hit[1];
  };
  const unlimited = (item: number): boolean => num(items.get(item)?.['Limit']) === 0;
  let total = 0;
  const weapon = num(monster['Weapon']);
  if (weapon > 0 && unlimited(weapon)) {
    for (const ability of abilities) total += of(weapon, ability) ?? 0;
  }
  for (let slot = 0; slot < DROP_SLOTS; slot += 1) {
    const drop = num(monster[`DropItem-${slot}`]);
    if (drop <= 0 || !unlimited(drop)) continue;
    const share = Math.min(100, num(monster[`DropItem%-${slot}`])) / 100;
    for (const ability of abilities) total += (of(drop, ability) ?? 0) * share;
  }
  return total;
}

function monsterOf(row: Row, items: Map<number, Row>, note: (spell: number) => void): HuntMonster {
  const att: Array<HuntFoeAttack | null> = [];
  const mid: Array<HuntFoeBetween | null> = [];
  for (let i = 0; i < ATTACK_SLOTS; i += 1) {
    const t = num(row[`AttType-${i}`]);
    const used = t > 0 && t < 4;
    const acc = num(row[`AttAcc-${i}`]);
    const hs = num(row[`AttHitSpell-${i}`]);
    att.push(
      used
        ? {
            t,
            name: text(row[`AttName-${i}`]),
            acc,
            pct: num(row[`Att%-${i}`]),
            min: num(row[`AttMin-${i}`]),
            max: num(row[`AttMax-${i}`]),
            en: num(row[`AttEnergy-${i}`]),
            hs
          }
        : null
    );
    if (t === 2) note(acc);
    if (used && hs !== 0) note(hs);
    const s = num(row[`MidSpell-${i}`]);
    mid.push(
      s === 0 ? null : { s, pct: num(row[`MidSpell%-${i}`]), lvl: num(row[`MidSpellLVL-${i}`]) }
    );
    if (s !== 0) note(s);
  }
  return {
    n: num(row['Number']),
    name: text(row['Name']),
    ac: num(row['ArmourClass']),
    dr: num(row['DamageResist']),
    mr: num(row['MagicRes']),
    exp: num(row['EXP']),
    xm: num(row['ExpMulti']),
    hp: num(row['HP']),
    en: num(row['Energy']),
    hpr: num(row['HPRegen']),
    bs: num(row['BSDefense']),
    fol: num(row['Follow%']),
    al: num(row['Align'] ?? row['Alignment']),
    und: num(row['Undead']),
    lim: num(row['GameLimit']),
    ab: pairs(row),
    att,
    mid,
    bd: itemBonus(row, MAX_DAMAGE, items),
    ba: itemBonus(row, ACCURACY, items)
  };
}

function itemOf(row: Row): HuntItem {
  return {
    n: num(row['Number']),
    name: text(row['Name']),
    t: num(row['ItemType']),
    w: num(row['Worn']),
    ac: num(row['ArmourClass']),
    dr: num(row['DamageResist']),
    mn: num(row['Min']),
    mx: num(row['Max']),
    sp: num(row['Speed']),
    acc: num(row['Accy']),
    sr: num(row['StrReq']),
    enc: num(row['Encum']),
    wt: num(row['WeaponType']),
    at: num(row['ArmourType']),
    lim: num(row['Limit']),
    ab: pairs(row),
    cr: listed(row, 'ClassRest-'),
    rr: listed(row, 'RaceRest-'),
    neg: listed(row, 'NegateSpell-')
  };
}

/** A spell a character can come to know: taught, learned from something, or a kai power. */
const learnable = (row: Row): boolean =>
  num(row['Learnable']) > 0 ||
  text(row['Learned From']).length >= 5 ||
  (num(row['Magery']) === KAI_MAGERY && num(row['ReqLevel']) >= 1);

function spellOf(row: Row): HuntSpell {
  return {
    name: text(row['Name']),
    sh: text(row['Short']),
    mnb: num(row['MinBase']),
    mxb: num(row['MaxBase']),
    mni: num(row['MinInc']),
    mnl: num(row['MinIncLVLs']),
    mxi: num(row['MaxInc']),
    mxl: num(row['MaxIncLVLs']),
    dur: num(row['Dur']),
    di: num(row['DurInc']),
    dl: num(row['DurIncLVLs']),
    cap: num(row['Cap']),
    req: num(row['ReqLevel']),
    res: num(row['TypeOfResists']),
    at: num(row['AttType']),
    en: num(row['EnergyCost']),
    ab: pairs(row),
    mana: num(row['ManaCost']),
    diff: num(row['Diff']),
    tg: num(row['Targets']),
    mag: num(row['Magery']),
    mlvl: num(row['MageryLVL']),
    cls: text(row['Classes']),
    lrn: learnable(row) ? 1 : 0
  };
}

/**
 * The header's `hunt`, or null for a database with no `Lairs` table: without
 * the groups there is nothing to rate, and a realm that says nothing is not
 * a realm with no lairs.
 */
export function indexHunt(
  source: RealmSource,
  rooms: readonly Row[],
  legit: number | null
): BuiltHunt | null {
  const lairTable = source.table('Lairs');
  if (lairTable === null) return null;
  const rowsOf = (name: string): Row[] => source.table(name)?.rows ?? [];
  const { realm, byKey, groups } = readRooms(rooms);

  const lairRows: LairRow[] = [];
  const inLairs = new Set<number>();
  for (const row of lairTable.rows) {
    const g = text(row['GroupIndex']);
    const mobs = text(row['MobList']).split(',').map(Number).filter(Boolean);
    if (mobs.length === 0 || !groups.has(g)) continue;
    for (const mob of mobs) inLairs.add(mob);
    lairRows.push({
      g,
      mobs,
      n: num(row['TotalLairs']),
      delay: num(row['AvgDelay']),
      walk: num(row['AvgWalk'])
    });
  }

  const spellRows = new Map(rowsOf('Spells').map((row) => [num(row['Number']), row]));
  const used = new Set<number>();
  // A spell and the spells it ends with, a few deep: a chain that names itself stops there.
  const note = (spell: number): void => {
    let at = spell;
    for (let depth = 0; depth < 8 && at !== 0 && !used.has(at); depth += 1) {
      const row = spellRows.get(at);
      if (row === undefined) return;
      used.add(at);
      at = pairs(row).find(([which]) => which === ENDS_WITH_SPELL)?.[1] ?? 0;
    }
  };

  const itemRows = new Map(rowsOf('Items').map((row) => [num(row['Number']), row]));
  const monsterRows = new Map(rowsOf('Monsters').map((row) => [num(row['Number']), row]));
  // Every monster in the game, since a ground the session times can hold any of them, and every monster a lair makes, whatever its `In Game` column says.
  const monsters = [...monsterRows.values()]
    .filter((row) => inLairs.has(num(row['Number'])) || inGame(row))
    .map((row) => monsterOf(row, itemRows, note));

  const items: HuntItem[] = [];
  for (const row of itemRows.values()) {
    if (!inGame(row)) continue;
    const type = num(row['ItemType']);
    if (!(type === 1 || (type === 0 && num(row['Worn']) > 0))) continue;
    const item = itemOf(row);
    for (const [which, spell] of item.ab) if (which === CASTS_SPELL) note(spell);
    items.push(item);
  }

  for (const [id, row] of spellRows) {
    if (!learnable(row)) continue;
    const ab = pairs(row);
    const hurtsOrHeals = ab.some(([which]) => DAMAGE_ABILITIES.includes(which));
    const keptUp = num(row['Dur']) > 0 && ab.some(([which]) => BUFF_ABILITIES.has(which));
    if (hurtsOrHeals || keptUp) note(id);
  }
  const spells: Record<number, HuntSpell> = {};
  for (const id of used) {
    const row = spellRows.get(id);
    if (row !== undefined) spells[id] = spellOf(row);
  }

  const classes: HuntClass[] = rowsOf('Classes').map((row) => ({
    n: num(row['Number']),
    name: text(row['Name']),
    // Explorer's formulas count the combat level from the realm's 3, not from 1.
    combat: num(row['CombatLVL']) - 2,
    wt: num(row['WeaponType']),
    at: num(row['ArmourType']),
    mag: num(row['MageryType']),
    mlvl: num(row['MageryLVL']),
    ab: pairs(row)
  }));
  const races: HuntRace[] = rowsOf('Races').map((row) => ({
    n: num(row['Number']),
    name: text(row['Name']),
    ab: pairs(row)
  }));

  return {
    // Explorer's bGreaterMUD: `Info.Legit` 2 is a GreaterMUD database.
    rules: legit === 2 ? 'gmud' : 'mmud',
    classes,
    races,
    items,
    monsters,
    spells,
    // The rooms' own monsters go after every lair place, whose `near` counts places from the start.
    lairs: [...lairPlaces(lairRows, realm, byKey, groups), ...residentPlaces(byKey, monsterRows)]
  };
}
