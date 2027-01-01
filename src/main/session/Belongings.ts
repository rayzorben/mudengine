/**
 * What this character owns, on disk: what each bank holds, and what was on its
 * back.
 *
 * One file per character, beside the options file with the memory and the
 * fights, because both of these are exactly as personal as those. `PlayerBook`
 * is keyed by realm because what somebody *wears* is a fact about them that
 * four characters should not each have to look up; these are the opposite —
 * Rand's savings are not Probe's, and neither is the kit on Rand's back.
 *
 * **Stamped with the realm it was banked on, and set aside when that changes.**
 * `BankBalance.shop` is the realm's own shop id, so the same number names a
 * different vault on a different realm, and the printed name that is the
 * fallback key is a place in a world that another realm need not have. At the
 * first write for another realm the other realm's file is renamed beside it
 * (`asidePath`) and a file set aside for this realm is taken back up, so
 * somebody who dials back gets it back (2026-11-07: Soul and Yang had moved
 * realm, and a record left suspended saved no lap for a month).
 *
 * The realm is the **address dialled** and not the world file, which is
 * `PlayerBook`'s rule and is right here for the stronger reason: the vault is
 * the server's, and two server entries that dial one address are one bank.
 *
 * **Restored, never reconciled.** What comes back is what the bank said and
 * when it said it — `BankBalance.at` is load-bearing, and a card that draws a
 * figure from last Tuesday beside the time it was true is honest in a way that
 * one drawn as current is not. Nothing here ages a balance out or guesses that
 * interest has moved it; a stale number that says it is stale is the whole
 * design of the field.
 *
 * **Writes are deferred and atomic** — temp file and rename, exactly as
 * `WorldMemory` and `YamlFile` do — because `remember` is called from inside
 * block handling, on the thread that is framing bytes and feeding a terminal.
 */
import type { MeasuredRate } from '../../shared/hunting';
import { isSpotKey } from '../../shared/huntSpots';
import fs from 'node:fs';
import path from 'node:path';

import type { AbilitySums, BankBalance, KnownSpell } from '../../shared/character';
import { bankKey } from '../../shared/character';
import type {
  BelongingsSink,
  HouseReportSink,
  KeptLives,
  KeptRoom,
  SortLoadSink,
  StatsRecord
} from '../../shared/belongings';
import { isHouseReport, type HouseReport } from '../../shared/houseReport';
import type { CharacterIdentity } from '../../shared/reset';
import {
  asUnderway,
  NOTHING_UNDERWAY,
  onlyTheLapsPlaceMoved,
  sameUnderway,
  type KeptHangUp,
  type Underway,
  type UnderwaySink
} from '../../shared/underway';
import { asQuestWatched, NOTHING_WATCHED, type QuestWatchedSink } from '../../shared/questWatched';
import type { QuestWatched } from '../../shared/quests';
import type { SmashSink } from '../../shared/smashKnown';
import { asWeeklies, NO_WEEKLIES, type WeekliesSink, type WeeklyBook } from '../../shared/weeklies';
import { combatTallyFault, settleClocks, type CombatTally } from '../../shared/tally';
import { NO_VITAL_RANGES } from '../../shared/vitalRange';
import type { GearLock, Loadout, WornSlot } from '../../shared/gear';
import { isStashEntry, type Stash, type StashEntry } from '../../shared/stash';
import { isCorpse, type Corpse, type Corpses } from '../../shared/corpses';
import { isDeathPile, type DeathPile, type DeathPiles } from '../../shared/deathPile';
import { isHeldLoot, type HeldLoot, type HeldLoots } from '../../shared/heldLoot';
import { isFledList, type FledEntry } from '../../shared/fled';
import { sameItem } from '../../shared/items';
import { errorMessage, faultWithin } from '../../shared/values';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { RecordWrites } from '../app/recordWrites';
import { slug } from './filename';

interface BelongingsFile {
  version: 1;
  /** The address these were banked at and worn on. See the header. */
  realm: string;
  banks: BankBalance[];
  /**
   * Absent in a file written before the loadout was kept.
   *
   * Read as "nothing known" rather than refused: the balances in the same file
   * are still the only copy of what the banks said, and throwing them away over
   * a key that did not exist yet is the pre-v1 legacy rule read backwards. The
   * client is unreleased, so this is the one shape allowance made — and it is
   * about a *record the client writes*, not about the user's own YAML. A slot
   * written before todo 82 has no `locked`, read as free on the same rule.
   */
  loadout?: KeptSlot[];
  /** What the character hid and where. Absent is nothing hidden. */
  stash?: StashEntry[];
  /** Where the character's corpses lie. Absent is none. */
  corpses?: Corpse[];
  /** What each death left on the floor and is not back yet. Absent is none. */
  deathPiles?: DeathPile[];
  /** What is carried for other players. Absent is nothing. */
  heldLoot?: HeldLoot[];
  /**
   * What the `sp` / `pow` listing last said, under the same absence
   * allowance as the loadout — with one distinction the loadout does not
   * need: **absent means never read, `[]` means read and empty.** The
   * settings screen turns on that difference, so an absent key must not be
   * normalised to an empty list.
   */
  spellbook?: KnownSpell[];
  /** Observed cast→wear-off seconds per spell (lowercased). See the sink. */
  spellDurations?: Record<string, number>;
  /** The monsters run from, and at what level. Absent is none. */
  fled?: FledEntry[];
  /** A name for each copy an ended ganghouse sort left in the pack (`HouseSort`). Absent is none. */
  sortLoad?: string[];
  /** The ganghouse as the last sort read it. Absent is never sorted. */
  houseReport?: HouseReport;
  /** What hunting each spot paid, by spot key (todo 70). Absent is none. */
  huntRates?: Record<string, MeasuredRate>;
  /**
   * What `abil` last summed, under the same absence allowance as the
   * spellbook: **absent means never read, not "the realm counts none"**. The
   * quest book turns a step on that difference.
   */
  abilities?: AbilitySums;
  /** The quest ranks watched, by counter id. Parsed by `asQuestWatched`; absent is none. */
  questWatched?: unknown;
  /** A smash was seen to land (`SmashWatch`). Absent is never. */
  knowsSmash?: boolean;
  /** The Adventurer's Board and this character's weekly quests. Parsed by `asWeeklies`; absent is none. */
  weeklies?: unknown;
  /**
   * Who this character was, so a reset can be noticed. Absent means never read.
   * See `src/shared/reset.ts`.
   */
  identity?: CharacterIdentity;
  /**
   * What the fighting has added up to, and when it was last handed over.
   * Absent means never kept. See `StatsRecord`.
   */
  stats?: StatsRecord;
  statsBase?: CombatTally;
  /** The room last stood in. Absent means none was ever placed. */
  room?: KeptRoom;
  /** The name the stat sheet gave. Absent means no sheet was ever read. */
  name?: string;
  /** The lives last read. Absent means never read. */
  lives?: KeptLives;
  /** The lap and the route the app last saw. Parsed by `asUnderway`; absent is nothing. */
  underway?: unknown;
}

export interface BelongingsOptions {
  /** Where this character's record lives. Created on demand. */
  file: string;
  /** The realm played, as `realmName` writes it: the address, then the menu's choice (todo 34). */
  realm: string;
  /**
   * Reported rather than thrown: failing to read a balance file must not stop
   * a character connecting, and the failure is worth saying out loud because
   * the alternative is a client that silently forgets money.
   */
  notify?(message: string): void;
}

export class Belongings
  implements
    BelongingsSink,
    UnderwaySink,
    QuestWatchedSink,
    SmashSink,
    WeekliesSink,
    SortLoadSink,
    HouseReportSink
{
  private banks: BankBalance[] = [];
  private loadout: WornSlot[] = [];
  private stash: Stash = [];
  private corpses: Corpses = [];
  private deathPiles: DeathPiles = [];
  private heldLoot: HeldLoots = [];
  private spellbook: KnownSpell[] | null = null;
  private durations: Record<string, number> = {};
  private fled: FledEntry[] = [];
  private sortLoad: string[] = [];
  private houseReport: HouseReport | null = null;
  private huntRates = new Map<string, MeasuredRate>();
  /** Null is *never read*, never "the realm counts none". See the sink. */
  private abilities: AbilitySums | null = null;
  private questWatched: QuestWatched = NOTHING_WATCHED;
  private knowsSmash = false;
  private weeklies: WeeklyBook = NO_WEEKLIES;
  /** Null is *never read*. See `recallIdentity`. */
  private identity: CharacterIdentity | null = null;
  /** Null is *never kept*. See `recallStats`. */
  private stats: StatsRecord | null = null;
  /** Null is *never reset*. See `recallStatsBase`. */
  private statsBase: CombatTally | null = null;
  /** Null is *never placed*. See `recallRoom`. */
  private room: KeptRoom | null = null;
  /** Null is *never read*. See `recallName`. */
  private name: string | null = null;
  /** Null is *never read*. See `recallLives`. */
  private lives: KeptLives | null = null;
  private underway: Underway = NOTHING_UNDERWAY;
  private timer: NodeJS.Timeout | null = null;
  /** When the armed timer fires, so a sooner request can replace a later one. */
  private due = 0;
  private dirty = false;
  /** Set by `close`: a change after it (a realm switch clearing what was underway) is written at once. */
  private closed = false;
  /** True once the file was found unreadable; nothing is written over it. */
  private suspended = false;
  /** The realm whose record is in `file` and goes aside at the first write; null once it has. */
  private displaced: string | null = null;
  /** This realm's record set aside earlier and read from there, removed once `file` holds it. */
  private takenFrom: string | null = null;
  /** In the background while playing, at once after `close` (`RecordWrites`). */
  private readonly writes: RecordWrites;

  constructor(private readonly options: BelongingsOptions) {
    this.writes = new RecordWrites(options.file, (error) => {
      // Left dirty, so the next balance tries again rather than the failure
      // quietly becoming permanent.
      this.dirty = true;
      this.options.notify?.(
        t('notices.world.belongings.saveError', {
          fileName: path.basename(this.options.file),
          message: errorMessage(error)
        })
      );
    });
    this.load();
  }

  /** The address these balances were banked at, so a re-dial can be noticed. */
  get realm(): string {
    return this.options.realm;
  }

  recallBanks(): readonly BankBalance[] {
    return this.banks;
  }

  rememberBanks(banks: readonly BankBalance[]): void {
    if (this.suspended) return;
    if (sameBanks(this.banks, banks)) return;
    /*
     * Copied, not aliased. The caller hands over the array that is on
     * `CharacterState`, which is frozen by convention rather than by `const`
     * — and a store holding a reference into live state would write whatever
     * that state became between the change and the deferred save.
     */
    this.banks = banks.map((bank) => ({ ...bank }));
    if (this.banks.length > tuning().records.maxVaults) {
      this.banks.sort((a, b) => b.at - a.at);
      this.banks.length = tuning().records.maxVaults;
    }
    this.schedule();
  }

  recallLoadout(): Loadout {
    return this.loadout;
  }

  rememberLoadout(loadout: Loadout): void {
    if (this.suspended) return;
    if (sameLoadout(this.loadout, loadout)) return;
    // Copied for the reason the balances are: the caller hands over what it
    // derived from live state, and a store holding a reference into that would
    // write whatever it became between the change and the deferred save.
    this.loadout = loadout.map((worn) => ({ ...worn }));
    this.schedule();
  }

  recallStash(): Stash {
    return this.stash;
  }

  rememberStash(stash: Stash): void {
    // Held, not copied: `withHidden` and `withTaken` replace rather than mutate.
    if (this.suspended || stash === this.stash) return;
    this.stash = stash;
    this.schedule();
  }

  recallCorpses(): Corpses {
    return this.corpses;
  }

  rememberCorpses(corpses: Corpses): void {
    // Held, not copied: `withCorpse` and `corpsesLeft` replace rather than mutate.
    if (this.suspended || corpses === this.corpses) return;
    this.corpses = corpses;
    this.schedule();
  }

  recallDeathPiles(): DeathPiles {
    return this.deathPiles;
  }

  rememberDeathPiles(piles: DeathPiles): void {
    // Held, not copied: `shared/deathPile.ts` replaces rather than mutates.
    if (this.suspended || piles === this.deathPiles) return;
    this.deathPiles = piles;
    this.schedule();
  }

  recallHeldLoot(): HeldLoots {
    return this.heldLoot;
  }

  rememberHeldLoot(held: HeldLoots): void {
    // Held, not copied: `shared/heldLoot.ts` replaces rather than mutates.
    if (this.suspended || held === this.heldLoot) return;
    this.heldLoot = held;
    this.schedule();
  }

  recallSpellbook(): readonly KnownSpell[] | null {
    return this.spellbook;
  }

  rememberSpellbook(spellbook: readonly KnownSpell[]): void {
    if (this.suspended) return;
    if (this.spellbook !== null && sameSpellbook(this.spellbook, spellbook)) return;
    // Copied for the reason the balances are: the caller hands over what is
    // on live state, and a held reference would write whatever it became.
    this.spellbook = spellbook.map((spell) => ({ ...spell }));
    this.schedule();
  }

  recallSpellDuration(spell: string): number | null {
    return this.durations[durationKey(spell)] ?? null;
  }

  recallFled(): readonly FledEntry[] {
    return this.fled;
  }

  rememberFled(entries: readonly FledEntry[]): void {
    if (this.suspended) return;
    this.fled = entries.map((entry) => ({ ...entry }));
    this.schedule();
  }

  recallSortLoad(): readonly string[] {
    return this.sortLoad;
  }

  rememberSortLoad(names: readonly string[]): void {
    if (this.suspended) return;
    if (names.length === 0 && this.sortLoad.length === 0) return;
    this.sortLoad = [...names];
    this.schedule();
  }

  recallHouseReport(): HouseReport | null {
    return this.houseReport;
  }

  rememberHouseReport(report: HouseReport): void {
    if (this.suspended) return;
    this.houseReport = report;
    this.schedule();
  }

  recallHuntRates(): ReadonlyMap<string, MeasuredRate> {
    return this.huntRates;
  }

  rememberHuntRate(key: string, rate: MeasuredRate): void {
    if (this.suspended) return;
    this.huntRates.set(key, { ...rate });
    this.schedule();
  }

  recallAbilities(): AbilitySums | null {
    return this.abilities;
  }

  recallQuestWatched(): QuestWatched {
    return this.questWatched;
  }

  rememberQuestWatched(watched: QuestWatched): void {
    // Kept by reference: `QuestWatch` replaces the record whole and never edits it.
    if (this.suspended || watched === this.questWatched) return;
    this.questWatched = watched;
    this.schedule();
  }

  recallSmash(): boolean {
    return this.knowsSmash;
  }

  rememberSmash(): void {
    if (this.suspended || this.knowsSmash) return;
    this.knowsSmash = true;
    this.schedule();
  }

  recallWeeklies(): WeeklyBook {
    return this.weeklies;
  }

  rememberWeeklies(book: WeeklyBook): void {
    if (this.suspended || book === this.weeklies) return;
    this.weeklies = book;
    this.schedule();
  }

  recallIdentity(): CharacterIdentity | null {
    return this.identity;
  }

  recallUnderway(): Underway {
    return this.underway;
  }

  /**
   * A loop started, stopped or changed, a route, the party and a hangup are
   * written as a balance is. The lap's place alone waits with the totals:
   * every stop moves it, and a character walking a loop of a few rooms had
   * its 250 KB record written 13 times a minute for it (soulrange on the
   * hosted client, 2026-12-16 UTC). A quit writes the place exactly; after a
   * crash the lap is taken up at most that delay of stops back.
   */
  rememberUnderway(underway: Underway): void {
    if (this.suspended || sameUnderway(this.underway, underway)) return;
    const placeAlone = onlyTheLapsPlaceMoved(this.underway, underway);
    this.underway = underway;
    this.schedule(placeAlone ? tuning().records.statsWriteDelayMs : undefined);
  }

  recallStats(): StatsRecord | null {
    return this.stats;
  }

  rememberStats(tally: CombatTally): void {
    if (this.suspended) return;
    /*
     * Held as it is, not copied: every transform of a tally replaces rather
     * than mutates (`withBlow`, `withSample`, `settleClocks`), which is what
     * makes holding the reference safe, and copying 1,440 samples on every
     * blow would be the parse path paying for a rule it does not need.
     *
     * Written on its own, longer delay. The tally moves on every blow, and a
     * record rewritten every two seconds of a fight is sixty kilobytes a
     * second per character (measured 2026-09-18: 119 KB with a full series).
     * A crash costs at most that delay of totals; `close()` writes a clean
     * quit exactly, and a bank or a worn slot still lands on the short one.
     */
    this.stats = { savedAt: Date.now(), tally };
    this.schedule(tuning().records.statsWriteDelayMs);
  }

  recallStatsBase(): CombatTally | null {
    return this.statsBase;
  }

  rememberStatsBase(base: CombatTally): void {
    if (this.suspended) return;
    this.statsBase = base;
    this.schedule();
  }

  /**
   * Throws the whole record away, at the player's word.
   *
   * Everything in this file is *about a character* — a vault, a loadout, a
   * spellbook, measured durations, quest counters — so when the player says
   * this is not that character, all of it goes together. Nothing about the
   * *realm* is here to be lost: the map, the shops and the other players live
   * in their own files, and none of them stopped being true.
   *
   * Refused while suspended, which is the same refusal every write here makes:
   * the file would not parse, so it is the only copy of something this build
   * cannot read, and overwriting it with an empty record is exactly what the
   * suspension exists to prevent.
   */
  forget(): boolean {
    if (this.suspended) return false;
    this.banks = [];
    this.loadout = [];
    this.stash = [];
    this.corpses = [];
    this.deathPiles = [];
    this.heldLoot = [];
    this.spellbook = null;
    this.durations = {};
    this.fled = [];
    this.sortLoad = [];
    this.houseReport = null;
    this.abilities = null;
    this.questWatched = NOTHING_WATCHED;
    this.knowsSmash = false;
    this.weeklies = NO_WEEKLIES;
    this.identity = null;
    this.stats = null;
    this.statsBase = null;
    this.room = null;
    this.name = null;
    this.lives = null;
    this.underway = NOTHING_UNDERWAY;
    this.schedule();
    return true;
  }

  recallRoom(): KeptRoom | null {
    return this.room;
  }

  rememberRoom(place: KeptRoom): void {
    if (this.suspended) return;
    const { map, room, confidence } = place;
    if (this.room?.map === map && this.room.room === room && this.room.confidence === confidence)
      return;
    this.room = { map, room, confidence };
    // Every step moves it, so it waits with the totals; `close()` writes the last one.
    this.schedule(tuning().records.statsWriteDelayMs);
  }

  recallName(): string | null {
    return this.name;
  }

  rememberName(name: string): void {
    if (this.suspended || this.name === name) return;
    this.name = name;
    this.schedule();
  }

  /** The lives last read, for the ask before a dial. Null is *never read*, which is not low. */
  recallLives(): KeptLives | null {
    return this.lives;
  }

  rememberLives(count: number): void {
    if (this.suspended || this.lives?.count === count) return;
    this.lives = { count, at: Date.now() };
    this.schedule();
  }

  /**
   * Asked with every state of the character (`ResetWatch`), 20,896 times in
   * 96 minutes of Festus, and each asked for the whole record to be written
   * in two seconds: 16 writes a minute of 250 KB for a clock that had moved
   * (2026-12-15). The same character seen again moves only `at`, which rides
   * with the next write and is written at a quit. Experience moves with
   * every kill, so it waits with the totals; a race, class or level is
   * written as a balance is.
   */
  rememberIdentity(identity: CharacterIdentity): void {
    if (this.suspended) return;
    const was = this.identity;
    this.identity = { ...identity };
    const who =
      was !== null &&
      was.race === identity.race &&
      was.className === identity.className &&
      was.level === identity.level;
    if (!who) this.schedule();
    else if (was.exp !== identity.exp) this.schedule(tuning().records.statsWriteDelayMs);
    else this.dirty = true;
  }

  rememberAbilities(abilities: AbilitySums): void {
    if (this.suspended) return;
    // Copied for the reason the balances are: the caller hands over what is on
    // live state, and a held reference would write whatever it became.
    this.abilities = {
      ...abilities,
      sums: { ...abilities.sums },
      ...(abilities.spells !== undefined ? { spells: { ...abilities.spells } } : {}),
      ...(abilities.rowsAt !== undefined ? { rowsAt: { ...abilities.rowsAt } } : {})
    };
    this.schedule();
  }

  rememberSpellDuration(spell: string, seconds: number): void {
    if (this.suspended) return;
    const key = durationKey(spell);
    // Rounded before the test: 0.4s rounded to 0 was written, refused by
    // `isDurationRecord` on the next read, and suspended Festus's whole record.
    const rounded = Math.round(seconds);
    if (key.length === 0 || !Number.isFinite(rounded) || rounded <= 0) return;
    if (this.durations[key] === rounded) return;
    // The newest measurement wins outright: a duration grows with the
    // caster's level, and an average would lag it in the direction that
    // recasts early — the wasteful direction, not the dangerous one, but
    // still the wrong number when a right one was just observed.
    this.durations[key] = rounded;
    this.schedule();
  }

  /** Writes anything outstanding and stops the timer. Safe to call twice. */
  close(): void {
    this.closed = true;
    this.writes.close();
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    /*
     * A clock still running is closed now: quitting is a moment the client
     * knows it was in the realm and nothing on the wire will describe, and a
     * record read back with the clock open has to close it at the last change
     * instead — hours short, if the character stood idle.
     */
    if (this.stats !== null && !this.suspended) {
      const at = Date.now();
      const settled = settleClocks(this.stats.tally, at);
      if (settled !== this.stats.tally) {
        this.stats = { savedAt: at, tally: settled };
        this.dirty = true;
      }
    }
    if (this.dirty) this.write();
  }

  private load(): void {
    const file = this.readAt(this.options.file);
    if (file === null) return;
    if (file.realm === this.options.realm) {
      this.adopt(file);
      return;
    }
    // A different realm's vaults are not this realm's: that file goes aside at
    // the first write, and this realm's own comes back if it was set aside.
    this.displaced = file.realm;
    const aside = asidePath(this.options.file, this.options.realm);
    const kept = this.readAt(aside);
    if (kept === null || kept.realm !== this.options.realm) return;
    this.takenFrom = aside;
    this.adopt(kept);
  }

  /** The record in `file`, null when there is none or it does not read (then suspended, said). */
  private readAt(file: string): BelongingsFile | null {
    const fileName = path.basename(file);
    try {
      if (!fs.existsSync(file)) return null;
      const read: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      const mended = withoutZeroDurations(withCorpseHours(withVitalRanges(read)));
      const parsed = mended.value;
      const fault = belongingsFault(parsed);
      if (fault === null && mended.removed > 0) {
        // Written now, so the repaired file is on disk before the next change.
        this.schedule();
        this.options.notify?.(
          mended.removed === 1
            ? t('notices.world.belongings.zeroDurationsRemoved.one', { fileName })
            : t('notices.world.belongings.zeroDurationsRemoved.many', {
                fileName,
                count: mended.removed
              })
        );
      }
      if (fault !== null) {
        this.suspended = true;
        const notSaved = t('notices.world.belongings.notSaved');
        // The field, so a check made stricter is seen at once (todo 18).
        this.options.notify?.(
          fault === ''
            ? t('notices.world.belongings.invalidFile', { fileName, notSaved })
            : t('notices.world.belongings.invalidField', { fileName, field: fault, notSaved })
        );
        return null;
      }
      // Read through `belongingsFault` just above.
      return parsed as BelongingsFile;
    } catch (error) {
      /*
       * Suspended rather than started fresh: this is the only copy of what the
       * banks said, and a parse failure is not permission to overwrite it with
       * an empty list on the next deposit.
       */
      this.suspended = true;
      this.options.notify?.(
        t('notices.world.belongings.readError', { fileName, message: errorMessage(error) })
      );
      return null;
    }
  }

  private adopt(file: BelongingsFile): void {
    this.banks = file.banks;
    this.loadout = (file.loadout ?? []).map(asWornSlot);
    this.stash = file.stash ?? [];
    this.corpses = file.corpses ?? [];
    this.deathPiles = file.deathPiles ?? [];
    this.heldLoot = file.heldLoot ?? [];
    // Absent is *never read*, and stays null — not normalised to [].
    this.spellbook = file.spellbook ?? null;
    this.durations = file.spellDurations ?? {};
    this.fled = file.fled ?? [];
    this.sortLoad = file.sortLoad ?? [];
    this.houseReport = file.houseReport ?? null;
    /*
     * A rate kept under a key of the survey before 2026-11-28 was measured
     * beside that survey's own figure and names no spot of this one, so it is
     * dropped on read (`isSpotKey`), said once, and the file written without it.
     */
    const rates = Object.entries(file.huntRates ?? {});
    const kept = rates.filter(([key]) => isSpotKey(key));
    this.huntRates = new Map(kept);
    if (kept.length < rates.length) {
      this.schedule();
      this.options.notify?.(
        t('notices.world.belongings.oldHuntRatesDropped', {
          fileName: path.basename(this.options.file),
          count: rates.length - kept.length
        })
      );
    }
    // Absent is *never read*, and stays null — the spellbook's rule.
    this.abilities = file.abilities ?? null;
    this.questWatched = asQuestWatched(file.questWatched);
    this.knowsSmash = file.knowsSmash ?? false;
    this.weeklies = asWeeklies(file.weeklies);
    this.identity = file.identity ?? null;
    this.stats = file.stats ?? null;
    this.statsBase = file.statsBase ?? null;
    this.room = file.room ?? null;
    this.name = file.name ?? null;
    this.lives = file.lives ?? null;
    this.underway = asUnderway(file.underway);
  }

  /**
   * The other realm's record out of the way before this realm's is written
   * over it, said once. False when the rename failed: nothing is written, and
   * the next change tries again.
   */
  private setAside(): boolean {
    const other = this.displaced;
    if (other === null) return true;
    const fileName = path.basename(this.options.file);
    const aside = asidePath(this.options.file, other);
    try {
      if (fs.existsSync(this.options.file)) fs.renameSync(this.options.file, aside);
      if (this.takenFrom !== null) fs.rmSync(this.takenFrom, { force: true });
    } catch (error) {
      this.dirty = true;
      this.options.notify?.(
        t('notices.world.belongings.saveError', { fileName, message: errorMessage(error) })
      );
      return false;
    }
    this.displaced = null;
    this.takenFrom = null;
    this.options.notify?.(
      t('notices.world.belongings.setAside', {
        fileName,
        other,
        asideName: path.basename(aside),
        realm: this.options.realm
      })
    );
    return true;
  }

  private schedule(delayMs = tuning().records.belongingsWriteDelayMs): void {
    this.dirty = true;
    if (this.closed) {
      this.write();
      return;
    }
    const due = Date.now() + delayMs;
    // A timer already due sooner stands; a later one is brought forward.
    if (this.timer && due >= this.due) return;
    if (this.timer) clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.write();
    }, delayMs);
    // Never the reason the app stays open; `close()` is what guarantees the
    // last balance lands.
    this.timer.unref?.();
  }

  private write(): void {
    if (!this.setAside()) return;
    const payload: BelongingsFile = {
      version: 1,
      realm: this.options.realm,
      banks: this.banks,
      loadout: this.loadout,
      ...(this.stash.length > 0 ? { stash: [...this.stash] } : {}),
      ...(this.corpses.length > 0 ? { corpses: [...this.corpses] } : {}),
      ...(this.deathPiles.length > 0 ? { deathPiles: [...this.deathPiles] } : {}),
      ...(this.heldLoot.length > 0 ? { heldLoot: [...this.heldLoot] } : {}),
      // Omitted while never read, so the absence survives the round trip.
      ...(this.spellbook !== null ? { spellbook: this.spellbook } : {}),
      ...(Object.keys(this.durations).length > 0 ? { spellDurations: this.durations } : {}),
      ...(this.fled.length > 0 ? { fled: this.fled } : {}),
      ...(this.sortLoad.length > 0 ? { sortLoad: this.sortLoad } : {}),
      ...(this.houseReport !== null ? { houseReport: this.houseReport } : {}),
      ...(this.huntRates.size > 0 ? { huntRates: Object.fromEntries(this.huntRates) } : {}),
      // Omitted while never read, so the absence survives the round trip.
      ...(this.abilities !== null ? { abilities: this.abilities } : {}),
      ...(Object.keys(this.questWatched).length > 0 ? { questWatched: this.questWatched } : {}),
      ...(this.knowsSmash ? { knowsSmash: true } : {}),
      ...(this.weeklies.seen ? { weeklies: this.weeklies } : {}),
      ...(this.identity !== null ? { identity: this.identity } : {}),
      ...(this.stats !== null ? { stats: this.stats } : {}),
      ...(this.statsBase !== null ? { statsBase: this.statsBase } : {}),
      ...(this.room !== null ? { room: this.room } : {}),
      ...(this.name !== null ? { name: this.name } : {}),
      ...(this.lives !== null ? { lives: this.lives } : {}),
      ...(sameUnderway(this.underway, NOTHING_UNDERWAY) ? {} : { underway: this.underway })
    };
    this.dirty = false;
    this.writes.write(`${JSON.stringify(payload, null, 2)}\n`);
  }
}

/** A measured duration's key: the spell's name, lowercased, as the record keeps it. */
const durationKey = (spell: string): string => spell.trim().toLowerCase();

/**
 * Whether two lists say the same thing, ignoring when they said it.
 *
 * `at` moves on every `bank` whether the figure changed or not, and writing
 * the file for a re-read that said the same number is a disk touched for
 * nothing. The time is still *kept* — the newer list is what gets written when
 * something else does change — because a card showing a stale figure beside a
 * fresh reading time would be the lie the field exists to prevent; it is only
 * not a reason to write on its own.
 */
function sameBanks(a: readonly BankBalance[], b: readonly BankBalance[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((held, at) => {
    const other = b[at];
    return (
      other !== undefined &&
      held.copper === other.copper &&
      held.shop === other.shop &&
      bankKey(held.name) === bankKey(other.name)
    );
  });
}

/**
 * Whether two loadouts say the same thing, ignoring when they said it.
 *
 * The same reason `sameBanks` exists: a listing restates every slot on every
 * `i`, and writing the file for a re-read that named the same kit is a disk
 * touched from the thread that is framing bytes.
 */
function sameLoadout(a: Loadout, b: Loadout): boolean {
  if (a.length !== b.length) return false;
  return a.every((worn, at) => {
    const other = b[at];
    return (
      other !== undefined &&
      worn.slot.toLowerCase() === other.slot.toLowerCase() &&
      sameItem(worn.item, other.item) &&
      worn.locked?.at === other.locked?.at &&
      worn.locked?.from === other.locked?.from
    );
  });
}

/**
 * Whether two books say the same thing. Order matters — the listing's order
 * is the server's own (by level, then name) and a reorder is a change worth
 * writing, not that one ever happens without a row changing too.
 */
function sameSpellbook(a: readonly KnownSpell[], b: readonly KnownSpell[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((spell, at) => {
    const other = b[at];
    return (
      other !== undefined &&
      spell.name === other.name &&
      spell.short === other.short &&
      spell.level === other.level &&
      spell.cost === other.cost
    );
  });
}

/**
 * What a spellbook was last seen to hold, without taking the file on.
 *
 * For the settings screen, which needs to offer the book as a picker while
 * the character may not even be connected. Read-only by construction — no
 * instance, no timer, nothing that could write — and it answers null for
 * everything null means above *plus* a file it cannot read or a realm other
 * than the one asked about: an unreadable record must widen the picker to
 * "not read yet", never narrow it to "knows nothing".
 */
export function peekSpellbook(file: string, realm: string): readonly KnownSpell[] | null {
  return peek(file, realm)?.spellbook ?? null;
}

/**
 * The room the record last placed the character in, read the same way, for a
 * tab drawn at launch before any dial. A file it cannot read places nothing
 * here; `connect` opens the record and reports it, once a window can hear.
 */
export function peekRoom(file: string, realm: string): KeptRoom | null {
  return peek(file, realm)?.room ?? null;
}

/**
 * The name the stat sheet last gave, read the same way, for a tab drawn before
 * any dial. Paradigm's welcome line names the login handle, so a character
 * that has not read its sheet this launch would otherwise be labelled by it.
 */
export function peekName(file: string, realm: string): string | null {
  return peek(file, realm)?.name ?? null;
}

/** The lives the record last read, the same way, for the ask before a launch's first dial. */
export function peekLives(file: string, realm: string): KeptLives | null {
  return peek(file, realm)?.lives ?? null;
}

/** The hangup the client chose that no Connect has ended, the same way, so a launch does not dial. */
export function peekHungUp(file: string, realm: string): KeptHangUp | null {
  return asUnderway(peek(file, realm)?.underway).hungUp;
}

/**
 * The realm the record was last kept for, as `realmName` wrote it, read the
 * same way: which of an address's realms a dial there is before its menu says
 * (todo 34). Null for a missing or unreadable file.
 */
export function peekRealm(file: string): string | null {
  return readRecord(file)?.realm ?? null;
}

/** The record for `realm`, from `file` or from beside it where it was set aside, or null. */
function peek(file: string, realm: string): BelongingsFile | null {
  const record = readRecord(file);
  if (record === null || record.realm === realm) return record;
  const aside = readRecord(asidePath(file, realm));
  return aside?.realm === realm ? aside : null;
}

/** Where `realm`'s record waits while `file` holds another realm's: `rayzor@paramud…pvp.json`. */
export function asidePath(file: string, realm: string): string {
  const { dir, name, ext } = path.parse(file);
  return path.join(dir, `${name}@${slug(realm)}${ext}`);
}

function readRecord(file: string): BelongingsFile | null {
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = withoutZeroDurations(JSON.parse(fs.readFileSync(file, 'utf8'))).value;
    return isBelongingsFile(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Parsed, not trusted: this file is on disk where anything may have edited it. */
function isBelongingsFile(value: unknown): value is BelongingsFile {
  return belongingsFault(value) === null;
}

/** The first field that does not read, `''` for the file itself, or null. See `combatTallyFault`. */
function belongingsFault(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return '';
  const file = value as Partial<BelongingsFile>;
  const optional = (entry: unknown, reads: (entry: unknown) => boolean): boolean =>
    entry === undefined || reads(entry);
  const listOf =
    <T>(reads: (entry: unknown) => entry is T) =>
    (entry: unknown): boolean =>
      Array.isArray(entry) && entry.every(reads);
  if (file.version !== 1) return 'version';
  if (typeof file.realm !== 'string') return 'realm';
  if (!listOf(isBankBalance)(file.banks)) return 'banks';
  if (!optional(file.loadout, listOf(isKeptSlot))) return 'loadout';
  if (!optional(file.stash, listOf(isStashEntry))) return 'stash';
  if (!optional(file.corpses, listOf(isCorpse))) return 'corpses';
  if (!optional(file.deathPiles, listOf(isDeathPile))) return 'deathPiles';
  if (!optional(file.heldLoot, listOf(isHeldLoot))) return 'heldLoot';
  if (!optional(file.spellbook, listOf(isKnownSpell))) return 'spellbook';
  if (!optional(file.spellDurations, isDurationRecord)) return 'spellDurations';
  if (!optional(file.fled, isFledList)) return 'fled';
  if (!optional(file.sortLoad, listOf(isName))) return 'sortLoad';
  if (!optional(file.houseReport, isHouseReport)) return 'houseReport';
  if (!optional(file.huntRates, isHuntRates)) return 'huntRates';
  if (!optional(file.abilities, isAbilitySums)) return 'abilities';
  if (!optional(file.knowsSmash, (value) => typeof value === 'boolean')) return 'knowsSmash';
  if (!optional(file.identity, isIdentity)) return 'identity';
  if (file.stats !== undefined) {
    const fault = faultWithin('stats', statsRecordFault(file.stats));
    if (fault !== null) return fault;
  }
  if (file.statsBase !== undefined) {
    const fault = faultWithin('statsBase', combatTallyFault(file.statsBase));
    if (fault !== null) return fault;
  }
  if (!optional(file.room, isKeptRoom)) return 'room';
  if (!optional(file.name, isName)) return 'name';
  if (!optional(file.lives, isKeptLives)) return 'lives';
  return null;
}

/** A count of lives, a whole number from 0, and the clock it was read on. */
function isKeptLives(value: unknown): value is KeptLives {
  if (typeof value !== 'object' || value === null) return false;
  const { count, at } = value as Record<string, unknown>;
  return Number.isInteger(count) && (count as number) >= 0 && typeof at === 'number';
}

/** A name the stat sheet gave: text with something in it. */
function isName(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** A room by its realm numbers, two whole numbers, and a confidence from 0 to 1. */
function isKeptRoom(value: unknown): value is KeptRoom {
  if (typeof value !== 'object' || value === null) return false;
  const { map, room, confidence } = value as Record<string, unknown>;
  if (!Number.isInteger(map) || !Number.isInteger(room)) return false;
  return typeof confidence === 'number' && confidence >= 0 && confidence <= 1;
}

/** Each spot's measured rate: four finite figures, the estimate beside it absent, null or finite, and the share absent or a whole number from 1. */
function isHuntRates(value: unknown): value is Record<string, MeasuredRate> {
  if (typeof value !== 'object' || value === null) return false;
  const finite = (figure: unknown): boolean =>
    typeof figure === 'number' && Number.isFinite(figure);
  return Object.values(value).every((rate: unknown) => {
    if (typeof rate !== 'object' || rate === null) return false;
    const { perHour, minutes, level, at, estimated, share } = rate as Record<string, unknown>;
    return (
      [perHour, minutes, level, at].every(finite) &&
      (estimated === undefined || estimated === null || finite(estimated)) &&
      (share === undefined || (Number.isInteger(share) && (share as number) >= 1))
    );
  });
}

/** The clock is what closes an interval the record left open, so a record without one is refused. */
function statsRecordFault(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return '';
  const record = value as Partial<StatsRecord>;
  if (typeof record.savedAt !== 'number' || !Number.isFinite(record.savedAt)) return 'savedAt';
  return faultWithin('tally', combatTallyFault(record.tally));
}

/**
 * `complete` is what says whether an absent id is zero or unknown, so a row
 * missing it is not a listing this client can read back safely — the whole
 * point of the flag. Refused rather than defaulted.
 */
function isAbilitySums(value: unknown): value is AbilitySums {
  if (typeof value !== 'object' || value === null) return false;
  const sums = value as Partial<AbilitySums>;
  if (typeof sums.complete !== 'boolean' || typeof sums.at !== 'number') return false;
  if (typeof sums.sums !== 'object' || sums.sums === null) return false;
  if (sums.spells !== undefined && (typeof sums.spells !== 'object' || sums.spells === null))
    return false;
  if (sums.rowsAt !== undefined && (typeof sums.rowsAt !== 'object' || sums.rowsAt === null))
    return false;
  const worn: unknown = sums.worn;
  if (
    worn !== undefined &&
    !(Array.isArray(worn) && worn.every((name) => typeof name === 'string'))
  )
    return false;
  if (sums.stock !== undefined && typeof sums.stock !== 'boolean') return false;
  return [sums.sums, sums.spells ?? {}, sums.rowsAt ?? {}].every((section) =>
    Object.values(section as Record<string, unknown>).every(
      (entry) => typeof entry === 'number' && Number.isFinite(entry)
    )
  );
}

/** Every field nullable, `at` not: a record with no clock cannot be aged. */
function isIdentity(value: unknown): value is CharacterIdentity {
  if (typeof value !== 'object' || value === null) return false;
  const identity = value as Partial<CharacterIdentity>;
  const word = (entry: unknown): boolean => entry === null || typeof entry === 'string';
  const number = (entry: unknown): boolean => entry === null || typeof entry === 'number';
  return (
    word(identity.race) &&
    word(identity.className) &&
    number(identity.level) &&
    number(identity.exp) &&
    typeof identity.at === 'number'
  );
}

function isKnownSpell(value: unknown): value is KnownSpell {
  if (typeof value !== 'object' || value === null) return false;
  const spell = value as Partial<KnownSpell>;
  return (
    typeof spell.name === 'string' &&
    spell.name.length > 0 &&
    (spell.short === null || typeof spell.short === 'string') &&
    (spell.level === null || typeof spell.level === 'number') &&
    (spell.cost === null || typeof spell.cost === 'number')
  );
}

/**
 * The parsed file without the spell durations of 0 or less. An earlier version
 * wrote a rounded 0 (festus's `knockdown`, 2026-11-01), which `isDurationRecord`
 * refuses, so the whole record stopped saving. The writer now refuses them
 * (`rememberSpellDuration`); this repairs the files it had already written, on
 * the player's own copies, which live on a host this change cannot reach.
 * Exemption from the no-legacy rule, 2026-11-24: remove it once festus.json
 * has been loaded under this version.
 */
function withoutZeroDurations(parsed: unknown): { value: unknown; removed: number } {
  const durations =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as { spellDurations?: unknown }).spellDurations
      : undefined;
  if (typeof durations !== 'object' || durations === null || Array.isArray(durations)) {
    return { value: parsed, removed: 0 };
  }
  const entries = Object.entries(durations);
  const kept = entries.filter(([, seconds]) => !(typeof seconds === 'number' && seconds <= 0));
  if (kept.length === entries.length) return { value: parsed, removed: 0 };
  return {
    value: { ...(parsed as object), spellDurations: Object.fromEntries(kept) },
    removed: entries.length - kept.length
  };
}

/**
 * The parsed file with empty HP and mana ranges added to totals written before
 * the ranges were kept, which `combatTallyFault` refuses, so the whole record
 * would stop saving. The players' records are on a host this change cannot
 * reach. Exemption from the no-legacy rule, 2026-12-11: remove it once every
 * character's record has been loaded under this version.
 */
function withVitalRanges(parsed: unknown): unknown {
  if (typeof parsed !== 'object' || parsed === null) return parsed;
  const ranged = (tally: unknown): unknown =>
    typeof tally === 'object' && tally !== null && !('vitals' in tally)
      ? { ...tally, vitals: NO_VITAL_RANGES }
      : tally;
  const file = parsed as { stats?: unknown; statsBase?: unknown };
  const stats =
    typeof file.stats === 'object' && file.stats !== null
      ? { ...file.stats, tally: ranged((file.stats as { tally?: unknown }).tally) }
      : file.stats;
  return {
    ...file,
    ...(stats === undefined ? {} : { stats }),
    ...(file.statsBase === undefined ? {} : { statsBase: ranged(file.statsBase) })
  };
}

/**
 * The parsed file with each corpse written before a corpse kept its gear and
 * its hours given an unlisted pack and no room woken in, so its 24 hours start
 * from the next move as a new death's do. Without them `isCorpse` refuses the
 * corpse and the whole record stops saving. The players' records are on a
 * host this change cannot reach. Exemption from the no-legacy rule,
 * 2026-12-18: remove it once every character's record has been loaded under
 * this version.
 */
function withCorpseHours(parsed: unknown): unknown {
  if (typeof parsed !== 'object' || parsed === null) return parsed;
  const file = parsed as { corpses?: unknown };
  if (!Array.isArray(file.corpses)) return parsed;
  const corpses = file.corpses.map((corpse: unknown) =>
    typeof corpse === 'object' && corpse !== null && !('movedAt' in corpse)
      ? { gear: null, wokeIn: null, movedAt: null, ...corpse }
      : corpse
  );
  return { ...file, corpses };
}

function isDurationRecord(value: unknown): value is Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return Object.values(value).every((seconds) => typeof seconds === 'number' && seconds > 0);
}

/** A lock as the record holds it: `from` absent where it was counted in play time (before 2026-12-24). */
type KeptLock = Pick<GearLock, 'at'> & Partial<GearLock>;

/** A loadout entry as the record holds it: `locked` absent before todo 82. */
type KeptSlot = Omit<WornSlot, 'locked'> & { locked?: KeptLock | null };

/** The entry as the state holds it. A lock counted in play time waits for the player's next command. */
function asWornSlot({ slot, item, at, locked }: KeptSlot): WornSlot {
  const lock = locked ? { at: locked.at, from: locked.from ?? null } : null;
  return { slot, item, at, locked: lock };
}

function isKeptSlot(value: unknown): value is KeptSlot {
  if (typeof value !== 'object' || value === null) return false;
  const worn = value as Partial<KeptSlot>;
  return (
    typeof worn.slot === 'string' &&
    worn.slot.length > 0 &&
    typeof worn.item === 'string' &&
    worn.item.length > 0 &&
    typeof worn.at === 'number' &&
    Number.isFinite(worn.at) &&
    (worn.locked === undefined || worn.locked === null || isKeptLock(worn.locked))
  );
}

function isKeptLock(value: unknown): value is KeptLock {
  if (typeof value !== 'object' || value === null) return false;
  const lock = value as Partial<GearLock>;
  return Number.isFinite(lock.at) && (lock.from == null || Number.isFinite(lock.from));
}

function isBankBalance(value: unknown): value is BankBalance {
  if (typeof value !== 'object' || value === null) return false;
  const bank = value as Partial<BankBalance>;
  return (
    (bank.shop === null || typeof bank.shop === 'number') &&
    typeof bank.name === 'string' &&
    bank.name.length > 0 &&
    typeof bank.copper === 'number' &&
    Number.isFinite(bank.copper) &&
    typeof bank.at === 'number' &&
    Number.isFinite(bank.at)
  );
}
