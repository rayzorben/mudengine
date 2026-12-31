import type { Block } from './blocks';
import { argumentOf, commandOf, GREATERMUD_ONLY } from './commands';

/**
 * Which formula family a realm belongs to, and where that was read from.
 *
 * **A seam, not a feature** (docs/mudplay/03-the-realms-formula-family.md).
 * Two lineages ship in this client — GreaterMUD, whose server source is on
 * this machine, and the MajorMUD lineage Paradigm's six realms descend from —
 * and they disagree on CP cost caps, regeneration divisors, the experience
 * curve's modifier tables and most of the combat arithmetic. Anything computed
 * without this branch is silently wrong on one of the two realms this client
 * already ships, and silently is the operative word: a hit chance eight per
 * cent out produces no error, just a target choice that costs a character.
 *
 * This module is the vocabulary alone. It holds no arithmetic and never will —
 * the calculators take a family as a *parameter*, because this client runs
 * several characters in one process and an ambient global for the family is a
 * defect waiting for a second tab.
 *
 * ## Two families are in play at once, legitimately
 *
 * The data says what exists; the server says how the arithmetic runs, and they
 * are **not required to agree**. The shipped configuration was the proof for
 * two days: the shipped world was built from a Paradigm database
 * (`mdb/pmud.zip`) and `DEFAULT_REALM_NAME` pointed a new character at a
 * GreaterMUD server, so a client straight out of the box disagreed with
 * itself. That default went back to Paradigm on 2026-09-05 and the two halves
 * now agree out of the box — which changes nothing here, because a player who
 * names their own realm's database is one `database:` key away from the same
 * split, and that is the ordinary case rather than the exotic one.
 *
 * So this is two fields — `RealmFamilies.data` and `RealmFamilies.server` — and
 * a disagreement between them is reported rather than resolved. Picking a
 * winner would be exactly the confidently wrong answer the project refuses; the
 * player is the only one who can say which half of their setup is the mistake,
 * and there are setups where neither is.
 *
 * ## Where a family cannot be read, it is `null`
 *
 * Never a fallback to the other family's arithmetic. GreaterMUD has the
 * server's own source behind it and the MajorMUD lineage has captures and the
 * fight log and no source at all, so the two will honestly answer different
 * amounts for a while. That asymmetry is correct.
 */
export type RealmFamily = 'greatermud' | 'majormud';

/**
 * The runtime half of the union.
 *
 * The standing closed-union rule: the type and the list that validates against
 * it move together, and `__tests__/realm.test.ts` reads **both** out of this
 * file's own source and asserts they are the same set. A family in one and not
 * the other type-checks, then fails to load, and the only symptom is
 * arithmetic that quietly never branches.
 */
export const REALM_FAMILIES: readonly RealmFamily[] = ['greatermud', 'majormud'];

/**
 * How each family is written when it is shown.
 *
 * In code rather than in `locales/ui.en.yaml`, per the standing exemption for
 * closed-union vocabulary rendered as itself: these are the realms' own names
 * and there is no translation of them.
 *
 * Deliberately **not** MudPlay's words. Its `RealmType` calls the two `Stock`
 * and `ParaMud`, which name one distribution of one lineage rather than the
 * lineage; `docs/terminology.md`'s authority ladder puts the realm's own word
 * first, and the realms call themselves these.
 */
export const REALM_FAMILY_LABEL: Record<RealmFamily, string> = {
  greatermud: 'GreaterMUD',
  majormud: 'MajorMUD'
};

/** Parse, do not validate: anything else is `null` rather than a cast. */
export function asRealmFamily(value: unknown): RealmFamily | null {
  if (typeof value !== 'string') return null;
  const found = REALM_FAMILIES.find((family) => family === value);
  return found ?? null;
}

/**
 * The realm database's own account of itself — the `Info` table, whole.
 *
 * One row of seven columns that `buildRealm.ts` never opened until format 21.
 * It is carried in full rather than reduced to the family bit, because
 * **provenance is part of the answer**: a derived number has to be able to say
 * which build of which database it came from, and a record that names its own
 * build is what makes *how does it know that* answerable at all.
 *
 * Every field is nullable and null means the column was absent or empty — a
 * realm file is untrusted input and a derivative may carry none of this.
 */
export interface RealmBuild {
  /** `NMR Version` — the editor that wrote the file. `v1.8.2` on the shipped realm. */
  nmr: string | null;
  /** `Dat File Version` — the data set's own version. `v1.11p` on the shipped realm. */
  data: string | null;
  /** `Date` and `Time`, as the file states them. Not parsed: formats vary and nothing needs a clock. */
  date: string | null;
  time: string | null;
  /**
   * `Custom` — what the distribution calls itself. `Gmud 1.6 Final` on the
   * shipped realm, and **the column the family is read from**.
   */
  custom: string | null;
  /**
   * `Legit` — recorded, never branched on.
   *
   * MudPlay reads `Legit == 2` as GreaterMUD. The shipped GreaterMUD database
   * says `0`, and `Legit` appears nowhere in the GreaterMUD server source — not
   * in the module and not in the data project — so it is an export flag of the
   * tool that writes the `.mdb` and cannot be checked against the server at
   * all. Kept because it is part of the record and because the next person to
   * read MudPlay's source will otherwise re-derive this; read by nothing.
   */
  legit: number | null;
  /** `UpdateURL`. Shown, never fetched. */
  updateUrl: string | null;
}

/** True when the row said nothing at all, so the record is not worth carrying. */
export function isEmptyBuild(build: RealmBuild): boolean {
  return (
    build.nmr === null &&
    build.data === null &&
    build.date === null &&
    build.time === null &&
    build.custom === null &&
    build.legit === null &&
    build.updateUrl === null
  );
}

/**
 * The `Info` record read back off a realm header.
 *
 * Parsed, not cast. The header is a file on the player's disk — theirs to hand
 * edit, and written by whichever build of this client converted their database
 * — so every field is taken only when it is the right shape and dropped
 * otherwise. A record that turns out to say nothing reads as `null`, so a
 * consumer's one check is for absence rather than for absence *or* seven
 * nulls.
 */
export function readRealmBuild(value: unknown): RealmBuild | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const word = (key: string): string | null => {
    const held = record[key];
    if (typeof held !== 'string') return null;
    const trimmed = held.trim();
    return trimmed.length === 0 ? null : trimmed;
  };
  const legit = record['legit'];
  const build: RealmBuild = {
    nmr: word('nmr'),
    data: word('data'),
    date: word('date'),
    time: word('time'),
    custom: word('custom'),
    legit: typeof legit === 'number' && Number.isFinite(legit) ? legit : null,
    updateUrl: word('updateUrl')
  };
  return isEmptyBuild(build) ? null : build;
}

/**
 * The family the database states, from `Custom`.
 *
 * `Custom` and not `Legit`, for the reason recorded on that field. A
 * distribution that names neither lineage gets `null`: this client does not
 * have a *my realm is GreaterMUD* checkbox and it does not have a guess
 * either, and a wrong family is worse than no family because everything
 * downstream of it would still answer.
 *
 * **`Default` is the stock data set naming itself.** MajorMUD Explorer's export
 * of the unmodified v1.11p data — `mdb/majormud-v1.11p.zip`, the world the
 * client ships for MajorMUD realms — states `Custom: Default`, `Dat File
 * Version: v1.11p`, `Legit: 1` (read 2026-09-07). Matched whole: it is the one
 * word the stock distribution uses, and a derivative that edits the file
 * renames it.
 */
export function familyOfBuild(build: RealmBuild | null): RealmFamily | null {
  const custom = build?.custom?.trim().toLowerCase() ?? '';
  if (custom.length === 0) return null;
  if (/\bg-?mud\b|greater\s*mud/.test(custom)) return 'greatermud';
  if (/\bp-?mud\b|paradigm|paramud|major\s*mud/.test(custom)) return 'majormud';
  if (custom === 'default') return 'majormud';
  return null;
}

/**
 * What told the client the server's family. Carried with the answer, because
 * an answer with no provenance is indistinguishable from a guess.
 */
export type FamilyTell =
  /** The realm's menu prompt read `[MAJORMUD]:`. */
  | 'menu-prompt'
  /** `exp` printed a table of level costs. GreaterMUD's prints none. */
  | 'experience-table'
  /** `rm` answered with coordinates, so this server has the word. */
  | 'locate-answered'
  /**
   * A command only GreaterMUD has was said out loud in the room, so this
   * server does not have it.
   */
  | 'gmud-command-spoken'
  /**
   * A command only GreaterMUD has came back `Your command had no effect.`,
   * which is how the MajorMUD lineage refuses a word it does not have.
   */
  | 'gmud-command-refused';

export interface FamilyReading {
  family: RealmFamily;
  tell: FamilyTell;
}

/**
 * The server's family, from a block the client was already going to read.
 *
 * **Four positive tells and no negative ones.** Each says *this family*, and
 * absence says nothing — which is why it is written this way rather than as a
 * count of tables seen. An `exp` summary arriving with no table yet is not
 * evidence of GreaterMUD, it is evidence of nothing having arrived; a fold
 * that treated it as a tell would answer confidently on the first prompt of
 * every session.
 *
 * - **The `[MAJORMUD]:` menu prompt ⇒ MajorMUD.** Every host that printed it
 *   is a Worldgroup module (bearfather, themajorbbs, omniversebbs, all
 *   majorMUD v1.11p-WG3NT on the wire). GreaterMUD prints `Welcome to the
 *   official Paradigm server!` and `[PARADIGM]:` (paramud.mudinfo.net, and
 *   orohost in all 259 sessions `worldOfRealm` counts), so `[PARADIGM]:` says
 *   nothing about the server. It comes first because the
 *   `rm` tell below is not GreaterMUD's alone: omniversebbs.com runs the
 *   MajorMUD Plus extensions, whose `rm` prints `Location:      1,297` too,
 *   and the session was priced as GreaterMUD from its first command
 *   (session log 2026-11-05_04-12-45_yang, 2026-11-04 server time).
 * - **`user-experience-table` answering `exp` ⇒ MajorMUD.** `exp` on
 *   GreaterMUD answers with the summary line alone: zero tables across every
 *   recorded `orohost` session against three in one Paradigm session
 *   (`shared/experience.ts`). `? exp` prints the same table on `orohost`
 *   (wire, 2026-10-04), so the table answering anything else says nothing.
 * - **`user-profile` carrying `Location:` ⇒ GreaterMUD.** The `map,room` pair
 *   is `rm`'s answer. `Recent Deaths:` matches the same block type and is
 *   *not* a tell — it is `pro`'s heading, which is why the groups are tested
 *   rather than the type.
 *
 *   That distinction turned out to be load-bearing rather than fastidious.
 *   This comment used to add *"and MajorMUD has neither `rm` nor `pro`"*, read
 *   out of docs/game-behaviour.md; measured on `bbs.bearfather.net`
 *   2026-09-05, **MajorMUD answers `pro` in full** — sixteen lines of the
 *   character's own preferences — and simply puts no `Location:` in it.
 *   Testing the type would have read that as GreaterMUD; testing the groups
 *   reads it as nothing, which is right.
 * - **A GreaterMUD-only command refused ⇒ MajorMUD**, in **two** shapes,
 *   because the two lineages refuse a word they do not have differently and
 *   this client believed for a while that they did it the same way.
 *
 *   `Your command had no effect.` (`command-no-effect`) is what the MajorMUD
 *   lineage answers, measured on `bbs.bearfather.net` 2026-09-05 (majorMUD
 *   v1.11p-WG3NT): `rm` at the prompt, that sentence back, twice, privately.
 *   The sentence **names nothing**, so the command comes from the status
 *   line's own echo — `SessionManager.answering`, the slot
 *   `Recovery.noteNoEffect` already reads — and is passed in.
 *
 *   `You say "rm"` (`command-not-understood`) is the *GreaterMUD* family's
 *   answer, measured on `orohost` (`exits`, `time`, `stats`, `gold` all came
 *   back as speech). docs/game-behaviour.md read that behaviour onto MajorMUD
 *   and it was wrong: a reading is not a capture. It is kept as a tell because
 *   it still says something true — a server that does not have `rm` is not
 *   GreaterMUD, whatever it does about it — but it is no longer the shape this
 *   is expected to arrive in.
 *
 *   **Resolved through `commandOf`, never compared as text.** `rm`, `roo` and
 *   `room` are one command to the server and would be three strings here, and
 *   a word the table does not have at all — `go manhole`, a typo — says
 *   nothing about the lineage: a text exit is room data, so it is missing from
 *   *every* realm's command table by construction.
 *
 *   **And only a `GREATERMUD_ONLY` word.** `Your command had no effect.` is
 *   also what a realm answers a word it *does* have that did nothing — `med`
 *   for a class with no mana, measured — so it is a tell about the lineage
 *   only for a command whose absence is the thing that separates them.
 *
 * None costs a command the client does not already send for its own sake.
 */
export function familyToldBy(block: Block, answering: string | null = null): FamilyReading | null {
  // Printed at the menu, so it lands before the entry batch's `rm` and the first tell wins.
  if (block.type === 'prompt-menu') {
    return block.groups['realm']?.toUpperCase() === 'MAJORMUD'
      ? { family: 'majormud', tell: 'menu-prompt' }
      : null;
  }
  // `? exp` prints the table on orohost too (2026-10-04): only a plain `exp` answered with one tells.
  if (block.type === 'user-experience-table') {
    return commandOf(answering ?? '') === 'Experience'
      ? { family: 'majormud', tell: 'experience-table' }
      : null;
  }
  if (block.type === 'user-profile' && block.groups['room'] !== undefined) {
    return { family: 'greatermud', tell: 'locate-answered' };
  }
  if (block.type === 'command-not-understood') {
    const spoken = commandOf(block.groups['message'] ?? '');
    if (spoken !== null && GREATERMUD_ONLY.has(spoken)) {
      return { family: 'majormud', tell: 'gmud-command-spoken' };
    }
  }
  if (block.type === 'command-no-effect') {
    // With an argument it is the argument that did nothing: `abil 999` (`Vocabulary`).
    const refused = argumentOf(answering ?? '') === '' ? commandOf(answering ?? '') : null;
    if (refused !== null && GREATERMUD_ONLY.has(refused)) {
      return { family: 'majormud', tell: 'gmud-command-refused' };
    }
  }
  return null;
}

/**
 * The two families a session is running against.
 *
 * Kept as a pair rather than reconciled. `null` on either side is *unknown*,
 * and unknown never disagrees with anything.
 */
export interface RealmFamilies {
  /** From the realm file's `Info` row. */
  data: RealmFamily | null;
  /** From the wire, on the tells above. */
  server: RealmFamily | null;
}

/** True only when both are known and they are not the same. */
export function familiesDisagree(families: RealmFamilies): boolean {
  return families.data !== null && families.server !== null && families.data !== families.server;
}

/** The server's family as the wire told it (`Vocabulary.family`), null until a tell. */
export interface ServerFamily {
  readonly family: RealmFamily | null;
}

/**
 * Whether the server reads a count in front of an item's name (`get 5 brass
 * lamp`, `drop 2 orc-head`). GreaterMUD's `GetItemStacks` does (source;
 * `You dropped 2 crimson scale gauntlets.`, festus, 2026-11-10). MajorMUD
 * reads one only for coins: `Syntax: GET 5 {Currency}` (Ray's log,
 * 2026-11-27) and `Syntax: DROP 3 {Currency}` (Soul on bbs.themajorbbs.com,
 * 2026-11-28). An unread family is no: a bare name works on both.
 */
export function readsItemCount(family: RealmFamily | null): boolean {
  return family === 'greatermud';
}

/**
 * Whether the server is known to refuse a count in front of an item's name.
 * Not the opposite of `readsItemCount`: an unread family may take one, as
 * Paradigm does (`You took 2 log raft.`, OCI log), so a player's own counted
 * line is left alone there.
 */
export function refusesItemCount(family: RealmFamily | null): boolean {
  return family === 'majormud';
}

/**
 * What follows `get` or `give` for `count` of `name`: one counted ask where the
 * server reads the count, else the bare name once a copy.
 */
export function countedAsks(name: string, count: number, family: RealmFamily | null): string[] {
  return count > 1 && readsItemCount(family)
    ? [`${count} ${name}`]
    : Array.from({ length: count }, () => name);
}

/**
 * Whether a death leaves the inventory and the purse on the floor with no
 * corpse to recover them from. MajorMUD does: `You are carrying Nothing!` and
 * `Wealth: 0 copper farthings` straight after `You have been killed!`, and
 * the items read off the floor an hour later (Rayzor on MajorBBS,
 * 2026-12-01). GreaterMUD keeps a corpse and `recover corpse` empties it
 * into the pack (`RecoverCommand.cs`). An unread family is no: a list
 * nothing can cross off is worse than none.
 */
export function diesWithoutCorpse(family: RealmFamily | null): boolean {
  return family === 'majormud';
}

/**
 * The world database a realm's characters walk, as the realm page shows it
 * (todo 80): where it came from, its own build and family, and the family the
 * server's own lines told an open session, null until one has. Answered over
 * IPC (`realmWorld`).
 */
export interface RealmWorld {
  source: string;
  build: RealmBuild | null;
  family: RealmFamily | null;
  server: RealmFamily | null;
}
