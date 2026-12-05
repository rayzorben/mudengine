/**
 * What a level costs, and which level this character has actually paid for.
 *
 * The realm answers `exp` with two things: a one-line summary and, on its own,
 * a **table** of what each level costs. Both are read, because the summary
 * alone cannot answer the question a player standing at a guild is asking.
 * `Exp: 75547 Level: 3 Exp needed for next level: 0 (27133) [278%]` says the
 * next level is *free* — which is true and useless: this character has enough
 * experience for level 5 and is 9,726 short of level 6, and none of those three
 * numbers is on that line.
 *
 * ## Two sources, and the wire always wins
 *
 * The table is per-character — it is the base progression scaled by the race
 * and the class — so there are two ways to know it:
 *
 * - **The realm's own table**, printed by `exp`. Authoritative, and a *window*:
 *   ten rows, from one level below the character's to eight above. Rows
 *   accumulate as the window moves.
 * - **The realm database**, from the race's and the class's `ExpTable`
 *   percentages. Available before the character has asked anything, which is
 *   the whole point of it.
 *
 * **And on GreaterMUD there is no table at all.** `exp` there answers with the
 * summary line and nothing else — 0 tables across every recorded `orohost`
 * session against 3 in one Paradigm session — so on the realm this client now
 * ships as its default the *only* row the wire ever states is the next level's
 * price, and the other nine are the client's or nobody's. That is why the two
 * sources are merged rather than one of them switching the other off.
 *
 * **Provenance is per row**, because a table is routinely part one and part the
 * other: the realm states ten rows at a time and the summary line states a
 * single one, so a label on the whole table could only be wrong about half of
 * it. A realm row wins its level outright, and a realm row that *contradicts* a
 * derived one discards every derived row in the table — the derivation is one
 * chain from one seed, and a chain that is wrong once is not to be trusted
 * where it happens to agree.
 *
 * ## Where the arithmetic comes from
 *
 * Measured, not remembered. Two characters' tables were recorded from the wire
 * (`~/.config/mudengine/logs`, 2026-09-01 and 2026-09-03, both on Paradigm):
 *
 * | | race | class | level 2 |
 * |---|---|---|---|
 * | Gaunt One Mystic | 120 | 420 | 6400 |
 * | Kang Paladin | 150 | 490 | 7400 |
 *
 * `(100 + race + class) × 10` gives both exactly, and MMUD-Explorer's own
 * `frmExpCalc` composes its chart number the same way (`ExpTable + 100` for the
 * class, plus the race's) — two independent statements of one formula. The
 * corpus corroborates the base: `captures/115` has a character on a realm where
 * the pair contributes nothing, and its level 2 costs exactly `1000`.
 *
 * Every level after the second is the one below it times a ratio, **floored
 * at each step**: GreaterMUD's `calcExpNeededOld` (`Player.cs:2270`), whose
 * table of pairs starts `40/20`, `44/24` twice, `48/28` twice, then turns to
 * `65/45` at level 14, `75/55` at 18, `50/40` from 19, `23/20` at 27 and
 * `115/100` from 28.
 * Ten values of one Paradigm table and twelve of the other, all exact.
 *
 * And it is not one server's arithmetic. Four more readings from **GreaterMUD**
 * (`orohost`, 2026-08-26 to 08-28) land on the same chain: a Kang Mystic seeded
 * at 2850 is charged 32,842 for level 6 and a Half-Ogre Mystic seeded at 2800
 * is charged 55,309 for level 7 and 40,195,899 for level 29, all exact.
 * `captures/004` (11), `captures/020` (12) and `captures/012` (19) are
 * reproduced by whole percentages of 215, 215 and 225.
 *
 * ## How far up it holds
 *
 * To level 29, the highest price the wire has stated (`todo/81`, 2026-10-10).
 * Until then the chain took `10/5, 11/6, 11/6, 12/7…` as a rule, which parts
 * from the server's table at level 14, and stopped at 13. The server tests
 * each step for overflow and, where it would overflow, rounds to hundreds:
 * GreaterMUD in 64 bits, a stock server in 32 (`captures/087`, level 49, is
 * the 32-bit chain at 170% exactly). So a row is derived only while the
 * 32-bit product fits, where both answer the same.
 *
 * The seed has its own limit, and it is the realm database rather than the
 * arithmetic. `orohost` runs a realm whose class table matches no `.mdb` on
 * this machine — its Warrior and its Priest are priced 15 and 30 below the
 * nearest file, while every race and the Mystic agree — so a derived seed there
 * is wrong for some characters and right for others. That is the case the
 * per-row provenance and the contradiction rule below exist for: the card marks
 * what it worked out, and a row the realm states reseeds the chain from the
 * realm's own price (`experienceSeed`).
 */

/**
 * Where a number came from. Shown on the card, never inferred: the realm's
 * own figure, the chain from the world database's percentage, or the chain
 * from a percentage the realm's own rows gave where the database is wrong.
 */
export type ExperienceSource = 'realm' | 'database' | 'chained';

/** A source this client worked out rather than read off the wire. */
export type WorkedOutSource = Exclude<ExperienceSource, 'realm'>;

/** Whether a row is this client's arithmetic rather than the realm's. */
export function workedOut(source: ExperienceSource): boolean {
  switch (source) {
    case 'realm':
      return false;
    case 'database':
    case 'chained':
      return true;
    default: {
      const never: never = source;
      return never;
    }
  }
}

/** What one level costs, and which half of the client said so. */
export interface ExperienceLevel {
  level: number;
  /** Total experience needed to reach it — a threshold, never an increment. */
  experience: number;
  /**
   * Per **row**, not per table.
   *
   * `exp` prints ten rows at a time and its one-line summary states a single
   * one, so a table is routinely part realm and part derivation, and a label on
   * the whole of it could only be wrong about half its contents. The card marks
   * the derived rows; a reader can see exactly which numbers the realm has
   * confirmed.
   */
  source: ExperienceSource;
}

/** What a character's levels cost, ascending, with no gaps claimed. */
export interface ExperienceTable {
  rows: readonly ExperienceLevel[];
}

/**
 * How many levels of table the realm prints, and this client derives.
 *
 * The realm's own `exp` prints ten rows, from one level below the character's
 * to eight above; a derived table is generated across exactly that window so
 * the two are directly comparable, and so the extrapolation never runs further
 * than the wire is about to check.
 */
export const EXPERIENCE_WINDOW = 10;

/**
 * The highest level `experienceChart` may be trusted to, and it is a claim with
 * a date on it (2026-10-10): the highest price the wire has stated, a
 * Half-Ogre Mystic's level 29 on orohost. MudPlay reads Paradigm's curve as
 * tapering from level 34 (its 3.83.6), which no capture here reaches.
 */
export const EXPERIENCE_CONFIRMED_TO = 29;

/**
 * `calcExpNeededOld`'s `expModTable`, as the multiplier and divisor of each
 * step from level 2 to 27 (`Player.cs:2261`; the first row, level 2, is the
 * seed and never read); `LATE_STEP` from 28 to 55.
 */
const STEPS: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [40, 20],
  [44, 24],
  [44, 24],
  [48, 28],
  [48, 28],
  [52, 32],
  [52, 32],
  [56, 36],
  [56, 36],
  [60, 40],
  [60, 40],
  [65, 45],
  [65, 45],
  [70, 50],
  [70, 50],
  [75, 55],
  [50, 40],
  [50, 40],
  [50, 40],
  [50, 40],
  [50, 40],
  [50, 40],
  [50, 40],
  [50, 40],
  [23, 20]
];
const LATE_STEP: readonly [number, number] = [115, 100];
/** Where a stock server's 32-bit overflow test fires and its chain parts from GreaterMUD's. */
const STOCK_WORD = 0xffffffff;

/**
 * Experience required to reach `level` for a character on `percent`.
 *
 * Chained from level 2 with a floor at every step, because that is what the
 * wire's numbers are: `floor(previous × ratio)`, not `floor(base × ratio^n)`.
 * The two differ by single digits from level 5 up, and the wire is exact. It
 * stops short of `upto` at the first step a stock server would round
 * (`STOCK_WORD`), since past it the two lineages charge different prices.
 */
export function experienceChart(percent: number, upto: number): ExperienceLevel[] {
  const rows: ExperienceLevel[] = [];
  if (!Number.isFinite(percent) || percent <= 0) return rows;
  let value = Math.floor(percent * 10);
  if (upto >= 2) rows.push({ level: 2, experience: value, source: 'database' });
  for (let level = 3; level <= upto; level += 1) {
    const [times, over] = STEPS[level - 2] ?? LATE_STEP;
    if (value * times > STOCK_WORD) break;
    value = Math.floor((value * times) / over);
    rows.push({ level, experience: value, source: 'database' });
  }
  return rows;
}

/** The percentage a derived window is chained from, and where it came from. */
export interface ExperienceSeed {
  percent: number;
  source: WorkedOutSource;
}

/** The chart's figure for `level` on `percent`. */
function chartAt(percent: number, level: number): number | undefined {
  return experienceChart(percent, level).find((row) => row.level === level)?.experience;
}

/**
 * The percentage a derived window is chained from: the world database's while
 * every row the realm stated (to `EXPERIENCE_CONFIRMED_TO`) agrees with it,
 * else the one whole percentage those rows leave, else null.
 *
 * The database is wrong for some characters on orohost (2026-10-04: a Gnome
 * Mage the world file prices at 270% is charged 4,000 for level 3, which is
 * 200%), and a contradicted chain used to leave the table one row long. A
 * level's figure rises strictly with the percentage, so the lowest stated row
 * fixes it, and every other stated row checks it.
 */
export function experienceSeed(
  table: ExperienceTable | null,
  databasePercent: number | null
): ExperienceSeed | null {
  const stated = (table?.rows ?? []).filter(
    (row) => row.source === 'realm' && row.level >= 2 && row.level <= EXPERIENCE_CONFIRMED_TO
  );
  const reproduces = (percent: number): boolean =>
    stated.every((row) => chartAt(percent, row.level) === row.experience);
  if (databasePercent !== null && reproduces(databasePercent)) {
    return { percent: databasePercent, source: 'database' };
  }
  const lowest = stated[0];
  if (lowest === undefined) return null;
  // Level 2 is ten times the percentage and every level after it is more.
  let low = 1;
  let high = Math.max(1, Math.ceil(lowest.experience / 10));
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((chartAt(middle, lowest.level) ?? 0) < lowest.experience) low = middle + 1;
    else high = middle;
  }
  return reproduces(low) ? { percent: low, source: 'chained' } : null;
}

/**
 * The window of a derived table for a character at `level`.
 *
 * Same shape as the realm's own listing: one level below, eight above. Level 1
 * is never a row — it costs nothing and the realm does not print it — and
 * nothing above `EXPERIENCE_CONFIRMED_TO` is a row either, so a character past
 * that gets **null** rather than a short table trailing off mid-window. Half a
 * window would read as the realm's table with rows missing; nothing reads as
 * what it is, and the card asks.
 */
export function derivedExperienceTable(
  percent: number,
  level: number,
  source: WorkedOutSource = 'database'
): ExperienceTable | null {
  if (!Number.isInteger(level) || level < 1) return null;
  const first = Math.max(2, level - 1);
  if (first > EXPERIENCE_CONFIRMED_TO) return null;
  const last = Math.min(level + EXPERIENCE_WINDOW - 2, EXPERIENCE_CONFIRMED_TO);
  const chart = experienceChart(percent, last);
  if (chart.length === 0) return null;
  return { rows: chart.filter((row) => row.level >= first).map((row) => ({ ...row, source })) };
}

/**
 * The table with what the realm has just stated folded in.
 *
 * A realm row wins its level outright. And a realm row that **contradicts** a
 * derived one takes every other derived row with it: the derivation is one
 * chain from one seed, so a single wrong value says the seed or the ladder is
 * wrong, and the rows that still happen to agree are agreeing by luck. What is
 * left is what the realm itself has said, which is always enough to answer the
 * question the card is for.
 */
export function withRealmExperience(
  table: ExperienceTable | null,
  stated: readonly { level: number; experience: number }[]
): ExperienceTable | null {
  const rows = stated.filter((row) => Number.isInteger(row.level) && row.level >= 2);
  if (rows.length === 0) return table;

  const held = new Map<number, ExperienceLevel>();
  for (const row of table?.rows ?? []) held.set(row.level, row);

  const contradicted = rows.some((row) => {
    const before = held.get(row.level);
    return before !== undefined && workedOut(before.source) && before.experience !== row.experience;
  });
  if (contradicted)
    for (const [level, row] of [...held]) if (workedOut(row.source)) held.delete(level);

  for (const row of rows) held.set(row.level, { ...row, source: 'realm' });
  return { rows: [...held.values()].sort((a, b) => a.level - b.level) };
}

/**
 * The table with a freshly derived window folded **under** what the realm said.
 *
 * The obvious alternative — stop deriving the moment any row is the realm's —
 * was what this did, and it is wrong on the realm this client defaults to.
 * GreaterMUD's `exp` prints no table, so its one realm row is the summary
 * line's; freezing there left a chart of a single row for the session, which is
 * the readout this whole file exists to replace.
 *
 * So the two are merged, and the merge is self-checking rather than stateful:
 *
 * - **A derived row that contradicts one the realm has stated falsifies the
 *   chain**, and nothing is added — not this time and not on any later block,
 *   because the contradicting realm row is still there to refuse it. That is
 *   the freeze, kept, without a flag to remember it by.
 * - **A derived row that contradicts an earlier derived one is a new seed** — a
 *   character rerolled onto another race or class — and replaces every row the
 *   old chain worked out.
 * - **A realm row is never overwritten.** Derived rows fill the levels the wire
 *   has not spoken about, and only those.
 */
export function withDerivedExperience(
  table: ExperienceTable | null,
  derived: ExperienceTable
): ExperienceTable | null {
  if (derived.rows.length === 0) return table;

  const held = new Map<number, ExperienceLevel>();
  for (const row of table?.rows ?? []) held.set(row.level, row);

  for (const row of derived.rows) {
    const before = held.get(row.level);
    if (before?.source === 'realm' && before.experience !== row.experience) return table;
  }

  const reseeded = derived.rows.some((row) => {
    const before = held.get(row.level);
    return before !== undefined && workedOut(before.source) && before.experience !== row.experience;
  });
  if (reseeded) {
    for (const [level, row] of [...held]) if (workedOut(row.source)) held.delete(level);
  }

  let added = false;
  for (const row of derived.rows) {
    if (held.has(row.level)) continue;
    held.set(row.level, row);
    added = true;
  }
  if (!added && !reseeded) return table;
  return { rows: [...held.values()].sort((a, b) => a.level - b.level) };
}

/**
 * Where this character actually stands.
 *
 * `level` is what the realm has granted; `earned` is the highest level the
 * experience already pays for, and the two differ for as long as somebody puts
 * off a trip to the guild. `next` is the first level not yet paid for, which is
 * the level the experience being made is actually going towards.
 *
 * Null for anything the table cannot answer — this is a readout, and an
 * invented number here reads as a level somebody has not got.
 */
export interface ExperienceStanding {
  /** The level the realm has granted, from the status line or the sheet. */
  level: number;
  /** The highest level this much experience has paid for. Never below `level`. */
  earned: number;
  /** The first level not yet paid for, or null past the end of the table. */
  next: number | null;
  /** Experience still owed for `next`, or null where `next` is. */
  needed: number | null;
  /** Whether experience is already being made towards a level beyond the next. */
  ahead: boolean;
  /**
   * Where the row that priced `next` came from, so a readout can say.
   *
   * Carried rather than left to the caller because the caller cannot work it
   * out: it has a number and no way back to the row. A figure this client
   * derived, drawn beside figures the server sent, is the thing the per-row
   * provenance exists to prevent — and the two cards that draw this are the
   * ones a player actually reads.
   */
  nextSource: ExperienceSource | null;
  /** Where the row that established `earned` came from. `null` when it is `level`. */
  earnedSource: ExperienceSource | null;
}

export interface ExperienceOwed {
  value: number | null;
  derived: boolean;
}

/**
 * What is still owed for the next level, and whether the client worked it out.
 *
 * **The realm's own figure wins wherever it answers the same question**, which
 * is whenever the character is not ahead of its level: `Exp needed for next
 * level` is the server's arithmetic, it is restated on every `exp`, and on a
 * realm whose prompt carries `Need=` it is restated several times a second.
 * Preferring a derived number over that inverts the rule that where the wire
 * and this client's reading disagree, the wire wins — and the case is not
 * hypothetical: `orohost` prices two of its classes differently from every
 * realm database on this machine, so the derived seed there is wrong for some
 * characters and the wire is right for all of them.
 *
 * The table is used for the case the realm's figure cannot answer — a character
 * standing on experience it has not trained for, where `Exp needed for next
 * level` is `0` and the level actually being earned towards is further up — and
 * what comes back then is marked.
 *
 * Read through `experienceOf`.
 */
export function experienceOwed(
  stated: number | null,
  standing: ExperienceStanding | null
): ExperienceOwed {
  if (standing === null) return { value: stated, derived: false };
  if (!standing.ahead && stated !== null) return { value: stated, derived: false };
  return {
    value: standing.needed,
    derived: standing.nextSource !== null && workedOut(standing.nextSource)
  };
}

/**
 * What `Exp needed for next level` would say at `level`: the realm's own row
 * for the level above, less what is held, at least 0. Null where the realm has
 * not stated that row, since a derived row can be wrong (orohost's class rates
 * are not gmud.zip's) and a wrong 0 sends the character to a trainer.
 */
export function neededAt(
  level: number,
  exp: number | null,
  table: ExperienceTable | null
): number | null {
  const next = table?.rows.find((row) => row.level === level + 1);
  if (exp === null || next === undefined || workedOut(next.source)) return null;
  return Math.max(0, next.experience - exp);
}

/** What the realm has said about this character's experience, as `Progress` holds it. */
export interface ExperienceProgress {
  level: number | null;
  exp: number | null;
  expNeeded: number | null;
  expTable: ExperienceTable | null;
}

/**
 * Where a character stands and what it still owes, as the Vitals card, the
 * Combat Stats card and `@level` all read it.
 *
 * `Exp needed for next level` reads 0 for a character that has not been to a
 * guild in a while, and `Will level in` under it then read `0:00:00`, telling
 * somebody they are already there when what they are earning is levels further
 * up. The table corrects it; see `experienceOwed`.
 */
export function experienceOf(facts: ExperienceProgress): {
  standing: ExperienceStanding | null;
  owed: ExperienceOwed;
} {
  const standing = experienceStanding(facts.level, facts.exp, facts.expTable);
  return { standing, owed: experienceOwed(facts.expNeeded, standing) };
}

/**
 * How far through the level held the character is, 0 to 1: the game view's
 * bar and the phone's read the same figure. Null where the table prices
 * neither end of the level, never 0.
 */
export function levelShare(facts: ExperienceProgress): number | null {
  const { standing } = experienceOf(facts);
  const row = (level: number | null) =>
    level === null ? undefined : facts.expTable?.rows.find((one) => one.level === level);
  const from = row(standing?.level ?? null)?.experience ?? null;
  const to = row(standing?.next ?? null)?.experience ?? null;
  if (facts.exp === null || from === null || to === null || to <= from) return null;
  return Math.max(0, Math.min(1, (facts.exp - from) / (to - from)));
}

/**
 * Whether the next level is paid for and no row prices a level above what is
 * held. `exp` states only the next level's price, so past it the cards have
 * nothing to count down to until `? exp` prints the levels after (rayzor,
 * 2026-11-27: level 28 with 29 paid for read `Exp. needed —` for nine hours).
 */
export function pricedLevelsPaid(facts: ExperienceProgress): boolean {
  if (facts.level === null || facts.exp === null) return false;
  const { standing } = experienceOf(facts);
  const paid = facts.expNeeded === 0 || standing?.ahead === true;
  return paid && (standing?.next ?? null) === null;
}

/**
 * The experience the level held began at: its own row, 0 at level 1, null
 * where the table has no row for it. The level meter measures from here, and
 * `exp` never states it, only the price of the level above.
 */
export function levelBase(level: number, table: ExperienceTable | null): number | null {
  const row = table?.rows.find((entry) => entry.level === level);
  return row?.experience ?? (level <= 1 ? 0 : null);
}

/**
 * Whether no row says where the level held began. The table is not kept
 * between sessions, so a character that connected part-way through a level
 * had the next level's price and nothing to measure from: no level meter
 * until it levelled (Festus, level 59 on Paradigm, OCI
 * `2026-12-04_02-20-20_festus.log`).
 */
export function levelUnpriced(facts: ExperienceProgress): boolean {
  return facts.level !== null && levelBase(facts.level, facts.expTable) === null;
}

export function experienceStanding(
  level: number | null,
  exp: number | null,
  table: ExperienceTable | null
): ExperienceStanding | null {
  if (level === null || exp === null || table === null || table.rows.length === 0) return null;

  let earned = level;
  let earnedSource: ExperienceSource | null = null;
  for (const row of table.rows) {
    if (row.level > earned && exp >= row.experience) {
      earned = row.level;
      earnedSource = row.source;
    }
  }
  /*
   * The next level is the first one the table prices above what is held. A
   * table whose window has been outrun says nothing rather than guessing at the
   * row past its end.
   */
  const next = table.rows.find((row) => row.experience > exp);
  return {
    level,
    earned,
    next: next?.level ?? null,
    needed: next === undefined ? null : next.experience - exp,
    ahead: earned > level,
    nextSource: next?.source ?? null,
    earnedSource
  };
}
