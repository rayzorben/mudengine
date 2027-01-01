import { mobKey } from './world';

/**
 * One fight, written down so a later version of this client can be argued with.
 *
 * Nothing reads these yet, and that is the point of writing them: every
 * question worth asking about how a character fights — *is this monster worth
 * the time at this level, does the opener earn its round, does the armour I
 * bought change anything* — needs a record that predates the question. A client
 * that starts collecting on the day somebody asks has to wait a month for an
 * answer.
 *
 * ## What is in a record, and why each thing is
 *
 * **Everything that could plausibly change the outcome**, because the whole
 * value is in being able to hold something constant later. The monster and what
 * it took to kill it are the measurement; the character's level, class, race,
 * maxima and what it had *on* are the conditions the measurement was taken
 * under, and a damage figure without them cannot be compared with anything.
 *
 * **And nothing that is not a fact.** No verdict, no efficiency score, no
 * "was this worth it". Those are the questions, and a record that answered them
 * would be a record that had already decided what to ask.
 *
 * ## Two properties it has to have
 *
 * - **Append-only, one line each.** A fight ends and its line is written; no
 *   record is ever revised. That is what makes the file safe to read while the
 *   client is running and safe to lose the tail of.
 * - **Compressed, and still appendable.** `gzip` members concatenate — a file
 *   of many independent members is one valid gzip stream, and every tool reads
 *   it whole. So each flush appends its own member rather than rewriting the
 *   file, and a crash costs the last flush rather than the file.
 *
 * Dependency-free, like everything in `shared/`: the tracker produces these in
 * main and nothing about the shape may need a file handle to describe.
 */

/** What a character had on when the fight happened. */
export interface FightGear {
  /** The item's name as the listing spelled it. */
  name: string;
  /** The slot, when a listing has ever named one. */
  slot: string | null;
}

/** Worn and wielded only: what is merely in the pack changes nothing about a fight but its weight. */
export function wornGear(
  items: ReadonlyArray<{ name: string; slot: string | null; equipped: boolean }>
): FightGear[] {
  return items
    .filter((item) => item.equipped)
    .map((item) => ({ name: item.name, slot: item.slot }));
}

/** One attacker's swings at one monster: what the sentence frames tell apart. */
export interface Strikes {
  hits: number;
  /** Of `hits`, `critically`. */
  crits: number;
  /** Of `hits`, `surprise`. */
  backstabs: number;
  misses: number;
  /** The biggest single blow, or null before one landed. */
  most: number | null;
}

export const NO_STRIKES: Strikes = { hits: 0, crits: 0, backstabs: 0, misses: 0, most: null };

/** One fight, as it ended. */
export interface FightRecord {
  /** Epoch ms of the last blow. */
  at: number;
  /** How long the fight ran, in ms, or null when only one blow was seen. */
  ms: number | null;

  /* --------------------------------------------------------- the monster */
  /**
   * The `mobKey` spelling, which is what the lore and the realm are keyed by.
   *
   * As the server printed it, **modifier and all**: `tall kobold thief` and
   * `nasty kobold thief` are two records, not one. That is deliberate — the
   * modifier is realm data (`MobNameModifierType`) and may well be the thing
   * being measured. Grouping them is a later reader's decision, and it has the
   * same rule available that `classifyOccupant` uses: try the exact name, then
   * progressively shorter ones, least stripping first.
   */
  mob: string;
  /** Whether it died, as far as the death suspicion could tell. */
  killed: boolean;
  /**
   * What said so: the monster's own death sentence, the experience line
   * standing in for one, or a blow for its whole health where neither is printed. A kill read off a proxy is weaker evidence than one
   * the room announced, and a reader deciding what to learn from should be
   * able to tell them apart. Absent on a record written before this existed,
   * and on a fight nothing died in.
   */
  killedBy?: 'sentence' | 'experience' | 'blow';
  /** Damage this character dealt. */
  mine: number;
  /** Damage anybody else dealt, which is a different fight. */
  others: number;
  /**
   * Of `others`, what each player the sentence named dealt, by name in lower
   * case (todo 152): how a party member's damage a round is measured. Kept
   * on disk with the fight, though only this session's are folded. Absent
   * where nobody named struck it.
   */
  struckBy?: Record<string, number>;
  /**
   * How each attacker's swings went, this character's included under its own
   * name, by name in lower case (todo 20261020-1654-01). The damage stays in
   * `mine` and `struckBy`. Absent where nobody named swung at it.
   */
  strikes?: Record<string, Strikes>;
  /** Who landed the last blow on a monster that died, in lower case. Absent where it lived. */
  killingBlow?: string;
  /** The party at the end of the fight, this character excluded, as the server spells them. Absent with no party. */
  party?: string[];
  /** Blows exchanged, both ways, as the classifier counted them. */
  blows: number;
  /** The last wound word a `look` reported, when one ever did. */
  wound: string | null;
  /**
   * Whether the first blow this client saw was its own.
   *
   * The same flag the health estimator refuses to learn from a kill without,
   * and it matters here for the same reason: a fight joined halfway is not a
   * measurement of anything.
   */
  opened: boolean;
  /**
   * Present when the monster followed the character into another room mid-fight
   * (todo 20261018-1314-02): one of that name walking in from the way back
   * within `parse.followMs`, which a wanderer of the same name would also be.
   */
  followed?: true;

  /* ------------------------------------------------- the character, then */
  name: string | null;
  race: string | null;
  className: string | null;
  level: number | null;
  hp: number | null;
  hpMax: number | null;
  mana: number | null;
  manaMax: number | null;
  /**
   * Two skills off the stat sheet that decide how big a blow is.
   *
   * A Mystic's damage turns on martial arts and how much of a spell lands turns
   * on magic resistance, so a damage figure recorded without them cannot be
   * compared with the same character a hundred levels of training later — which
   * is the comparison this file exists to make possible. Null until a sheet has
   * stated them, like every other condition here.
   */
  martialArts: number | null;
  magicRes: number | null;
  /** How the realm ranked this character, from its own row in a `who`. */
  alignment: string | null;
  /** What it weighed, which is what decides whether it could act. */
  encumbrance: number | null;
  encumbranceMax: number | null;
  /** Worn and wielded only. What is merely in the pack changes nothing. */
  gear: FightGear[];

  /* -------------------------------------------------------- and where */
  /** `map/room` when the client knew, which it usually does. */
  room: string | null;
  roomName: string | null;
  /** How many other monsters were in the room. A fight of one is not a fight of three. */
  others_here: number;
}

/**
 * Where fights are written for a character.
 *
 * An interface rather than the writer, for the reason every other store here is
 * one: `CharacterTracker` is the parse path and may not acquire a file handle.
 * It reports; whoever wired it up decides where that goes.
 */
export interface FightSink {
  record(fight: FightRecord): void;
}

/** The one that writes nothing, for a session with nowhere to write. */
export const NO_FIGHTS: FightSink = { record: () => {} };

/**
 * `sink` with `also` told of every fight it records. The recap rides on the
 * record whether or not `logging.fights` keeps it.
 */
export function alsoTold(sink: FightSink, also: (fight: FightRecord) => void): FightSink {
  return {
    record: (fight) => {
      sink.record(fight);
      also(fight);
    }
  };
}

/**
 * What the record says about one monster, added up — and nothing that is not
 * a fact. Fights, kills, the damage this character dealt on average, the blows
 * a fight took, how long one ran. No verdict: whether that is "worth it" is
 * the question, and a summary that answered it would have decided what to ask.
 *
 * Null means *no fights*, not zero of everything; `meanMs` is null when no
 * fight had a measured duration.
 */
export interface FightSummary {
  fights: number;
  kills: number;
  /** Damage this character dealt, averaged over the fights. */
  meanMine: number;
  /** Blows a fight took, averaged. */
  meanBlows: number;
  /** How long a fight ran, averaged over the ones that were timed; null when none was. */
  meanMs: number | null;
  /** How many this character opened rather than joined. */
  opened: number;
  /** How many it followed the character into another room. */
  followed: number;
  /** Epoch ms of the latest fight. */
  latest: number;
  /** Epoch ms of the latest kill's last blow, which its regen time counts from; null when none was killed. */
  latestKill: number | null;
}

/**
 * What a printed monster name *is*: the first name on its ladder that the realm
 * table knows, or the printed name itself where the table knows none of them.
 *
 * Passed in rather than computed here because it needs the realm table, and
 * this module is dependency-free. `WorldGraph.mobAsPrinted` is the intended
 * implementation. **First hit, not any hit**: `mobNameCandidates` is an order
 * whose safety comes from the caller stopping at the first name the realm has
 * — `giant rat king` resolves to itself where the realm has it, and only to
 * `giant rat` where it does not — and a reader that took any rung of the
 * ladder would fold a rat king's fifty fights into the rat's two.
 */
export type MobResolver = (printed: string) => string;

/** The resolver for a client with no realm table: a name is itself. */
export const AS_PRINTED: MobResolver = (printed) => printed;

/**
 * The sums a summary is made of, per printed name.
 *
 * A record is read once and asked about many times, so what is kept is the
 * fold rather than the fights: a fight adds into its name's sums as it
 * happens, and a question is answered by adding up the names that resolve to
 * the monster asked about. Nothing here is lost against `summarizeFights`
 * over the records — every figure in a `FightSummary` is a sum, a count or a
 * maximum.
 */
export interface FightFold {
  fights: number;
  kills: number;
  mine: number;
  blows: number;
  /** Fights that ran long enough to time, and their total. */
  timed: number;
  ms: number;
  opened: number;
  followed: number;
  latest: number;
  /** The latest kill's last blow, or 0 for none: a fold is saved as JSON, which holds no infinity. */
  latestKill: number;
}

export type FightFolds = Map<string, FightFold>;

/**
 * Which `foldFight` made a saved fold. A fold saved beside a closed segment
 * of the fight log is read only when it carries this number, and refolded
 * from the fights otherwise, so a change to the function or to `FightFold`
 * raises it (`fights.test.ts` fails until it does). A record field the
 * function starts reading also goes into `isFoldable`
 * (`session/fightSegments.ts`). 4 dropped the per-level sums of what the
 * character dealt, which the hunting survey read until 2026-11-28. 5 added
 * `latestKill`.
 */
export const FOLD_VERSION = 5;

/** Adds every name's sums in `from` into `into`. */
export function mergeFolds(into: FightFolds, from: ReadonlyMap<string, FightFold>): void {
  mergeInto(into, from, FOLD_FIELDS);
}

/** How two folds of one name combine, field by field: every field of `FightFold` is here. */
export const FOLD_FIELDS: Readonly<Record<keyof FightFold, Combine>> = {
  fights: 'sum',
  kills: 'sum',
  mine: 'sum',
  blows: 'sum',
  timed: 'sum',
  ms: 'sum',
  opened: 'sum',
  followed: 'sum',
  latest: 'max',
  latestKill: 'max'
};

/** Whether a figure adds up across folds or keeps the larger. */
export type Combine = 'sum' | 'max';

function mergeInto<K, T extends { [P in keyof T]: number }>(
  into: Map<K, T>,
  from: ReadonlyMap<K, T>,
  fields: Readonly<Record<keyof T, Combine>>
): void {
  for (const [key, figures] of from) addInto(into, key, figures, fields);
}

function addInto<K, T extends { [P in keyof T]: number }>(
  into: Map<K, T>,
  key: K,
  figures: T,
  fields: Readonly<Record<keyof T, Combine>>
): void {
  const sum = into.get(key);
  if (sum === undefined) {
    into.set(key, { ...figures });
    return;
  }
  for (const field of Object.keys(fields) as Array<keyof T>) {
    const held: number = sum[field];
    const value: number = figures[field];
    sum[field] = (fields[field] === 'sum' ? held + value : Math.max(held, value)) as T[keyof T];
  }
}

/** Adds one fight into the folds, under the name the server printed. */
export function foldFight(into: FightFolds, record: FightRecord): void {
  const fold = into.get(record.mob) ?? {
    fights: 0,
    kills: 0,
    mine: 0,
    blows: 0,
    timed: 0,
    ms: 0,
    opened: 0,
    followed: 0,
    latest: -Infinity,
    latestKill: 0
  };
  fold.fights += 1;
  if (record.killed) {
    fold.kills += 1;
    fold.latestKill = Math.max(fold.latestKill, record.at);
  }
  fold.mine += record.mine;
  fold.blows += record.blows;
  if (record.ms !== null) {
    fold.timed += 1;
    fold.ms += record.ms;
  }
  if (record.opened) fold.opened += 1;
  if (record.followed === true) fold.followed += 1;
  if (record.at > fold.latest) fold.latest = record.at;
  into.set(record.mob, fold);
}

/** What several folds say about one monster, or null when none names it. */
export function summarizeFolds(
  folds: ReadonlyArray<ReadonlyMap<string, FightFold>>,
  name: string,
  resolve: MobResolver = AS_PRINTED
): FightSummary | null {
  return summarizeFoldsOf(folds, [name], resolve).get(name) ?? null;
}

/**
 * What several folds say about each of several monsters; a name none of them
 * names is left out. Records are keyed by the name the server printed,
 * modifier and all (`small elite guardsman`), and a card asks by the table's
 * bare name, so a record counts when its printed name *resolves* to the same
 * realm monster as the asked one. `small giant rat` and `large giant rat`
 * fold onto `giant rat`; `giant rat king` does not, because the realm names it.
 *
 * `resolve` is asked once per printed name, however many monsters are asked
 * about: the folds are added up under the monster each name resolves to, then
 * each asked name is one lookup. The boss clock asks every boss in the realm
 * every pass, and resolving the record once per boss held main for three
 * seconds in every fifteen across eight characters (OCI stalls, 2026-12-14).
 */
export function summarizeFoldsOf(
  folds: ReadonlyArray<ReadonlyMap<string, FightFold>>,
  names: readonly string[],
  resolve: MobResolver = AS_PRINTED
): Map<string, FightSummary> {
  const byMonster: FightFolds = new Map();
  for (const table of folds) {
    for (const [mob, fold] of table) addInto(byMonster, resolve(mob), fold, FOLD_FIELDS);
  }
  const out = new Map<string, FightSummary>();
  for (const name of names) {
    const wanted = mobKey(name);
    if (wanted.length === 0) continue;
    const fold = byMonster.get(resolve(wanted));
    if (fold === undefined || fold.fights === 0) continue;
    out.set(name, {
      fights: fold.fights,
      kills: fold.kills,
      meanMine: fold.mine / fold.fights,
      meanBlows: fold.blows / fold.fights,
      meanMs: fold.timed === 0 ? null : fold.ms / fold.timed,
      opened: fold.opened,
      followed: fold.followed,
      latest: fold.latest,
      latestKill: fold.latestKill > 0 ? fold.latestKill : null
    });
  }
  return out;
}

/** The same answer read straight off the records, for a caller holding them. */
export function summarizeFights(
  records: readonly FightRecord[],
  name: string,
  resolve: MobResolver = AS_PRINTED
): FightSummary | null {
  const folds: FightFolds = new Map();
  for (const record of records) foldFight(folds, record);
  return summarizeFolds([folds], name, resolve);
}
