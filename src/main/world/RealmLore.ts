import fs from 'node:fs';
import path from 'node:path';
import {
  SpellMessageBook,
  spellKey,
  spellLoreOf,
  effectKey,
  type CauseVerdict,
  type EffectLasting,
  type EffectLedger,
  type LearnedEffect,
  type SpellLore
} from '../../shared/spell-messages';

import {
  emptyLore,
  learn,
  learnSlot,
  loreMaximum,
  type LearnedDeath,
  type MobLoreEntry,
  type RealmLoreView,
  type SlotLoreEntry
} from '../../shared/lore';
import { rowNameOf } from '../../shared/mobs';
import { learnRefill, type LearnedSpawns, type RefillTimed } from '../../shared/spawns';
import type { RoundTally } from '../../shared/rounds';
import { mobKey, type RoomId } from '../../shared/world';
import type { SessionId } from '../../shared/ipc';
import { errorMessage } from '../../shared/values';
import { NoEffectBook, readNoEffectRow, type NoEffectRow } from './NoEffectBook';
import { readRoundTally, RoundsBook } from './RoundsBook';
import { runRepairs, type RepairDocument } from './fileRepairs';
import { LORE_REPAIRS } from './loreRepairs';
import { t } from '../app/i18n';
import { RecordWrites } from '../app/recordWrites';
import type { WorldGraph } from './WorldGraph';
import { tuning } from '../app/tuning';
import { keptByText } from '../../shared/keptByParts';

/** Past any client's realms: a key is asked for a world file's name and for each realm played on it. */
const REALM_KEYS_KEPT = 256;

/**
 * What this client knows about how much health a monster has.
 *
 * Two sources behind one question, in order of authority:
 *
 * 1. **The realm data**, which is exact for the monsters it names.
 * 2. **What fighting taught**, for the rest — a derivative realm, a monster
 *    added since the extraction, or a name the stream spells differently.
 *
 * The realm always wins where it speaks. Learned figures are bounds derived
 * from watching (`src/shared/lore.ts`), and a bound never outranks a number.
 *
 * **Keyed by realm, not by character.** How much health a giant rat has is a
 * fact about the *world*, and four characters on one realm should not each have
 * to learn it four times over — nor should a character that switches realms
 * carry the old realm's monsters with it. The realm's own identity is the key,
 * which is also what makes the file shareable and reviewable: it is a list of
 * monsters and numbers, with nothing in it about who fought them.
 *
 * **Writes are lazy and never block the parse path.** `observe` is called from
 * inside block handling, at most once per monster per fight; it mutates memory
 * and schedules a save. A client that fsynced on the last blow of a fight would
 * be doing it at the exact moment it had least to spare.
 */
export interface RealmLoreOptions {
  /** Where the learned file lives. Created on demand. */
  file: string;
  /** How long to wait before writing after a change. */
  saveDelayMs?: number;
  /**
   * Reported when the file cannot be read or written, to every character
   * (`session` null), and when a character's wire taught something, to that
   * character alone: the record is the realm's and the line was printed to one.
   */
  notify?(message: string, session: SessionId | null): void;
}

interface LoreFile {
  v: number;
  /** Keyed by realm identity, so one file serves every realm played. */
  realms: Record<string, Record<string, MobLoreEntry>>;
  /**
   * What listings have printed for each `Worn` code, per realm, keyed by the
   * code as a string. Optional in the file: one written before slots were
   * learned simply has none, and a reader of the older shape ignores the key.
   */
  slots?: Record<string, Record<string, SlotLoreEntry>>;
  /**
   * The start and stop sentences the wire taught for spells the shipped table
   * (`resources/world/spell-messages.csv`) has none for, per realm, keyed by
   * the spell's name. Optional for the same reason `slots` is.
   */
  spells?: Record<string, Record<string, LearnedSpellMessages>>;
  /**
   * How each monster dies, per realm, keyed by `mobKey` — the whole line the
   * server printed immediately before this character's experience line
   * (todo 04, 2026-09-12). Realm data with no column in the shipped database,
   * so the wire is the only source. Optional for the same reason `slots` is.
   */
  deaths?: Record<string, Record<string, LearnedDeath>>;
  /**
   * What each realm worked out about the effects it could not name, keyed by
   * the sentence that announces one (todo 00, 2026-09-12). See
   * {@link LearnedEffect}. Optional for the same reason `slots` is.
   */
  effects?: Record<string, Record<string, LearnedEffect>>;
  /**
   * The attack spells each realm answered instantly, keyed by the realm's name
   * for the spell (todo 820). See `InstantSpellLore`. Optional for the same
   * reason `slots` is.
   */
  instants?: Record<string, Record<string, LearnedInstant>>;
  /**
   * The spells each realm said have no effect on each monster, keyed by the
   * monster's row name, then the spell's. See `NoEffectLore`. Optional for the
   * same reason `slots` is.
   */
  noEffects?: Record<string, Record<string, NoEffectRow>>;
  /**
   * How soon each room made its monsters again, per realm played
   * (`playedKey`), keyed by room, timed on the wire where the world database
   * states no clock. See `src/shared/spawns.ts`. Optional for the same reason
   * `slots` is.
   */
  spawns?: Record<string, Record<string, LearnedSpawns>>;
  /**
   * What each realm played (`playedKey`) paid for a solo kill of each
   * monster, keyed by the realm's row name (todo 70). See `KillExpLore`.
   * Optional for the same reason `slots` is.
   */
  killExp?: Record<string, Record<string, LearnedKillExp>>;
  /**
   * The rounds each realm played (`playedKey`) was counted for, by spell, and
   * the casts in them (todo 121). See `RoundLore`. Optional for the same
   * reason `slots` is.
   */
  castRounds?: Record<string, Record<string, RoundTally>>;
  /** The same for swings, by `swingKey` (todo 123). */
  swingRounds?: Record<string, Record<string, RoundTally>>;
  /** The `LORE_REPAIRS` ids already run on this file, so none runs twice (todo 131). */
  repaired?: string[];
}

/** What one realm paid for a solo kill of one monster, and when it last said so. */
interface LearnedKillExp {
  exp: number;
  at: number;
}

/** When a realm first answered a cast of one attack spell instantly. */
interface LearnedInstant {
  at: number;
}

/** What one realm taught about one spell's sentences. Either half may be absent. */
export interface LearnedSpellMessages {
  start?: { text: string; at: number };
  stop?: { text: string; at: number };
}

export class RealmLore {
  private readonly learned = new Map<string, Map<string, MobLoreEntry>>();
  /** The slot words, per realm, per `Worn` code. See `SlotLoreEntry`. */
  private readonly slots = new Map<string, Map<number, SlotLoreEntry>>();
  /** Learned spell sentences, per realm, per spell. See `spellsFor`. */
  private readonly spells = new Map<string, Map<string, LearnedSpellMessages>>();
  /** The learned half of each realm's `SpellLore`, built once per realm. */
  private readonly spellBooks = new Map<string, SpellMessageBook>();
  /** How each monster dies, per realm, per `mobKey`. See `LoreFile.deaths`. */
  private readonly deaths = new Map<string, Map<string, LearnedDeath>>();
  /**
   * The same, sentence → every monster it belongs to, which is the direction
   * the classifier asks.
   *
   * **A list, not a slot** (2026-09-14): one record serves several monster
   * types on this realm's own data, so a slot answered with whichever was
   * written last — and the classifier reads a single answer as *the* monster
   * that died. See `observeDeath`.
   */
  private readonly deathIndex = new Map<string, Map<string, string[]>>();
  /** What each realm worked out about unnameable effects. See `ledgerFor`. */
  private readonly effects = new Map<string, Map<string, LearnedEffect>>();
  /** Each realm's rooms' timed refills. See `LoreFile.spawns`. */
  private readonly spawns = new Map<string, Map<RoomId, LearnedSpawns>>();
  /** The attack spells each realm answered instantly, by spell. See `LoreFile.instants`. */
  private readonly instants = new Map<string, Map<string, LearnedInstant>>();
  /** What each realm said a spell has no effect on. See `LoreFile.noEffects`. */
  private readonly noEffects = new NoEffectBook(() => this.schedule());
  /** What each realm's rounds measured. See `LoreFile.castRounds`. */
  private readonly rounds = new RoundsBook(() => this.schedule());
  /** What each realm paid for a solo kill, by row name. See `LoreFile.killExp`. */
  private readonly killExp = new Map<string, Map<string, LearnedKillExp>>();
  private timer: NodeJS.Timeout | null = null;
  private dirty = false;
  private loaded = false;
  /**
   * The repairs this file has had: the file's own list once read, and every
   * step until then, since a file written from nothing has nothing to repair.
   */
  private repaired = new Set(LORE_REPAIRS.map((step) => step.id));

  /** In the background while playing, at once after `flush` (`RecordWrites`). */
  private readonly writes: RecordWrites;

  constructor(private readonly options: RealmLoreOptions) {
    this.writes = new RecordWrites(options.file, (error) => this.writeFailed(error));
  }

  /**
   * The view one realm sees.
   *
   * A narrow object rather than this one, because `CharacterTracker` asks about
   * a monster and must not be able to ask about a *realm* — which is the door
   * through which a character on one realm would read another's monsters.
   *
   * `played` is the realm the session plays (`realmName`), asked at each read:
   * refills and kill exp differ between two realms on one world file, and the
   * menu can change it mid-connection (todo 34). `session` is who is told what
   * it teaches.
   */
  forRealm(
    realm: string,
    world: WorldGraph | undefined,
    played: () => string,
    session: SessionId | null = null
  ): RealmLoreView {
    const key = realmKey(realm);
    const playing = (): string => playedKey(realm, played());
    // The realm's own row, so `large cave bear` is `cave bear` (`rowNameOf`).
    const known = (who: string): boolean => world?.mob(who) !== undefined;
    const rowOf = (name: string): string => rowNameOf(mobKey(name), known);
    return {
      maximumFor: (name, at) => this.maximumFor(key, world, name, at ?? null),
      observe: (name, outcome) => this.observe(key, name, outcome),
      learnedFor: (name) => this.learnedFor(key, world, name),
      // Resolved by the room, exactly as `maximumFor` above is: the two are
      // read together in one estimate (`combat.healthFor`), and a maximum from
      // row 224 corrected by row 2204's regeneration is a bar drawn from two
      // different monsters. `gnoll scout` folds to 168 a tick; row 224's own
      // figure is 8.
      regenFor: (name, at) => world?.mobAt(name, at ?? null)?.regen ?? null,
      slotWordsFor: (worn) => this.slotWordsFor(key, worn),
      observeSlot: (worn, word, at) => this.observeSlot(key, worn, word, at),
      deathOf: (text) => this.deathOf(key, text),
      /*
       * Filed under the realm's own row, never the room's spelling of one
       * instance: a death sentence belongs to the monster **type** and the
       * room hangs a per-instance modifier on the name it prints. Live,
       * 2026-09-14, the large dark monk died, the sentence resolved to `small
       * dark monk`, the small one left the room, the corpse stayed in it and
       * auto-combat went on attacking it. `rowNameOf` is that one rule, shared
       * now with the kill a quest step names.
       */
      observeDeath: (name, text, at) =>
        this.observeDeath(key, rowOf(name), text, at, known, session),
      isInstantSpell: (spell) => this.isInstant(key, spell),
      observeInstantSpell: (spell, at) => this.observeInstant(key, spell, at),
      forgetInstantSpell: (spell) => this.forgetInstant(key, spell),
      // Filed under the realm's row, as a death sentence is: the server asks the monster's type.
      hasNoEffect: (spell, monster) => {
        this.load();
        return this.noEffects.has(key, rowOf(monster), spell);
      },
      observeNoEffect: (spell, monster, at) => {
        this.load();
        this.noEffects.observe(key, rowOf(monster), spell, at);
      },
      forgetNoEffect: (spell, monster) => {
        this.load();
        this.noEffects.forget(key, rowOf(monster), spell);
      },
      noEffectChanges: () => {
        this.load();
        return this.noEffects.changes(key);
      },
      // Filed under the realm's row name, as a death sentence is.
      observeKillExp: (name, exp, at) => this.observeKillExp(playing(), rowOf(name), exp, at),
      killExpFor: (name) => this.killExpTable(playing()).get(rowOf(name))?.exp ?? null,
      allKillExp: () =>
        new Map([...this.killExpTable(playing())].map(([name, entry]) => [name, entry.exp])),
      observeRound: (kind, name, count) => {
        this.load();
        this.rounds.observe(playing(), kind, name, count);
      },
      measuredRounds: () => {
        this.load();
        return this.rounds.measured(playing());
      },
      spawnsAt: (room) => this.spawnTable(playing()).get(room) ?? null,
      allSpawns: () => this.spawnTable(playing()),
      observeRefill: (refill, at) => this.observeRefill(playing(), refill, at)
    };
  }

  /* -------------------------------------------------------------- spawns */

  private spawnTable(realm: string): Map<RoomId, LearnedSpawns> {
    this.load();
    let table = this.spawns.get(realm);
    if (!table) {
      table = new Map();
      this.spawns.set(realm, table);
    }
    return table;
  }

  /** One refill timed in a room (`RoomClocks.onCharacter`), kept to `tuning.hunting.refillsKept`. */
  private observeRefill(realm: string, refill: RefillTimed, at: number): void {
    const table = this.spawnTable(realm);
    table.set(
      refill.room,
      learnRefill(
        table.get(refill.room),
        refill,
        at,
        tuning().hunting.refillsKept,
        tuning().hunting.refillShortestSeconds
      )
    );
    this.schedule();
  }

  /* ------------------------------------------------------------ kill exp */

  private killExpTable(realm: string): ReadonlyMap<string, LearnedKillExp> {
    this.load();
    return this.killExp.get(realm) ?? new Map();
  }

  /** A solo kill paid this: kept as the figure, and written only when it changed. */
  private observeKillExp(realm: string, name: string, exp: number, at: number): void {
    if (name.length === 0 || !Number.isFinite(exp) || exp <= 0) return;
    this.load();
    let table = this.killExp.get(realm);
    if (!table) {
      table = new Map();
      this.killExp.set(realm, table);
    }
    if (table.get(name)?.exp === exp) return;
    table.set(name, { exp, at });
    this.schedule();
  }

  /* ------------------------------------------------------------ instants */

  private isInstant(realm: string, spell: string): boolean {
    this.load();
    return this.instants.get(realm)?.has(spellKey(spell)) ?? false;
  }

  /**
   * The wire answered a cast of this spell instantly. Written once: the first
   * answer is the lesson, and a spell already held does not dirty the file.
   * Said by the caller (`AttackSpells.noteInstant`), which knows what it
   * changes about the fight.
   */
  private observeInstant(realm: string, spell: string, at: number): void {
    const key = spellKey(spell);
    if (key.length === 0 || this.isInstant(realm, spell)) return;
    let table = this.instants.get(realm);
    if (!table) {
      table = new Map();
      this.instants.set(realm, table);
    }
    table.set(key, { at });
    this.schedule();
  }

  /** The wire engaged on a spell held instant: the lesson was a misread. Said by the caller. */
  private forgetInstant(realm: string, spell: string): void {
    this.load();
    if (this.instants.get(realm)?.delete(spellKey(spell)) !== true) return;
    this.schedule();
  }

  /* -------------------------------------------------------------- deaths */

  private deathOf(realm: string, text: string): readonly string[] {
    this.load();
    return this.deathIndex.get(realm)?.get(text.trim()) ?? [];
  }

  /**
   * The line before this character's experience line named the target: that
   * is how this monster dies, on this realm, and it is said out loud because
   * a learned sentence takes a monster out of the room on its own from now on.
   * Re-observed unchanged, nothing is written; a different sentence for the
   * same monster replaces the old one, since a name may hold several rows
   * and the latest reading is the one the wire just confirmed.
   *
   * **`name` is the realm's own row, never the room's spelling** — see
   * `rowNameOf`, which the caller applies. An entry already filed under a
   * modifier of this row carrying this same sentence is dropped with the
   * write: it says nothing the row does not, and every one of them is a
   * sentence the classifier could resolve to one instance of four.
   */
  private observeDeath(
    realm: string,
    name: string,
    text: string,
    at: number,
    isRow: (name: string) => boolean,
    session: SessionId | null
  ): void {
    const key = mobKey(name);
    const sentence = text.trim();
    if (key.length === 0 || sentence.length === 0) return;
    this.load();
    let table = this.deaths.get(realm);
    if (!table) {
      table = new Map();
      this.deaths.set(realm, table);
    }
    const known = table.get(key)?.text === sentence;
    let dropped = false;
    for (const [filed, entry] of table) {
      if (filed === key || entry.text !== sentence) continue;
      if (!isModifierOf(filed, key, isRow)) continue;
      table.delete(filed);
      dropped = true;
    }
    if (known && !dropped) return;
    table.set(key, { text: sentence, at });
    this.indexDeaths(realm);
    this.schedule();
    // A stale key going is a write, not a lesson: only a sentence this realm
    // did not already hold for this row is announced.
    if (known) return;
    this.options.notify?.(
      t('notices.world.lore.deathLearned', { mob: key, text: sentence }),
      session
    );
  }

  private indexDeaths(realm: string): void {
    const index = new Map<string, string[]>();
    for (const [key, entry] of this.deaths.get(realm) ?? []) {
      const named = index.get(entry.text);
      if (named === undefined) index.set(entry.text, [key]);
      else if (!named.includes(key)) named.push(key);
    }
    this.deathIndex.set(realm, index);
  }

  /**
   * The spell sentences one realm reads by: the shipped table first, and
   * behind it what this realm's wire has taught.
   *
   * Learning is keyed by realm exactly as monster health is — a sentence the
   * server prints for a spell is a fact about the world, not about who cast
   * it — and every learn and unlearn is said out loud, because a persisted
   * sentence that ends a shield is a decision somebody must be able to read.
   * `session` is who is told: the character whose wire printed it.
   */
  spellsFor(realm: string, shipped: SpellMessageBook, session: SessionId | null = null): SpellLore {
    this.load();
    const key = realmKey(realm);
    let learned = this.spellBooks.get(key);
    if (!learned) {
      learned = new SpellMessageBook();
      for (const [spell, entry] of this.spells.get(key) ?? []) {
        if (entry.start) learned.add(spell, 'start', entry.start.text);
        if (entry.stop) learned.add(spell, 'stop', entry.stop.text);
      }
      this.spellBooks.set(key, learned);
    }
    return spellLoreOf(shipped, learned, {
      learned: (spell, kind, text, at) => {
        let table = this.spells.get(key);
        if (!table) {
          table = new Map();
          this.spells.set(key, table);
        }
        const name = spellKey(spell);
        table.set(name, { ...table.get(name), [kind]: { text, at } });
        this.schedule();
        this.options.notify?.(
          t('notices.world.lore.spellLearned', { spell: name, kind, text }),
          session
        );
      },
      unlearned: (spell, kind) => {
        const table = this.spells.get(key);
        const name = spellKey(spell);
        const entry = table?.get(name);
        if (!table || !entry) return;
        const { [kind]: gone, ...rest } = entry;
        if (gone === undefined) return;
        if (Object.keys(rest).length === 0) table.delete(name);
        else table.set(name, rest);
        this.schedule();
        this.options.notify?.(
          t('notices.world.lore.spellUnlearned', { spell: name, kind, text: gone.text }),
          session
        );
      },
      effects: this.ledgerFor(key, session)
    });
  }

  /* ------------------------------------------------------------- effects */

  /**
   * What one realm has worked out about the sentences nothing can name.
   *
   * A monster's spell prints its own message and names no spell, and no realm
   * database on hand ships the message table — so the client cannot answer
   * *which spell*, only *which effect*, and the sentence is that effect's
   * identity (`unnamedEffect`). Two things are worth keeping about one, and
   * both are facts about the **world** rather than about a character, which
   * is why they live here beside monster health and the death sentences:
   *
   * 1. **Whether the stat sheet reprints it.** `StatCommand.cs:50` prints
   *    `DescMessage.Line3` for every timed effect on the player, and that is
   *    the same line the spell printed when it landed — so a sheet read while
   *    the effect is up settles it. A `no` is what stops the next sighting of
   *    `You are poisoned!` answering a `rest` from costing another `st`,
   *    for ever, on this realm.
   * 2. **What it inflicts**, deduced: a condition that turns on while the
   *    effect is up and nothing known causes it is *suspected*, and the
   *    effect ending with the condition is what *confirms* it. A condition
   *    that arrives while the effect is not up retracts the suspicion
   *    outright rather than weakening it — the wire has said the two are
   *    unrelated, and a weaker guess is still a guess.
   *
   * Said out loud on every write, as the sentence lessons are: a deduction
   * that will sit a character down or stand one up is a decision somebody
   * has to be able to read.
   */
  private ledgerFor(realm: string, session: SessionId | null): EffectLedger {
    return {
      seen: (text) => this.effects.get(realm)?.get(effectKey(text)) ?? null,
      lasting: (text, lasting, at) => this.observeEffect(realm, text, lasting, at, session),
      causes: (text, condition, verdict) =>
        this.observeCause(realm, text, condition, verdict, session)
    };
  }

  private observeEffect(
    realm: string,
    text: string,
    lasting: EffectLasting,
    at: number,
    session: SessionId | null
  ): void {
    const key = effectKey(text);
    const sentence = text.trim();
    if (key.length === 0) return;
    this.load();
    let table = this.effects.get(realm);
    if (!table) {
      table = new Map();
      this.effects.set(realm, table);
    }
    const held = table.get(key);
    if (held?.lasting === lasting) return;
    table.set(key, { ...held, text: sentence, at: held?.at ?? at, lasting });
    this.schedule();
    // Two literal calls rather than one on a computed key: the dictionary's
    // readers are found by reading the source, and a key built at runtime is
    // one `i18n-coverage.test.ts` cannot see.
    if (lasting === 'yes') {
      this.options.notify?.(t('notices.world.lore.effectLasting', { text: sentence }), session);
    } else {
      this.options.notify?.(t('notices.world.lore.effectPassing', { text: sentence }), session);
    }
  }

  private observeCause(
    realm: string,
    text: string,
    condition: string,
    verdict: CauseVerdict | null,
    session: SessionId | null
  ): void {
    const key = effectKey(text);
    this.load();
    const held = this.effects.get(realm)?.get(key);
    // Only an effect the sheet has vouched for carries a deduction: a
    // sentence that may not be an effect at all cannot be what causes one.
    if (!held || held.lasting !== 'yes') return;
    const causes = { ...held.causes };
    if (verdict === null) {
      if (causes[condition] === undefined) return;
      delete causes[condition];
    } else {
      if (causes[condition] === verdict || causes[condition] === 'confirmed') return;
      causes[condition] = verdict;
    }
    const next: LearnedEffect = { ...held };
    if (Object.keys(causes).length > 0) next.causes = causes;
    else delete next.causes;
    this.effects.get(realm)?.set(key, next);
    this.schedule();
    const said = { text: held.text, condition };
    if (verdict === null) {
      this.options.notify?.(t('notices.world.lore.effectCauseDropped', said), session);
    } else if (verdict === 'confirmed') {
      this.options.notify?.(t('notices.world.lore.effectCauseConfirmed', said), session);
    } else {
      this.options.notify?.(t('notices.world.lore.effectCauseSuspected', said), session);
    }
  }

  /* --------------------------------------------------------------- slots */

  private slotWordsFor(realm: string, worn: number): readonly string[] {
    this.load();
    return this.slots.get(realm)?.get(worn)?.words ?? [];
  }

  /**
   * A listing named an item the realm knows and the slot it sits in.
   *
   * Written only when the word is new for the code — `learnSlot` returns its
   * input otherwise — so a character's every `i` does not dirty the file.
   */
  private observeSlot(realm: string, worn: number, word: string, at: number): void {
    if (!Number.isInteger(worn) || worn <= 0) return;
    this.load();
    let table = this.slots.get(realm);
    if (!table) {
      table = new Map();
      this.slots.set(realm, table);
    }
    const before = table.get(worn);
    const after = learnSlot(before, word, at);
    if (after === before || after === undefined) return;
    table.set(worn, after);
    this.schedule();
  }

  /* --------------------------------------------------------------- reads */

  private maximumFor(
    realm: string,
    world: WorldGraph | undefined,
    name: string,
    at: RoomId | null
  ): { max: number | null; source: 'realm' | 'learned' | null; span: [number, number] | null } {
    const key = mobKey(name);

    /*
     * As the server *printed* it, which is not always as the table spells it:
     * a name modifier (`large`, `small`, `thin` — common on the live realm)
     * is decoration the realm's `Monsters` row does not carry, and an exact
     * lookup misses the very row this index exists to supply. `mobAsPrinted`
     * is the rule `classifyOccupant` uses, so the Combat card and the room
     * listing agree about which monster is being fought.
     */
    const known = world?.mobAt(key, at);
    if (known) {
      // And as the row the room resolves it to, where it can: `gnoll scout` is
      // a 100-HP row and an 830-HP one, and a bar drawn against the wrong one
      // says *nearly dead* about something at full health, or the reverse.
      return { max: known.hp, source: 'realm', span: known.span ?? null };
    }

    this.load();
    const max = loreMaximum(this.learned.get(realm)?.get(key));
    // A learned entry with no kill in it yet has a floor and no maximum, which
    // is *not* a maximum of zero: the card shows a damage tally and no bar.
    return max === null ? EMPTY_ANSWER : { max, source: 'learned', span: null };
  }

  /**
   * The record, whole; null when fighting has taught nothing about the name.
   *
   * Gathered across spellings. `observe` files under the name the server
   * printed — `small elite guardsman`, modifier and all — and a card asks with
   * the realm table's bare name, so an exact lookup missed the very fights the
   * record exists for. Every learned entry whose printed name resolves to the
   * asked one is folded in: kills summed, the least kill kept, the most
   * survived kept, the latest time kept. *Resolves*, by the first name on its
   * ladder the realm table knows (`mobAsPrinted`) — never any rung of it: a
   * `giant rat king` the realm names is its own monster and must not fold
   * into the rat, while a `small giant rat` the realm does not name folds
   * onto `giant rat`. A `small` and a `large` guardsman may genuinely differ
   * — the modifier is realm data — and this is the same fold `maximumFor`
   * makes by asking the table.
   */
  private learnedFor(
    realm: string,
    world: WorldGraph | undefined,
    name: string
  ): MobLoreEntry | null {
    this.load();
    const wanted = mobKey(name);
    if (wanted.length === 0) return null;
    const entries = this.learned.get(realm);
    if (!entries) return null;
    const resolve = (printed: string): string => world?.mobAsPrinted(printed)?.name ?? printed;
    const target = resolve(wanted);
    let folded: MobLoreEntry | null = null;
    for (const [key, entry] of entries) {
      if (key !== wanted && resolve(key) !== target) continue;
      folded =
        folded === null
          ? entry
          : {
              kill:
                folded.kill === null
                  ? entry.kill
                  : entry.kill === null
                    ? folded.kill
                    : Math.min(folded.kill, entry.kill),
              survived: Math.max(folded.survived, entry.survived),
              kills: folded.kills + entry.kills,
              at: Math.max(folded.at, entry.at)
            };
    }
    return folded;
  }

  /* -------------------------------------------------------------- writes */

  private observe(
    realm: string,
    name: string,
    outcome: { damage: number; killed: boolean; at: number }
  ): void {
    this.load();
    const key = mobKey(name);
    if (key.length === 0) return;

    let realmEntries = this.learned.get(realm);
    if (!realmEntries) {
      realmEntries = new Map();
      this.learned.set(realm, realmEntries);
    }

    const before = realmEntries.get(key);
    const after = learn(before, outcome);
    // `learn` is pure and returns its input when nothing was learned, so
    // identity is what decides whether the disk needs touching at all.
    if (after === before) return;

    realmEntries.set(key, after);
    if (realmEntries.size > tuning().records.maxLearned) {
      const oldest = realmEntries.keys().next();
      if (!oldest.done && oldest.value !== key) realmEntries.delete(oldest.value);
    }
    this.schedule();
  }

  /* ------------------------------------------------------------ the file */

  /**
   * Read once, on the first question asked.
   *
   * Lazily, because a launch that never enters a fight should never touch it —
   * and because a file that will not parse must be reported where somebody is
   * playing rather than during startup, when the terminal is not yet listening.
   */
  private load(): void {
    if (this.loaded) return;
    this.loaded = true;

    let raw: string;
    try {
      raw = fs.readFileSync(this.options.file, 'utf8');
    } catch (error) {
      // Absent is the ordinary case and is not worth a word. Once the player
      // removes a file that would not parse, writing resumes, starting with
      // what was learned while it was refused. Anything else is.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        if (this.suspended) {
          this.suspended = false;
          this.schedule();
        }
      } else {
        this.options.notify?.(
          t('notices.world.lore.readError', {
            file: this.options.file,
            message: errorMessage(error)
          }),
          null
        );
      }
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      /*
       * Kept, not replaced. It is a file somebody could have edited, and
       * starting again from empty would silently discard everything a hundred
       * fights taught. Learning is suspended until it is fixed or removed,
       * which is said out loud — the alternative is a client that quietly
       * stopped learning.
       */
      // Retried on the next question, so fixing the file resumes learning
      // without a restart — but reported only once, because the alternative is
      // the same sentence after every fight.
      this.loaded = false;
      if (!this.suspended) {
        this.suspended = true;
        this.options.notify?.(
          t('notices.world.lore.parseSuspended', {
            fileName: path.basename(this.options.file),
            message: errorMessage(error)
          }),
          null
        );
      }
      return;
    }

    this.suspended = false;

    const file = this.repair(
      typeof parsed === 'object' && parsed !== null ? (parsed as RepairDocument) : {}
    ) as Partial<LoreFile>;
    for (const [realm, table] of readTables(file.realms, (name, value) => {
      const entry = readEntry(value);
      return entry ? [mobKey(name), entry] : null;
    })) {
      this.learned.set(realm, table);
    }
    for (const [realm, entries] of Object.entries(file.slots ?? {})) {
      if (typeof entries !== 'object' || entries === null) continue;
      const table = new Map<number, SlotLoreEntry>();
      for (const [code, value] of Object.entries(entries)) {
        const worn = Number(code);
        const entry = readSlotEntry(value);
        if (Number.isInteger(worn) && worn > 0 && entry) table.set(worn, entry);
      }
      this.slots.set(realmKey(realm), table);
    }
    for (const [realm, table] of readTables(file.deaths, (name, value) => {
      const entry = readDeathEntry(value);
      return entry && mobKey(name).length > 0 ? [mobKey(name), entry] : null;
    })) {
      this.deaths.set(realm, table);
      this.indexDeaths(realm);
    }
    for (const [realm, table] of readTables(file.spells, (name, value) => {
      const entry = readSpellEntry(value);
      return entry && spellKey(name).length > 0 ? [spellKey(name), entry] : null;
    })) {
      this.spells.set(realm, table);
    }
    for (const [realm, table] of readTables(file.effects, (text, value) => {
      const entry = readEffectEntry(value, text);
      return entry ? [effectKey(entry.text), entry] : null;
    })) {
      this.effects.set(realm, table);
    }
    for (const [realm, table] of readTables(file.instants, (name, value) => {
      const entry = readInstantEntry(value);
      return entry && spellKey(name).length > 0 ? [spellKey(name), entry] : null;
    })) {
      this.instants.set(realm, table);
    }
    this.noEffects.load(
      readTables(file.noEffects, (name, value) => {
        const row = readNoEffectRow(value);
        return row && mobKey(name).length > 0 ? [mobKey(name), row] : null;
      })
    );
    for (const [kind, section] of [
      ['casts', file.castRounds],
      ['swings', file.swingRounds]
    ] as const) {
      this.rounds.load(
        kind,
        readTables(section, (name, value) => {
          const tally = readRoundTally(value);
          return tally && name.length > 0 ? [name, tally] : null;
        })
      );
    }
    for (const [realm, table] of readTables(file.killExp, (name, value) => {
      const entry = readKillExpEntry(value);
      return entry && name.length > 0 ? [name, entry] : null;
    })) {
      this.killExp.set(realm, table);
    }
    for (const [realm, table] of readTables(file.spawns, (room, value) => {
      const entry = readSpawnsEntry(value);
      return entry ? [room, entry] : null;
    })) {
      this.spawns.set(realm, table);
    }
  }

  /**
   * The file with each `LORE_REPAIRS` step it has not had run, in order,
   * before any table is read. Each removal is said with its count, and the
   * ids are written back with the next save, so none runs twice.
   */
  private repair(parsed: RepairDocument): RepairDocument {
    const { file, repaired, ran } = runRepairs(parsed, LORE_REPAIRS, (why) =>
      this.options.notify?.(why, null)
    );
    this.repaired = repaired;
    if (ran) this.schedule();
    return file;
  }

  /** True once the file was found unparseable; nothing is written over it. */
  private suspended = false;

  private schedule(): void {
    if (this.suspended || this.timer !== null) return;
    this.dirty = true;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.save();
    }, this.options.saveDelayMs ?? tuning().records.loreSaveDelayMs);
    // Never a reason to hold the process open: what is unwritten is one fight's
    // worth of an estimate that improves with the next fight anyway.
    this.timer.unref?.();
  }

  /**
   * Writes what has been learned.
   *
   * Temp file and rename, like every other file this client owns — a crash
   * mid-write must not be able to leave a half-written file that then refuses
   * to parse and suspends learning for good.
   */
  save(): void {
    if (this.suspended || !this.dirty) return;
    this.dirty = false;

    const realms = writeTables(this.learned);

    const slots: NonNullable<LoreFile['slots']> = {};
    for (const [realm, table] of this.slots) {
      if (table.size === 0) continue;
      slots[realm] = Object.fromEntries(
        [...table].sort(([a], [b]) => a - b).map(([worn, entry]) => [String(worn), entry])
      );
    }

    const spells = writeTables(this.spells);
    const deaths = writeTables(this.deaths);
    const effects = writeTables(this.effects);
    const instants = writeTables(this.instants);
    const noEffects = writeTables(this.noEffects.tables());
    const spawns = writeTables(this.spawns);
    const killExp = writeTables(this.killExp);
    const castRounds = writeTables(this.rounds.section('casts'));
    const swingRounds = writeTables(this.rounds.section('swings'));

    this.writes.write(
      `${JSON.stringify(
        {
          v: 1,
          realms,
          ...(Object.keys(slots).length > 0 ? { slots } : {}),
          ...(Object.keys(spells).length > 0 ? { spells } : {}),
          ...(Object.keys(deaths).length > 0 ? { deaths } : {}),
          ...(Object.keys(effects).length > 0 ? { effects } : {}),
          ...(Object.keys(instants).length > 0 ? { instants } : {}),
          ...(Object.keys(noEffects).length > 0 ? { noEffects } : {}),
          ...(Object.keys(spawns).length > 0 ? { spawns } : {}),
          ...(Object.keys(killExp).length > 0 ? { killExp } : {}),
          ...(Object.keys(castRounds).length > 0 ? { castRounds } : {}),
          ...(Object.keys(swingRounds).length > 0 ? { swingRounds } : {}),
          ...(this.repaired.size > 0 ? { repaired: [...this.repaired] } : {})
        } satisfies LoreFile,
        null,
        2
      )}\n`
    );
  }

  /** Owed again, so the next change tries again. */
  private writeFailed(error: unknown): void {
    this.dirty = true;
    this.options.notify?.(
      t('notices.world.lore.writeError', {
        file: this.options.file,
        message: errorMessage(error)
      }),
      null
    );
  }

  /** Writes anything outstanding, at once from now on, and stops the timer. Called on quit. */
  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.writes.close();
    this.save();
  }
}

const EMPTY_ANSWER = { max: null, source: null, span: null } as const;

/**
 * Whether a key already on file is `row` wearing a modifier — the shape
 * `rowNameOf` now folds away, left behind by every kill learned before it.
 * Dropped only when it carries the same sentence, which is the only reading
 * under which it says nothing the row does not.
 */
function isModifierOf(filed: string, row: string, known: (name: string) => boolean): boolean {
  return filed !== row && rowNameOf(filed, known) === row;
}

/**
 * One per-realm section of the file, read: each realm's rows through `row`,
 * which answers the key to file one under and its entry, or null to skip it.
 * A section or a realm whose value is not an object is skipped whole: the file
 * is somebody's to edit, and its declared shape is a hope.
 */
function readTables<V>(
  section: unknown,
  row: (name: string, value: unknown) => readonly [string, V] | null
): Map<string, Map<string, V>> {
  const tables = new Map<string, Map<string, V>>();
  if (typeof section !== 'object' || section === null) return tables;
  for (const [realm, entries] of Object.entries(section)) {
    if (typeof entries !== 'object' || entries === null) continue;
    const table = new Map<string, V>();
    for (const [name, value] of Object.entries(entries)) {
      const read = row(name, value);
      if (read) table.set(read[0], read[1]);
    }
    tables.set(realmKey(realm), table);
  }
  return tables;
}

/** One per-realm section of the file, written: empty realms left out, rows by name. */
function writeTables<V>(
  tables: ReadonlyMap<string, ReadonlyMap<string, V>>
): Record<string, Record<string, V>> {
  const out: Record<string, Record<string, V>> = {};
  for (const [realm, table] of tables) {
    if (table.size === 0) continue;
    out[realm] = Object.fromEntries([...table].sort(([a], [b]) => (a < b ? -1 : 1)));
  }
  return out;
}

/** One room's timed refills, or null when the row holds no gap. */
function readSpawnsEntry(value: unknown): LearnedSpawns | null {
  if (typeof value !== 'object' || value === null) return null;
  const { refills, seen, at, v, made } = value as Record<string, unknown>;
  const gaps = Array.isArray(refills)
    ? refills.filter(
        (gap): gap is number => typeof gap === 'number' && Number.isFinite(gap) && gap >= 0
      )
    : [];
  if (gaps.length === 0) return null;
  const counts: Record<string, number> = {};
  if (typeof seen === 'object' && seen !== null) {
    for (const [name, count] of Object.entries(seen)) {
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) counts[name] = count;
    }
  }
  return {
    refills: gaps,
    seen: counts,
    at: typeof at === 'number' && Number.isFinite(at) ? at : 0,
    ...(typeof v === 'number' && Number.isFinite(v) ? { v } : {}),
    ...(typeof made === 'number' && Number.isInteger(made) && made > 0 ? { made } : {})
  };
}

/** What a solo kill paid, or null when the row holds no figure. */
function readKillExpEntry(value: unknown): LearnedKillExp | null {
  if (typeof value !== 'object' || value === null) return null;
  const { exp, at } = value as Record<string, unknown>;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= 0) return null;
  return { exp, at: typeof at === 'number' && Number.isFinite(at) ? at : 0 };
}

/** When a realm answered a spell instantly, or null when the row is not one. */
function readInstantEntry(value: unknown): LearnedInstant | null {
  if (typeof value !== 'object' || value === null) return null;
  const { at } = value as Record<string, unknown>;
  return { at: typeof at === 'number' && Number.isFinite(at) ? at : 0 };
}

/** One learned death sentence, or null when the row holds none. */
function readDeathEntry(value: unknown): LearnedDeath | null {
  if (typeof value !== 'object' || value === null) return null;
  const { text, at } = value as Record<string, unknown>;
  if (typeof text !== 'string' || text.trim().length === 0) return null;
  return { text: text.trim(), at: typeof at === 'number' && Number.isFinite(at) ? at : 0 };
}

/** One learned spell entry, or null when neither half is a sentence. */
function readSpellEntry(value: unknown): LearnedSpellMessages | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const half = (raw: unknown): { text: string; at: number } | undefined => {
    if (typeof raw !== 'object' || raw === null) return undefined;
    const { text, at } = raw as Record<string, unknown>;
    if (typeof text !== 'string' || text.trim().length === 0) return undefined;
    return { text: text.trim(), at: typeof at === 'number' && Number.isFinite(at) ? at : 0 };
  };
  const start = half(record['start']);
  const stop = half(record['stop']);
  if (!start && !stop) return null;
  return { ...(start ? { start } : {}), ...(stop ? { stop } : {}) };
}

/**
 * One learned effect, or null when the row names no sentence.
 *
 * The key is the whitespace-normalised sentence, and `text` is what to print;
 * a row missing `text` falls back to its own key, so a file edited by hand
 * still reads. `lasting` is a closed word: anything else is `unknown`, which
 * is the reading that costs one `st` rather than the one that suppresses it.
 */
function readEffectEntry(value: unknown, key: string): LearnedEffect | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const raw = record['text'];
  const text = (typeof raw === 'string' && raw.trim().length > 0 ? raw : key).trim();
  if (text.length === 0) return null;
  const at = record['at'];
  const lasting = record['lasting'];
  const causes: Record<string, CauseVerdict> = {};
  const held = record['causes'];
  if (typeof held === 'object' && held !== null) {
    for (const [condition, verdict] of Object.entries(held)) {
      if (verdict === 'suspected' || verdict === 'confirmed') causes[condition] = verdict;
    }
  }
  return {
    text,
    at: typeof at === 'number' && Number.isFinite(at) ? at : 0,
    lasting: lasting === 'yes' || lasting === 'no' ? lasting : 'unknown',
    ...(Object.keys(causes).length > 0 ? { causes } : {})
  };
}

/** One slot entry, or null. Only non-empty strings count as words. */
function readSlotEntry(value: unknown): SlotLoreEntry | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const words = Array.isArray(record['words'])
    ? [
        ...new Set(
          record['words'].filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
        )
      ].sort()
    : [];
  if (words.length === 0) return null;
  const at = record['at'];
  return { words, at: typeof at === 'number' && Number.isFinite(at) ? at : 0 };
}

/**
 * The key of what one realm played on one world file learned: refills, kill
 * exp, finds and shops (todo 34). `played` is `realmName`'s, so Paradigm's PvE
 * and PvP keep apart on one world, and orohost and paramud on one file.
 */
export function playedKey(world: string, played: string): string {
  return realmKey(playedStamp(world, played));
}

/** The same, unfolded: the `realm` a find or shop file is stamped with. */
export function playedStamp(world: string, played: string): string {
  return `${world}@${played}`;
}

/**
 * The key one realm's monsters are stored under.
 *
 * The realm file's own name, which is what `WorldMeta.source` carries and what
 * the Session card shows — so a file somebody opens is readable against the
 * realm they are playing. Lowercased and stripped of anything that is not a
 * plain name so the file cannot grow keys that are really paths. Kept per
 * text (`keptByText`): every read of what a realm played learned asks it
 * (`playedKey`), the measured rounds among them several times a line.
 */
export const realmKey: (realm: string) => string = keptByText(REALM_KEYS_KEPT, (realm) => {
  const name = realm
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    // Runs of separators collapse and the ends are trimmed, so `../../x` cannot
    // survive as a key that still reads as a path.
    .replace(/[.\-_]{2,}/g, '-')
    .replace(/^[.\-_]+|[.\-_]+$/g, '');
  return name.length > 0 ? name : 'unknown';
});

/** One entry, or null. Every field is checked; none is coerced to zero. */
function readEntry(value: unknown): MobLoreEntry | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;

  const kill = record['kill'];
  const survived = record['survived'];
  const kills = record['kills'];
  const at = record['at'];

  const entry = emptyLore();
  if (typeof kill === 'number' && Number.isFinite(kill) && kill > 0) entry.kill = kill;
  if (typeof survived === 'number' && Number.isFinite(survived) && survived > 0) {
    entry.survived = survived;
  }
  if (typeof kills === 'number' && Number.isFinite(kills) && kills > 0) entry.kills = kills;
  if (typeof at === 'number' && Number.isFinite(at)) entry.at = at;

  // An entry with nothing in it is not an entry. Keeping one would let a file
  // of empty objects fill the cap and evict real ones.
  return entry.kill === null && entry.survived === 0 ? null : entry;
}
