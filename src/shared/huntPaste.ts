/**
 * A sheet's facts read out of text pasted from the game: `stat`, an inventory
 * listing, `st a`, a `who` line, or what a party member's client tells by
 * telepath. The patterns are the planner page's `parsePaste`, which took them
 * from captures of the game, and are kept as they are there.
 */
import type { HuntData } from './huntData';
import {
  HUNT_MARTIAL,
  type HuntHeldItem,
  type HuntMartialAttack,
  type HuntSheetFacts,
  type HuntStatedRow
} from './huntFacts';

const MARTIAL_TITLES: Readonly<Record<HuntMartialAttack, string>> = {
  punch: 'Punch',
  kick: 'Kick',
  jumpkick: 'Jumpkick'
};

const counted = (cell: string): { name: string; count: number } => {
  const numbered = cell.match(/^(\d+)\s+(.+)$/);
  return numbered
    ? { name: numbered[2] ?? cell, count: Number(numbered[1]) }
    : { name: cell, count: 1 };
};

/** The boxed inventory table. */
function boxedRows(text: string): HuntHeldItem[] {
  const entries: HuntHeldItem[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('│')) continue;
    const cells = line.split('│').map((x) => x.trim());
    const cell = cells[1];
    if (cells.length < 5 || cell === 'Item' || !cell) continue;
    entries.push({ ...counted(cell), worn: /^\(.+\)$/.test(cells[4] ?? '') });
  }
  return entries;
}

/** The same table with its box lines lost in a copy: columns set apart by runs of spaces. */
function spacedRows(text: string): HuntHeldItem[] {
  const entries: HuntHeldItem[] = [];
  const rows = text.split('\n');
  const at = rows.findIndex((x) => /^\s*Item\s+Wt\b/.test(x));
  if (at < 0) return entries;
  for (const line of rows.slice(at + 1)) {
    if (!line.trim() || /^(Keys|Wealth|Tokens|Load|Encumbrance):/.test(line.trim())) break;
    const cols = line.trim().split(/\s{2,}/);
    entries.push({ ...counted(cols[0] ?? ''), worn: /\([A-Za-z -]+\)\s*$/.test(line) });
  }
  return entries;
}

/** The plain `You are carrying` line. A readied light is held, not worn. */
function carriedList(text: string): HuntHeldItem[] {
  const entries: HuntHeldItem[] = [];
  const inv = text.match(
    /You are carrying\s+([\s\S]*?)(?:\n\s*You have|\n\s*Wealth:|\n\s*Encumbrance:|$)/
  );
  if (!inv) return entries;
  for (const raw of (inv[1] ?? '').replace(/\s*\n\s*/g, ' ').split(',')) {
    const w = raw.trim().match(/^(?:(\d+)\s+)?(.+?)\s*(?:\(([^)]+)\))?\.?$/);
    if (!w) continue;
    entries.push({
      name: (w[2] ?? '').trim(),
      count: Number(w[1]) || 1,
      worn: !!w[3] && !/^Readied/i.test(w[3])
    });
  }
  return entries;
}

/** The `is equipped with` list from looking at the character. */
function equippedList(text: string): HuntHeldItem[] {
  const entries: HuntHeldItem[] = [];
  const eq = text.match(/is equipped with:\s*\n([\s\S]*?)(?:\n\s*\n\S|$)/);
  if (!eq) return entries;
  for (const line of (eq[1] ?? '').split('\n')) {
    const w = line.match(/^\s*(.+?)\s{2,}\(([^)]+)\)\s*$/);
    if (w) entries.push({ name: (w[1] ?? '').trim(), count: 1, worn: true });
  }
  return entries;
}

/** The first listing that reads anything, or null where none does. */
function heldIn(text: string): readonly HuntHeldItem[] | null {
  for (const read of [boxedRows, spacedRows, carriedList, equippedList]) {
    const entries = read(text);
    if (entries.length > 0) return entries;
  }
  return null;
}

export function factsFromPaste(D: HuntData, text: string): HuntSheetFacts {
  const m = (re: RegExp): RegExpMatchArray | null => text.match(re);
  const n = (re: RegExp): number | null => {
    const r = m(re);
    return r ? Number(r[1]) : null;
  };
  // What a party member's client tells by telepath: the last one told is the one that holds.
  const tell = (re: RegExp): RegExpMatchArray | null => [...text.matchAll(re)].pop() ?? null;
  const tStats =
    tell(/telepaths: \{STR=(\d+),INT=(\d+),WIL=(\d+),AGI=(\d+),HEA=(\d+),CHA=(\d+),LVL=(\d+)/g) ??
    tell(/\{STR=(\d+),INT=(\d+),WIL=(\d+),AGI=(\d+),HEA=(\d+),CHA=(\d+),LVL=(\d+)/g);
  const tHealth =
    tell(/telepaths: \{HP=\d+\/(\d+)(?:,MA=\d+\/(\d+))?\}/g) ??
    tell(/\{HP=\d+\/(\d+)(?:,MA=\d+\/(\d+))?\}/g);
  const races = D.races.map((x) => x.name).join('|');
  const classes = D.classes.map((x) => x.name).join('|');
  // The who list's line for the character, or the sentence a look at them opens with.
  const who =
    m(
      new RegExp(
        '^\\s*(?:\\[[^\\]]*\\]\\s*)?([A-Z][a-z]+)(?: [A-Z][a-z]+)?\\s+(\\d+)\\s+(' +
          races +
          ')\\s+(' +
          classes +
          ')\\b',
        'm'
      )
    ) ?? m(new RegExp('()()is an? [^.]*?\\b(' + races + ') (' + classes + ')\\b'));

  const told = (i: number): number | null => (tStats ? Number(tStats[i]) : null);
  const onSheet = n(/Strength:\s*\*?\s*(\d+)/);
  // Told stats stand in only where the paste holds no `stat` sheet, and then for all six.
  const stats =
    tStats && onSheet === null
      ? { str: told(1), int: told(2), wil: told(3), agi: told(4), hea: told(5), chm: told(6) }
      : {
          str: onSheet,
          agi: n(/Agility:\s*\*?\s*(\d+)/),
          int: n(/Intellect:\s*\*?\s*(\d+)/),
          hea: n(/Health:\s*\*?\s*(\d+)/),
          wil: n(/(?:Willpower|Wisdom):\s*\*?\s*(\d+)/),
          chm: n(/Charm:\s*\*?\s*(\d+)/)
        };
  const hits = n(/Hits:\s*\*?\s*-?\d+\/(\d+)/);
  const mana = n(/Mana:\s*\*?\s*-?\d+\/(\d+)/);
  const toldHits = tHealth && hits === null;
  const ac = m(/Armour Class:\s*(-?\d+)\s*\/\s*(-?\d+)/);
  const enc = m(/(?:Encumbrance|Load):\s*(\d+)\s*\/\s*(\d+)/);
  const maRegen = m(/MA Regen:\s*(\d+)\s*\/\s*(\d+)/);
  const attack = m(/^Attack\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\((\d+)\)/m);
  const prev = n(/Prev:\s*(\d+)/);
  const dodge = n(/Dodge:\s*(-?\d+)/);
  const martial = (attackName: HuntMartialAttack): HuntStatedRow | null => {
    const row = m(
      new RegExp(
        '^' + MARTIAL_TITLES[attackName] + '\\s+([\\d.]+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)',
        'm'
      )
    );
    return row ? { accuracy: Number(row[2]), min: Number(row[3]), max: Number(row[4]) } : null;
  };
  const tabled = attack !== null;

  return {
    name: m(/^Name:\s*([A-Za-z'-]+)/m)?.[1] ?? (who?.[1] || null),
    level: n(/Level:\s*(\d+)/) || told(7) || (who?.[2] ? Number(who[2]) : null),
    className: m(/Class:\s*([A-Za-z-]+)/)?.[1] ?? who?.[4] ?? null,
    raceName:
      (m(/Race:\s*([A-Za-z-]+(?: [A-Za-z-]+)?)\s+Exp:/)?.[1] ?? who?.[3] ?? null)?.trim() ?? null,
    stats,
    maxHits: toldHits ? Number(tHealth[1]) : hits,
    maxMana: toldHits && tHealth[2] ? Number(tHealth[2]) : mana,
    ac: ac ? Number(ac[1]) : null,
    dr: ac ? Number(ac[2]) : null,
    magicRes: n(/MagicRes:\s*(-?\d+)/),
    spellcasting: n(/Spellcasting:\s*(-?\d+)/),
    encumbrance: enc ? Number(enc[1]) : null,
    encumbranceMax: enc ? Number(enc[2]) : null,
    prev,
    dodge,
    // `a/b`: `b` is the passive tick; `a`, meditating, the simulator works out.
    manaRegen: maRegen ? Number(maRegen[2]) : null,
    attack: attack
      ? {
          accuracy: Number(attack[2]),
          min: Number(attack[3]),
          max: Number(attack[4]),
          quick: Number(attack[5]),
          crits: Number(attack[6])
        }
      : null,
    // A row's absence says something only where the paste holds the table it would be in.
    smashRow: tabled ? /^Smash\s+[\d.]+\s+\d+/m.test(text) : null,
    backstabRow: tabled ? /^Backstab\s+-?\d/m.test(text) : null,
    martial: [martial(HUNT_MARTIAL[0]), martial(HUNT_MARTIAL[1]), martial(HUNT_MARTIAL[2])],
    items: heldIn(text)
  };
}
