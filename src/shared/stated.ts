/**
 * `stat all` — the server's own arithmetic for this character, and when it
 * stops being true.
 *
 * `Player.ShowStatAll` prints accuracy, swings, the blow's range and both
 * regeneration rates as the server computes them, gear and spells included:
 * the terms `prowess.ts` cannot enumerate and so answers as floors. Read off
 * the `user-stat-all` batch into `CharacterState.stated`; `statedNow` hands
 * the figures on only while what they were computed from is as it was.
 *
 * See `mudengine-wire` › *`stat all` is the server's arithmetic, true until
 * what it was computed from moves*.
 */
import type { CharacterState } from './character';
import { loadPercent } from './load';
import type { AttackKind } from './prowess';
import { mobNameCandidates } from './mobs';
import { mobKey } from './world';
import { keptByParts } from './keptByParts';

/**
 * Every row `Player.ShowStatAll` can print under `Attacks:`, each only where
 * the character has it (`docs/greatermud/player-and-world.md`). A closed
 * union with its runtime list, so `StatedSheet.printed` names each one.
 */
export const STATED_ROWS = [
  'attack',
  'bash',
  'smash',
  'punch',
  'kick',
  'jumpkick',
  'backstab'
] as const;
export type StatedRow = (typeof STATED_ROWS)[number];

/**
 * The title each row is printed under. A Mystic's sheet adds the three
 * martial rows. `Backstab` is one blow, not a round: its printing is kept
 * (`StatedSheet.printed`) and its figures are not.
 */
export const STATED_ROW_TITLES: Readonly<Record<string, StatedRow>> = {
  Attack: 'attack',
  Bash: 'bash',
  Smash: 'smash',
  Punch: 'punch',
  Kick: 'kick',
  Jumpkick: 'jumpkick',
  Backstab: 'backstab'
};

/** One attack's row — `WriteCombatBeforeDefenses` / `…AfterDefenses`. */
export interface StatedRound {
  /** Blows a round, uncapped: `PlayerAttackType.Swings`, a fraction. */
  swings: number;
  /** `Acc + AttackTypeAccMod`: the accuracy this attack rolls with, on either form of the sheet. */
  accuracy: number;
  /**
   * The blow's range, the attack's multipliers applied. Before any defence on
   * the character's own sheet; on one run against a monster, after its damage
   * resistance and floored at zero. A bash rolls its multiplier between two
   * ends, so its row is the base's low at 2.5× and its high at 3×
   * (`prowess.spreadOf`), and its mean is under the row's middle.
   */
  min: number;
  max: number;
  /**
   * `QnD(Total)`'s total, `PlayerAttackType.GetCrits`: the stats, gear,
   * spells, class rows and quick-and-deadly, capped. Null where the server
   * blanks it (a bash or a smash cannot crit) and on a sheet run against a
   * monster, where the column is the share of every swing that crits.
   */
  crits: number | null;
  /**
   * `QnD(Total)`'s first figure, `GetQndCrits`: quick-and-deadly's share of
   * `crits`. Null wherever `crits` is.
   */
  quickCrits: number | null;
  /**
   * `Avg/Rnd`, the server's own round (`CalcAvgRndAgainstMobDefenses` on a
   * sheet run against a monster): the bracketed total with the hit spells and
   * enchantment where it prints one, else the plain figure.
   */
  perRound: number;
}

/**
 * What the figures were computed from, as two strings.
 *
 * `gear` is what every figure moves with: level, the six attributes, the
 * class, what is worn and which effects are up. `load` adds the pack's share
 * and the party rank, which move accuracy and swings and nothing else
 * (`Player.CalcAccuracy`, `CalcEnergyUsedWithEncum`).
 */
export interface StatedBasis {
  gear: string;
  load: string;
}

export interface StatedSheet {
  /** The monster the tables were run against (`stat all <id>`), or null. */
  against: string | null;
  /** `HP Regen: n/3n` — a tick standing, and a tick resting. */
  healthRegen: number | null;
  restingRegen: number | null;
  /**
   * `MA Regen: base/with bonus`. The server's passive tick adds the second
   * (`MARegen`) and its meditation tick the first (`GetBaseMARegen`).
   */
  baseManaRegen: number | null;
  manaRegen: number | null;
  /**
   * `AC vs Evil` and `vs Good`: the whole armour class a blow meets from an
   * evil or a good monster, the party rank, `Shadow`, `Prev` or `Prgd` and
   * the vile ward included (`Player.ShowStatAll`).
   */
  versusEvil: number | null;
  versusGood: number | null;
  /** `Prev:`, protection from evil as printed: the ability's sum off gear and effects. */
  protectionFromEvil: number | null;
  /** `Dodge:`, `Player.Dodge`: before any monster's accuracy, load included. */
  dodge: number | null;
  /** Each attack's row the sheet printed. */
  rounds: Partial<Record<AttackKind, StatedRound>>;
  /**
   * Which rows the attack table printed, every row of `STATED_ROWS` named;
   * null unless the table was read to its end (the `Spells:` heading or the
   * prompt after it), since a row missing from a cut table says nothing.
   */
  printed: Readonly<Record<StatedRow, boolean>> | null;
  basis: StatedBasis;
}

/** What of one attack's row still holds. */
export interface StatedAttack {
  accuracy?: number;
  swings?: number;
  /** The range, off the character's own sheet only. */
  damage?: { min: number; max: number };
  /** Per cent of landed blows that crit, off the character's own sheet only. */
  crits?: number;
  /** Quick-and-deadly's share of `crits`. */
  quickCrits?: number;
}

/** What of a sheet still holds for the character as it stands now. */
export interface StatedProwess {
  health?: number;
  resting?: number;
  /** Mana a passive tick returns, and a meditating one. */
  mana?: number;
  meditating?: number;
  /** `StatedSheet.versusEvil` / `versusGood`, while the load holds: the party rank moves them. */
  versusEvil?: number;
  versusGood?: number;
  /** `Prev:`, while what is worn and up holds. */
  protectionFromEvil?: number;
  /** `Dodge:`, while the load holds: `Player.Dodge` reads the pack's share. */
  dodge?: number;
  attacks?: Partial<Record<AttackKind, StatedAttack>>;
}

type BasisState = Pick<CharacterState, 'progress' | 'inventory'> &
  Partial<Pick<CharacterState, 'buffs' | 'className' | 'party' | 'name'>>;

/**
 * What a sheet was computed from, for the state as it stands. Asked three
 * times a line (`statedNow`, `ownSheetFor`, `statedAgainst`) by each module
 * that reads the sheet, so kept by the fields it reads (`keptByParts`).
 */
export function statedBasis(state: BasisState): StatedBasis {
  return basisOf(
    state.progress,
    state.inventory,
    state.buffs,
    state.className,
    state.party,
    state.name
  );
}

const basisOf = keptByParts(
  8,
  (
    progress: BasisState['progress'],
    inventory: BasisState['inventory'],
    buffs: BasisState['buffs'],
    className: BasisState['className'],
    party: BasisState['party'],
    name: BasisState['name']
  ): StatedBasis => {
    // A burning light is `equipped` and moves no figure; `wieldedWeapon`'s rule.
    const worn = inventory.items
      .filter((item) => item.equipped && item.kind !== 'light')
      .map((item) => `${item.name}@${item.slot ?? ''}`)
      .sort();
    const effects = (buffs ?? []).map((buff) => buff.spell).sort();
    const gear = JSON.stringify([
      progress.level,
      progress.strength,
      progress.agility,
      progress.intellect,
      progress.willpower,
      progress.health,
      progress.charm,
      className ?? null,
      worn,
      effects
    ]);
    const { encumbrance, encumbranceMax } = inventory;
    const share = loadPercent(encumbrance, encumbranceMax);
    const own = party?.members.find((member) => member.name === name);
    return { gear, load: `${gear}|${JSON.stringify([share, own?.rank ?? null])}` };
  }
);

/**
 * The most sheets kept at once. A loop's blessings come and go in the same few
 * sets, so a sheet asked once for each set holds again whenever that set is up:
 * 11.4 hours of Rayzor on Paradigm (2026-10-10) met six (todo 45's `basis-changes.mjs`).
 * In `shared/`, which cannot read `tuning:`, so the figure lives here.
 */
export const STATED_SHEETS_KEPT = 16;

/**
 * The sheets with `sheet` added, newest first: one per basis and monster, the
 * one it replaces dropped. The own sheets and those a player ran against a
 * monster (`stat all <number>`, read by `statedAgainst`) are each capped at
 * `STATED_SHEETS_KEPT`, so a run of monster sheets never displaces the own.
 */
export function keepSheet(
  sheets: readonly StatedSheet[] | null,
  sheet: StatedSheet
): readonly StatedSheet[] | null {
  const others = (sheets ?? []).filter(
    (kept) => kept.basis.gear !== sheet.basis.gear || kept.against !== sheet.against
  );
  const all = [sheet, ...others];
  const own = all.filter((kept) => kept.against === null).slice(0, STATED_SHEETS_KEPT);
  const run = all.filter((kept) => kept.against !== null).slice(0, STATED_SHEETS_KEPT);
  return all.filter((kept) => own.includes(kept) || run.includes(kept));
}

/**
 * The server's `Avg/Rnd` for this attack against a monster, off a sheet the
 * player ran against it (`stat all <number>`) whose basis, load included,
 * is the character's now; null where none holds. The room's name is undone
 * as the classifier undoes it (`mobNameCandidates`), the whole name first,
 * so `large lashworm` takes a `lashworm` sheet and never a `lash` one.
 */
export function statedAgainst(
  state: BasisState & Partial<Pick<CharacterState, 'stated'>>,
  monster: string,
  kind: AttackKind
): number | null {
  const sheets = state.stated;
  if (sheets === undefined || sheets === null) return null;
  const { load } = statedBasis(state);
  const held = sheets.filter((kept) => kept.against !== null && kept.basis.load === load);
  for (const name of mobNameCandidates(mobKey(monster))) {
    const sheet = held.find((kept) => mobKey(kept.against ?? '') === name);
    if (sheet !== undefined) return sheet.rounds[kind]?.perRound ?? null;
  }
  return null;
}

/**
 * The character's own sheet (`stat all` with no monster) computed from what
 * it wears, is and has up now, or null. A sheet run against a monster is never
 * the character's: its range is after that monster's resistance.
 */
export function ownSheetFor(
  state: BasisState & Partial<Pick<CharacterState, 'stated'>>
): StatedSheet | null {
  const sheets = state.stated;
  if (sheets === undefined || sheets === null) return null;
  const { gear } = statedBasis(state);
  return sheets.find((sheet) => sheet.against === null && sheet.basis.gear === gear) ?? null;
}

/**
 * The own sheet's figures, where they still hold — `null` when no sheet was
 * computed from what the character wears, is and has up now, or nothing it
 * states is still true.
 *
 * **A figure is dropped the moment what it was computed from moves**, and
 * never adjusted: a server figure nudged by the client's arithmetic is the
 * client's figure wearing the server's name. The formulas answer instead,
 * and say they are floors.
 */
export function statedNow(
  state: BasisState & Partial<Pick<CharacterState, 'stated'>>
): StatedProwess | null {
  const sheet = ownSheetFor(state);
  if (sheet === null) return null;
  const now = statedBasis(state);
  const figures: StatedProwess = {};
  if (sheet.healthRegen !== null) figures.health = sheet.healthRegen;
  if (sheet.restingRegen !== null) figures.resting = sheet.restingRegen;
  /*
   * A KaiBound Mystic's `MARegen` is `-1` (`Player.cs`, the `KaiBind`
   * branch): a sentinel, not a rate, so it states nothing.
   */
  if (sheet.manaRegen !== null && sheet.manaRegen >= 0) figures.mana = sheet.manaRegen;
  if (sheet.baseManaRegen !== null && sheet.baseManaRegen >= 0) {
    figures.meditating = sheet.baseManaRegen;
  }
  // Crits move with the load too: quick-and-deadly is the energy six blows leave.
  const loaded = now.load === sheet.basis.load;
  if (loaded && sheet.versusEvil !== null) figures.versusEvil = sheet.versusEvil;
  if (loaded && sheet.versusGood !== null) figures.versusGood = sheet.versusGood;
  if (sheet.protectionFromEvil !== null) figures.protectionFromEvil = sheet.protectionFromEvil;
  if (loaded && sheet.dodge !== null) figures.dodge = sheet.dodge;
  const attacks: Partial<Record<AttackKind, StatedAttack>> = {};
  for (const [kind, round] of Object.entries(sheet.rounds) as Array<[AttackKind, StatedRound]>) {
    const held: StatedAttack = { damage: { min: round.min, max: round.max } };
    if (loaded) {
      held.accuracy = round.accuracy;
      held.swings = round.swings;
      if (round.crits !== null) held.crits = round.crits;
      if (round.quickCrits !== null) held.quickCrits = round.quickCrits;
    }
    if (Object.keys(held).length > 0) attacks[kind] = held;
  }
  if (Object.keys(attacks).length > 0) figures.attacks = attacks;
  return Object.keys(figures).length === 0 ? null : figures;
}

/**
 * The batch's rows, read in order.
 *
 * A row after the `Spells` heading whose short name happens to be an attack's
 * title is a spell, and is not read. The attack table has been read to its end
 * once the `Spells` heading or the prompt (`ended`) follows it; only then does
 * a row it did not print say the character lacks that attack.
 */
export function readStatAll(
  rows: ReadonlyArray<Record<string, string>>,
  basis: StatedBasis
): StatedSheet | null {
  const whole = (value: string | undefined): number | null => {
    if (value === undefined) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const sheet: StatedSheet = {
    against: null,
    healthRegen: null,
    restingRegen: null,
    baseManaRegen: null,
    manaRegen: null,
    versusEvil: null,
    versusGood: null,
    protectionFromEvil: null,
    dodge: null,
    rounds: {},
    printed: null,
    basis
  };
  const seen = new Set<StatedRow>();
  let table: 'none' | 'attacks' | 'spells' | 'ended' = 'none';
  const endTable = (): void => {
    if (table !== 'attacks') return;
    table = 'ended';
    sheet.printed = Object.fromEntries(STATED_ROWS.map((row) => [row, seen.has(row)])) as Record<
      StatedRow,
      boolean
    >;
  };
  for (const row of rows) {
    if (row['section'] === 'Attacks') {
      table = 'attacks';
      sheet.against = row['against']?.trim() || null;
      continue;
    }
    if (row['section'] === 'Spells' || row['ended'] !== undefined) {
      endTable();
      if (row['section'] === 'Spells') table = 'spells';
      continue;
    }
    if (row['healthRegen'] !== undefined) {
      sheet.healthRegen = whole(row['healthRegen']);
      sheet.restingRegen = whole(row['restingRegen']);
      sheet.versusEvil = whole(row['versusEvil']);
    }
    if (row['versusGood'] !== undefined) {
      sheet.versusGood = whole(row['versusGood']);
      sheet.dodge = whole(row['dodge']);
    }
    if (row['protectionFromEvil'] !== undefined) {
      sheet.protectionFromEvil = whole(row['protectionFromEvil']);
    }
    if (row['manaRegen'] !== undefined) {
      sheet.baseManaRegen = whole(row['baseManaRegen']);
      sheet.manaRegen = whole(row['manaRegen']);
    }
    if (table !== 'attacks') continue;
    const printed = STATED_ROW_TITLES[row['printed'] ?? ''];
    if (printed !== undefined) seen.add(printed);
    const kind = STATED_ROW_TITLES[row['attack'] ?? ''];
    if (kind === undefined || kind === 'backstab' || sheet.rounds[kind] !== undefined) continue;
    const swings = whole(row['swings']);
    const accuracy = whole(row['accuracy']);
    const min = whole(row['min']);
    const max = whole(row['max']);
    const perRound = whole(row['withExtra']) ?? whole(row['perRound']);
    if (swings === null || accuracy === null || min === null || max === null || perRound === null)
      continue;
    const own = sheet.against === null;
    const crits = own ? whole(row['crits']) : null;
    const quickCrits = own ? whole(row['quickCrits']) : null;
    sheet.rounds[kind] = { swings, accuracy, min, max, crits, quickCrits, perRound };
  }
  const anything =
    sheet.healthRegen !== null || sheet.manaRegen !== null || Object.keys(sheet.rounds).length > 0;
  return anything ? sheet : null;
}
