/**
 * Blessings kept up by events, with a clock behind them — the event-driven
 * replacement for the interval-only `Buffs`.
 *
 * The wire frames both ends of a buff's life: the cast confirmation (`You
 * cast bless on yourself!`, `Naji casts bless on you!`) establishes it on
 * `CharacterState.buffs`, and the wear-off frames (`The effects of bless wear
 * off!`) end it — so a recast goes out the moment the server says the spell
 * is gone rather than on a fixed clock. The buff list is the authority for a
 * self blessing: the realm's start and stop sentences and the `st` sheet keep
 * it (`EffectTracker`), and a row is cast when the list does not show it or
 * the sheet's countdown has run out. A buff still listed past the duration
 * *measured* from this character's own earlier cast→wear-off pairs
 * (`Belongings` keeps it between sessions) plus slack, or `blessWatchdogMs`
 * before the first measurement, has `st` asked where the sheet prints the
 * spell's start, and is cast again only where the sheet cannot say. A party
 * member's wear-off lands on *their* screen, so that row runs on its own
 * `fallbackSeconds`. The realm's `Dur` column is never the clock: the hold it
 * gave a landed cast (2026-11-26) kept Festus's zeal and protection from evil
 * down half a minute after each wear-off message (2026-11-27).
 *
 * ## Order
 *
 * The list is priority order: when several blessings are down, index 0 is
 * recast first, and **one cast is proposed per pass** — the server refuses a
 * second spell in a round (`You have already cast a spell this round!`), so
 * proposing three at once buys two refusals out of the budget the fight is
 * fought with. Entries marked `prioritizeOverHeal` are proposed from
 * `urgent()`, which `SessionManager` consults *before* `AutoHeal`; the rest
 * from `onCharacter`, after the heal, the potion and the cures have had
 * their say. Self blessings outrank party ones, always: the caster that
 * keeps its own shield up is the one still standing to bless anybody else.
 *
 * ## Chosen rather than listed
 *
 * Under `spells.autoChooseBlessings` the self rows come from a
 * `BlessingSource` (`BlessingChoice`, todo 10) where it has chosen, and the
 * list's party rows are cast as they are (`entries`); the source is refreshed
 * on every character change and put down with this module.
 *
 * ## The peer protocol
 *
 * A blessing cast on a party member wears off on *their* screen, not this
 * one's, so a party target runs on its clock — unless both ends run
 * mudengine: `spells.notifyPartyOnWearOff` has the blessed character telepath
 * `@bless-expired <spell>` back to whoever cast it, and `onPeerExpired` marks
 * that member due now. Opt-in on the sending side, permission-gated on the
 * receiving side like every remote.
 *
 * `<short> <name>` for a party member and `<short>` bare for this
 * character — a targetless cast lands on the caster, and the realm's short
 * name is itself the command, never behind `c`: the wire types `swan` and
 * `mihe` bare (`castWord`). In the `probe` band out of combat and `combat` when the
 * entry allows it mid-fight, coalesced by the entry's spell — which is the
 * row's identity: the list holds one row per spell.
 *
 * ## Cast Until
 *
 * A self row with `until` is also cast while its spell is up, when the `abil`
 * list read behind the last cast shows the roll short (`RollReading`).
 */
import type { CommandQueue } from './CommandQueue';
import { canPayFor, manaAtLeast } from './mana';
import { t } from '../app/i18n';
import {
  buffNames,
  fightHere,
  NO_FIGHT_SIGNS,
  restingOrMeditating,
  ownAlignment,
  type ActiveBuff,
  type CharacterState,
  type FightSigns
} from '../../shared/character';
import {
  armourSpells,
  NO_ARMOUR_SPELLS,
  type ArmourRefusal,
  type ArmourSpells
} from '../../shared/armourSpells';
import {
  healthHeldAt,
  waitsOutTheRest,
  type BlessingConfig,
  type BlessingsDue,
  type BlessingSource,
  type SheetAsk
} from '../../shared/blessings';
import type { SpellsConfig } from '../../shared/config';
import { NO_NEGATE_DUE, type NegateDue } from '../../shared/cashRun';
import type { Block } from '../../shared/blocks';
import {
  gatedCast,
  OPEN_CAST_GATE,
  resolveSpell,
  sameSpell,
  spellCost,
  stamped,
  type CastGate
} from '../../shared/spellcraft';
import { keptByParts } from '../../shared/keptByParts';
import { whileResting } from '../../shared/pills';
import { wornOffSpells } from '../../shared/spell-messages';
import type { WorldSpell } from '../../shared/world';
import type { NoticeSink } from '../../shared/decisionSettings';
import { tuning } from '../app/tuning';
import type { SessionModule } from './Module';
import { PartySpellHold } from './PartySpellHold';
import { RollReading } from './RollReading';

/** Whether a cast confirmation's target is this character: `yourself`, `you` or its own name. */
function aimedAtSelf(target: string | undefined, before: CharacterState): boolean {
  if (target === undefined) return true;
  const lower = target.toLowerCase();
  return lower === 'yourself' || lower === 'you' || lower === (before.name?.toLowerCase() ?? null);
}

/** One key per blessing per person, so a party of four is four clocks. */
function clockKey(entry: BlessingConfig, target: string): string {
  return `${entry.spell.toLowerCase()}:${target.toLowerCase()}`;
}

/**
 * A party row's clock, with the coercion's own default behind the optional
 * field: `normalizeBlessings` always writes it for a party row, but the type
 * cannot say so, and an absent value must fail towards recasting late — the
 * wasteful direction — rather than every tick.
 */
function partyClockSeconds(entry: BlessingConfig): number {
  return entry.fallbackSeconds ?? 300;
}

/** No rows, one list for every read, since `armour` is kept by identity. */
const NO_ROWS: readonly BlessingConfig[] = [];

/** The armour spells kept up and left out, as the activity log records them; null for none of either. */
function armourWords(rows: ArmourSpells['rows'], passed: ArmourSpells['passed']): string | null {
  const kept = rows.map((row) => row.spell).join(', ');
  const left = passed
    .map(({ spell, why }) => t('automation.blessing.passedOne', { spell, why: armourWhy(why) }))
    .join('; ');
  return (
    [
      kept === '' ? null : t('automation.blessing.armourKept', { spells: kept }),
      left === '' ? null : t('automation.blessing.armourPassed', { spells: left })
    ]
      .filter((line) => line !== null)
      .join(' ') || null
  );
}

function armourWhy(why: ArmourRefusal): string {
  switch (why.kind) {
    case 'cancels':
      return t('automation.blessing.armourCancels', { other: why.other });
    case 'short':
      return t('automation.blessing.armourShort');
    case 'alignment':
      return t('automation.blessing.armourAlignment');
    default: {
      const never: never = why;
      return never;
    }
  }
}

/** What the clocks read besides their configuration, named (todo 760). */
export interface BlessingsDeps {
  /** The clock; `Date.now` when omitted. */
  readonly now?: () => number;
  /**
   * The observed duration of this character's own cast of a spell, in
   * seconds — `Belongings.recallSpellDuration`, read through a callback
   * so the store can arrive after construction. Null is *never measured*,
   * which falls back to `blessWatchdogMs`; omitted, nothing is.
   *
   * The one thing here that is genuinely not realm data: it is measured off
   * this character's own wire, which is why it stays its own callback while
   * the id and the abbreviation folded into `realmSpell`.
   */
  readonly learnedDuration?: (spell: string) => number | null;
  /**
   * The realm's own row for a spell it names, whole; omitted, the realm names
   * none.
   *
   * The entity rather than a projection of it. This module wanted two facts
   * off the same row — the id, to tell a configured `bles` from a recorded
   * `bless`, and the abbreviation, which is the word a cast sends — and was
   * given two callbacks for them; anything wanting a third would have got a
   * third. See `resolveSpell`.
   */
  readonly realmSpell?: (name: string) => WorldSpell | null;
  /**
   * Whether `st` prints this spell's start sentence while it is up
   * (`SpellLore.startOf`), so a sheet without it says the spell is off.
   * Omitted, the sheet speaks for no spell and the watchdog casts again.
   */
  readonly sheetLists?: (spell: string) => boolean;
  /**
   * Asks for the stat sheet about a buff listed past its watchdog
   * (`Routines.askSheetOverdue`). Omitted, `off`: the watchdog casts again.
   */
  readonly askSheet?: () => SheetAsk;
  /** Where a cast left to the sheet is said, once a buff (`.activity.log`). */
  readonly notice?: NoticeSink;
  /**
   * Whether the character is on the ground (`Grounded.down`). The tick
   * recasts from the last state it was handed, and a character down is
   * handed none, so it asks (todo 755). Required: a construction that forgot
   * it would read a character down as standing.
   */
  readonly onTheGround: () => boolean;
  /**
   * Whether a use that takes every spell off the character is next (a cash
   * run's token, `CashRun.negateDue`): out of a fight no self blessing is
   * cast until it has landed, since negate magic would take it off. A party
   * member's is cast as ever. Omitted, never.
   */
  readonly due?: NegateDue;
  /** The one heal, blessing or cure a round, asked at the send (`CastRound`); omitted, none. */
  readonly castGate?: CastGate;
  /**
   * The self rows `autoChooseBlessings` chose (`BlessingChoice`), refreshed on
   * every character change and put down with this module; omitted, the list
   * always.
   */
  readonly source?: BlessingSource;
  /**
   * A fight the state stopped showing (`fightHere`): a heal's `*Combat Off*`
   * clears the flag while the monster goes on swinging (todo 131). Omitted,
   * the state alone.
   */
  readonly signs?: FightSigns;
}

export class Blessings implements SessionModule, BlessingsDue {
  private timer: NodeJS.Timeout | null = null;
  private state: CharacterState | null = null;
  /** When each clock last had its cast sent — `clockKey` → epoch ms. */
  private readonly proposedAt = new Map<string, number>();
  /** When each party clock last saw its cast *confirmed* — `clockKey` → epoch ms. */
  private readonly castAt = new Map<string, number>();
  /** Party clocks a peer notification has marked due right now. */
  private readonly dueNow = new Set<string>();
  /**
   * The party cast last sent, which a targetless failure or a refusal is
   * about: `You attempt to cast bless, but fail.` names nobody, so it is
   * matched to the cast that went out (todo 80).
   */
  private lastPartyCast: { key: string; spell: string } | null = null;
  /**
   * When this module last sent a cast, module-wide: one blessing
   * at a time, so a caster with three down works through them in priority
   * order at the pace the server confirms them rather than as one burst two
   * thirds of which is refused.
   */
  private lastProposalAt = 0;
  /**
   * When `st` was last asked about each self blessing still listed past its
   * watchdog (`clockKey` → epoch ms). The sheet takes an ended buff off the
   * list; one it keeps waits a watchdog more from the ask.
   */
  private readonly sheetAskedAt = new Map<string, number>();
  /** The buff, by its `appliedAt`, each self clock last said it left to the sheet. */
  private readonly saidLeft = new Map<string, number>();
  /** The clocks recorded as waiting out the current rest; the first prints the one line for all. */
  private readonly saidRest = new Set<string>();
  /** The self clocks recorded as waiting for health to fall under their row's line. */
  private readonly saidHealth = new Set<string>();
  /** The armour spells last recorded, so a change is recorded once. */
  private saidArmour: string | null = null;

  private readonly now: () => number;
  private readonly learnedDuration: (spell: string) => number | null;
  private readonly realmSpell: (name: string) => WorldSpell | null;
  private readonly sheetLists: (spell: string) => boolean;
  private readonly askSheet: () => SheetAsk;
  private readonly notice: NoticeSink | null;
  private readonly partyHold = new PartySpellHold((spell) =>
    this.notice?.(t('automation.blessing.partyHeld', { spell }), 'boss-flag')
  );
  private readonly onTheGround: () => boolean;
  private readonly due: NegateDue;
  private readonly gate: CastGate;
  private readonly source: BlessingSource | null;
  private readonly signs: FightSigns;
  /** Whether a row's spell rolled what its `until` asks for. */
  private readonly rolls: RollReading;

  constructor(
    private config: SpellsConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    deps: BlessingsDeps
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.learnedDuration = deps.learnedDuration ?? (() => null);
    this.realmSpell = deps.realmSpell ?? (() => null);
    this.sheetLists = deps.sheetLists ?? (() => false);
    this.askSheet = deps.askSheet ?? (() => 'off');
    this.notice = deps.notice ?? null;
    this.onTheGround = deps.onTheGround;
    this.due = deps.due ?? NO_NEGATE_DUE;
    this.gate = deps.castGate ?? OPEN_CAST_GATE;
    this.source = deps.source ?? null;
    this.signs = deps.signs ?? NO_FIGHT_SIGNS;
    this.rolls = new RollReading(queue, {
      now: this.now,
      notice: this.notice,
      realmSpell: this.realmSpell
    });
    // The toolbar's Auto-Bless switch, under the master one — as `configure`
    // folds it, so the first pass and every later one agree.
    this.enabled = enabled && config.autoBless;
  }

  /**
   * The rows kept up: with `autoChooseBlessings` on and a choice made, the
   * chosen self rows and the list's party rows as they are; otherwise the
   * list. The chosen self rows replace the list's, which were candidates. The
   * armour spells of the book that cancel none of them come last, each under
   * its own mana floor (`armourSpells`).
   */
  entries(): readonly BlessingConfig[] {
    const picked = this.picked();
    const listed = this.config.blessings;
    const kept =
      picked === null ? listed : [...picked, ...listed.filter((row) => row.target !== 'self')];
    const armour = this.armourKept().rows;
    return armour.length === 0 ? kept : [...kept, ...armour];
  }

  /** The self rows Auto-Choose Bless Spells picked; null with it off or nothing chosen. */
  private picked(): readonly BlessingConfig[] | null {
    return this.config.autoChooseBlessings ? (this.source?.chosen() ?? null) : null;
  }

  /** The armour spells kept up behind the chosen rows, or the list's; none with their switch off. */
  private armourKept(): ArmourSpells {
    const state = this.state;
    if (state === null || !this.config.armourSpells) return NO_ARMOUR_SPELLS;
    return this.armour(
      this.picked() ?? this.config.blessings,
      state.spellbook,
      state.progress.level,
      state.buffs,
      state.name,
      state.online,
      this.config.autoChooseBlessings ? (this.source?.standing() ?? NO_ROWS) : NO_ROWS
    );
  }

  /** `armourSpells`, kept by what it reads and made again with the settings, as `heldBuff` is. */
  private armour = this.keptArmour();

  private keptArmour(): (
    kept: readonly BlessingConfig[],
    book: CharacterState['spellbook'],
    level: number | null,
    buffs: CharacterState['buffs'],
    name: CharacterState['name'],
    online: CharacterState['online'],
    floors: readonly BlessingConfig[]
  ) => ArmourSpells {
    return keptByParts(2, (kept, book, level, buffs, name, online, floors) => {
      const { rows, passed } = armourSpells({
        book,
        level,
        alignment: ownAlignment({ name, online }),
        buffs,
        kept,
        own: this.config.blessings,
        minMana: this.config.armourMinMana,
        spellOf: this.realmSpell
      });
      // Under Auto-Choose, never below the mana its heals are kept back by.
      const floorOf = (spell: string): number =>
        floors.find((each) => each.spell === spell)?.minMana ?? 0;
      return {
        rows: rows.map((row) => ({ ...row, minMana: Math.max(row.minMana, floorOf(row.spell)) })),
        passed
      };
    });
  }

  /** Records which armour spells are kept up, and which are not and why, when that changes. */
  private recordArmour(): void {
    const { rows, passed } = this.armourKept();
    const said = armourWords(rows, passed);
    if (said === this.saidArmour) return;
    this.saidArmour = said;
    if (said !== null) this.notice?.(said, 'bless-armour');
  }

  /**
   * The mana floor (the row's `minMana`) above which a lapse of `spell` on
   * this character is cast again mid-fight, or null where it is not: no self
   * row kept up that may be cast in combat, or the switch off. A simulated
   * fight (`FightSetup`) recasts by it and loses the rest.
   */
  recastFloor(spell: string): number | null {
    if (!this.enabled) return null;
    const row = this.entries().find(
      (each) => each.target === 'self' && each.inCombat && this.same(spell, each.spell)
    );
    return row?.minMana ?? null;
  }

  /**
   * Whether a wire spelling and a configured one name the same spell: the
   * realm accepts `bles` and prints `bless` (`sameSpell`, `spellcraft.ts`).
   */
  private same(wire: string, configured: string): boolean {
    return sameSpell(wire, configured, this.state?.spellbook, this.realmSpell);
  }

  configure(config: SpellsConfig, enabled: boolean): void {
    this.config = config;
    // The toolbar's Auto-Bless switch, under the master one: off, nothing
    // here is proposed, and the list stays as the player wrote it.
    this.enabled = enabled && config.autoBless;
    this.heldBuff = this.keptHeld();
    this.armour = this.keptArmour();
    this.arm();
  }

  reset(): void {
    this.heldBuff = this.keptHeld();
    this.armour = this.keptArmour();
    this.saidArmour = null;
    this.proposedAt.clear();
    this.castAt.clear();
    this.sheetAskedAt.clear();
    this.saidLeft.clear();
    this.saidRest.clear();
    this.saidHealth.clear();
    this.dueNow.clear();
    this.lastPartyCast = null;
    this.lastProposalAt = 0;
    this.rolls.reset();
    this.partyHold.reset();
    this.source?.reset();
    this.stop();
  }

  /**
   * The blocks this module reads, handed the state as it stood **before** the
   * block was applied — which is what makes the wear-off notification
   * possible at all: the buff about to be removed is still on the list, and
   * it is the only record of who cast it.
   */
  onBlock(block: Block, before: CharacterState): void {
    // The clocks below are facts about the realm and run whatever the switch
    // says; only the telepath to the caster is a send, so only it is withheld.
    if (block.type === 'user-buff-expired') {
      if (this.enabled) this.notifyCaster(wornOffSpells(block.groups), before);
      return;
    }
    /*
     * A cast failed, so the shield it was meant to renew is still down. The
     * self-cast confirmation is what stops a recast (the buff appears on the
     * list); a failure is the opposite fact and must not be waited out on the
     * retry floor. Clearing this spell's `proposedAt` lets the next pass
     * propose it again — paced to one cast per `blessCooldownMs` by
     * `lastProposalAt`, so a spell that keeps failing is retried each round,
     * not each status line. A party cast's clock started when it was sent,
     * so a failure takes that start back and the member is due again on the
     * retry floor. A cast the server refused for the round is given back by
     * the cast gate (`CastRound`), for every caster alike.
     */
    if (block.type === 'spell-failed') {
      const spell = block.groups['spell']?.trim();
      if (spell === undefined || block.groups['target'] !== undefined) return;
      this.undoPartyCast(spell);
      for (const entry of this.entries()) {
        if (entry.target === 'self' && this.same(spell, entry.spell)) {
          this.proposedAt.delete(clockKey(entry, '@self'));
        }
      }
      return;
    }

    /*
     * This character's own cast landing on a party member restarts that
     * member's clock from the confirmation. The clock already started when
     * the cast was sent (`enqueue`), because some spells' confirmation names
     * nobody (`angelic halo`'s is realm message data): timed only from a
     * confirmation, such a member was due again on every retry floor while
     * the rest of the party went without. MudPlay 3.157.4 fixed the same.
     */
    if (block.type === 'spell-cast' && block.groups['caster'] === 'You') {
      // A cast of this character's landed: whatever was outstanding is answered.
      this.lastPartyCast = null;
      const spell = block.groups['spell']?.trim();
      const target = block.groups['target'];
      if (!spell || target === undefined) return;
      if (aimedAtSelf(target, before)) return;
      for (const entry of this.entries()) {
        if (entry.target !== 'party' || !this.same(spell, entry.spell)) continue;
        const key = clockKey(entry, target);
        this.castAt.set(key, block.at);
        this.dueNow.delete(key);
      }
    }
  }

  /**
   * Takes back the clock the last party cast started when it was sent, for a
   * failure of that spell. Once: the next failure is about a later cast.
   */
  private undoPartyCast(spell: string): void {
    const last = this.lastPartyCast;
    this.lastPartyCast = null;
    // Another spell's failure is a later cast's: the party cast was answered before it.
    if (last === null || !this.same(spell, last.spell)) return;
    this.castAt.delete(last.key);
  }

  /**
   * A party member this character blessed says the spell has worn off —
   * `@bless-expired <spell>`, relayed by `Remotes` after the per-player
   * permission gate. Matched through the realm's spell table as well as by
   * the words, because the other end says the spelling *its* wire printed.
   */
  onPeerExpired(from: string, spell: string): void {
    // Recorded with the switch off too; `check` proposes nothing while it is.
    for (const entry of this.entries()) {
      if (entry.target !== 'party') continue;
      if (!this.same(spell, entry.spell)) continue;
      const key = clockKey(entry, from);
      this.dueNow.add(key);
      this.castAt.delete(key);
      this.proposedAt.delete(key);
    }
    this.check();
  }

  /**
   * The pass `SessionManager` runs *before* `AutoHeal`: only the entries
   * marked `prioritizeOverHeal`, so the shield a caster dies without goes out
   * ahead of the heal when both are due. Self targets only — a party
   * blessing never outranks this character's own heal.
   */
  urgent(state: CharacterState): void {
    this.state = state;
    // The master switch, here as at every other entry point: `SessionManager`
    // has no outer gate around these calls, so a pass that skipped this check
    // would cast with automation off.
    if (!this.enabled || state.phase !== 'in-game') return;
    this.propose(state, true);
  }

  onCharacter(state: CharacterState): void {
    this.state = state;
    this.source?.refresh(state);
    if (state.phase !== 'in-game') {
      this.stop();
      return;
    }
    this.arm();
    if (this.enabled) this.recordArmour();
    this.check();
  }

  dispose(): void {
    this.source?.reset();
    this.stop();
  }

  /** One pass over the list; the interval calls it, and so does every state change. */
  check(): void {
    const state = this.standingInRealm();
    if (state !== null) this.propose(state, false);
  }

  /**
   * The state to propose from, or null: switched on, in the realm and not on
   * the ground. One gate for the tick and for `check`, which a peer's
   * `@bless-expired` reaches through `Remotes` ahead of the session's own
   * (todo 760): the two copies had drifted, and only the tick asked.
   */
  private standingInRealm(): CharacterState | null {
    const state = this.state;
    if (!this.enabled || !state || state.phase !== 'in-game' || this.onTheGround()) return null;
    return state;
  }

  /**
   * At most one proposal per pass, first due entry in list order wins.
   *
   * The urgent pass takes only the prioritized entries and the normal pass
   * only the rest, so an entry is considered exactly once per state change —
   * on whichever side of the heal its flag puts it.
   */
  private propose(state: CharacterState, prioritized: boolean): void {
    const now = this.now();
    // A Cast Until row is attended inside the casting pace too: its roll is
    // asked for right behind the cast, and a short roll is cast again on the
    // answer. Cretin's `abil` went 6 to 7s behind each `flux` (OCI, 2026-12-12).
    const paced = now - this.lastProposalAt < tuning().spells.blessCooldownMs;
    if (!restingOrMeditating(state.vitals)) this.saidRest.clear();

    for (const entry of this.entries()) {
      if (entry.prioritizeOverHeal !== prioritized) continue;
      if (entry.target !== 'self') continue;
      if (paced && entry.until === undefined) continue;
      if (this.castSelf(entry, state, now, paced)) return;
    }
    if (paced) return;
    /*
     * Party blessings are strictly below every self blessing, whatever the
     * flags say: they are considered only after both passes' self entries
     * have found nothing to do, which the normal pass is the tail of.
     */
    if (prioritized) return;
    for (const entry of this.entries()) {
      if (entry.target !== 'party') continue;
      if (this.castParty(entry, state, now)) return;
    }
  }

  /** The self rows about to be cast (`BlessingsDue`); none with the switch off. */
  selfDue(state: CharacterState): readonly string[] {
    if (!this.enabled) return [];
    const now = this.now();
    return this.entries()
      .filter((entry) => entry.target === 'self' && this.selfRowDue(entry, state, now))
      .map((entry) => entry.spell);
  }

  /**
   * The spells of the self rows a cast is about to go out for with no fight
   * here: down, affordable, not waiting out a rest and not cast within the
   * retry floor. Narrower than `selfDue`, which counts a buff still up: a walk
   * in the dark waits for one that gives light (`walk/LightBlessing.ts`).
   */
  comingUp(state: CharacterState): readonly WorldSpell[] {
    if (!this.enabled || this.due.negateDue || this.onTheGround()) return [];
    const now = this.now();
    return this.entries().flatMap((entry) => {
      if (entry.target !== 'self' || this.heldAs(entry, state) !== undefined) return [];
      if (!this.selfRowDue(entry, state, now) || waitsOutTheRest(entry, state)) return [];
      if (this.castLately(clockKey(entry, '@self'), now)) return [];
      const found = resolveSpell(entry.spell, state.spellbook, this.realmSpell);
      return canPayFor(state, spellCost(found)) ? (this.realmSpell(entry.spell) ?? []) : [];
    });
  }

  /** Whether the clock's cast went out within the retry floor. */
  private castLately(key: string, now: number): boolean {
    return now - (this.proposedAt.get(key) ?? 0) < tuning().spells.blessRetryMs;
  }

  /** `wanted`, and health under the row's `belowHealth` where it states one. */
  private selfRowDue(entry: BlessingConfig, state: CharacterState, now: number): boolean {
    return this.wanted(entry, state, now) && healthHeldAt(entry, state) === null;
  }

  /**
   * Whether a self row's mana floor is met and its blessing is down, lapsed,
   * or up with a roll short of the row's `until`. A row asking for more than
   * its spell rolls is never due.
   */
  private wanted(entry: BlessingConfig, state: CharacterState, now: number): boolean {
    if (!manaAtLeast(state, entry.minMana) || this.rolls.outOfReach(entry, state)) return false;
    const held = this.heldAs(entry, state);
    return (
      held === undefined || this.lapsed(held, entry, now) || this.rolledShort(entry, held, state)
    );
  }

  private rolledShort(entry: BlessingConfig, held: ActiveBuff, state: CharacterState): boolean {
    return this.rolls.roll(entry, clockKey(entry, '@self'), held, state) === 'short';
  }

  /**
   * The buff a self row is up as, under its name or any other the
   * establishing sentence could have meant: `You feel lucky!` is five spells,
   * and a configured `bless` is up whichever of them the server applied.
   */
  private heldAs(entry: BlessingConfig, state: CharacterState): ActiveBuff | undefined {
    return this.heldBuff(state.buffs, entry.spell, this.state?.spellbook);
  }

  /**
   * `heldAs` for a list of buffs, a row's spell and the book `same` reads,
   * kept by them: asked three times a row on every update, each a walk of the
   * book for every name of every buff, it was 9% of what the modules did with
   * one (Festus's 96 minutes, 2026-12-14). A row for each self blessing; made
   * again on `reset` and `configure`, since the realm `same` reads is no part.
   */
  private heldBuff = this.keptHeld();

  private keptHeld(): (
    buffs: CharacterState['buffs'],
    spell: string,
    book: CharacterState['spellbook'] | undefined
  ) => ActiveBuff | undefined {
    return keptByParts(16, (buffs, spell, _book) =>
      buffs.find((buff) => buffNames(buff).some((name) => this.same(name, spell)))
    );
  }

  /**
   * Proposes one self recast if this entry is due; true when it did. `paced`
   * is inside `blessCooldownMs` of the last cast, where only a roll read short
   * is cast: the server's one cast a round (`CastRound`) is what holds it.
   */
  private castSelf(
    entry: BlessingConfig,
    state: CharacterState,
    now: number,
    paced: boolean
  ): boolean {
    const fighting = fightHere(state, this.signs, now);
    // `@self`, not this character's name: a self cast goes out bare, so it
    // needs no name at all, and `@` keeps the clock apart from any party
    // member's — a player name cannot start with it.
    const key = clockKey(entry, '@self');
    const held = this.heldAs(entry, state);
    this.rolls.attend(entry, key, held, state, !fighting || entry.inCombat);
    if (fighting && !entry.inCombat) return false;
    // Negate magic lands on this character only; mid-fight the round's blessing goes as ever.
    if (!fighting && this.due.negateDue) return false;
    if (!this.wanted(entry, state, now)) return false;
    if (this.waitsHealth(entry, state, key)) return false;
    if (this.waitsOutRest(entry, state, key, entry.spell)) return false;
    // A short roll was read off a list newer than the last cast, so that cast
    // is answered: neither its retry floor nor the sheet's word on a buff
    // still listed holds the next one.
    if (held !== undefined && this.rolledShort(entry, held, state)) {
      return this.enqueue(entry, null, state, key, now);
    }
    if (paced) return false;

    // The last proposal may still be queued, in flight, or refused; a
    // confirmation resets nothing here — the buff appearing on the list is
    // what stops the recast — so an unconfirmed cast is retried on the
    // cures' own cadence rather than every state change.
    if (this.castLately(key, now)) return false;
    if (this.leftToSheet(entry, state, key, now)) return false;

    return this.enqueue(entry, null, state, key, now);
  }

  /**
   * A buff still listed past its watchdog with no countdown: where `st` prints
   * the spell's start, the sheet is asked for instead of the cast, and the
   * buff waits a watchdog more from the ask. A sheet without the start takes
   * the buff off the list, and the row is cast then. Soul's protection from
   * evil was cast every 45s on a duration kept too short, and each cast
   * renewed the spell before a wear-off could correct it (2026-11-23 to 26).
   */
  private leftToSheet(
    entry: BlessingConfig,
    state: CharacterState,
    key: string,
    now: number
  ): boolean {
    const held = this.heldAs(entry, state);
    if (held === undefined || held.expiresAt !== undefined) return false;
    // The buff's own names only, as the sheet reading asks: a sheet cannot drop what it cannot name.
    if (!buffNames(held).some((name) => this.sheetLists(name))) return false;
    const ask = this.askSheet();
    if (ask === 'off') return false;
    // `soon`: a sheet asked for a moment ago may not have this buff's answer, so no wait starts.
    if (ask === 'asked') this.sheetAskedAt.set(key, now);
    if (this.saidLeft.get(key) !== held.appliedAt) {
      this.saidLeft.set(key, held.appliedAt);
      this.notice?.(t('automation.blessing.leftToSheet', { spell: entry.spell }), 'bless');
    }
    return true;
  }

  /**
   * A due row not cast while resting, with the character resting or
   * meditating and nothing here that could be fought: printed once a rest for
   * all rows and recorded once for each (`propose` forgets both when the rest
   * ends), and cast when the rest ends or a monster comes in. The row stays in
   * `selfDue`, so an item whose blessing its cast would take off still waits
   * for it.
   */
  private waitsOutRest(
    entry: BlessingConfig,
    state: CharacterState,
    key: string,
    cast: string
  ): boolean {
    if (!waitsOutTheRest(entry, state)) return false;
    if (!this.saidRest.has(key)) {
      if (this.saidRest.size === 0)
        this.notice?.(t('automation.blessing.allWaitOutRest'), 'bless', {
          topic: 'bless-rest',
          look: 'rest',
          text: t('pills.blessWaits'),
          end: whileResting(state)
        });
      this.saidRest.add(key);
      this.notice?.(t('automation.blessing.waitsOutRest', { spell: cast }), 'bless-waits-rest');
    }
    return true;
  }

  /**
   * A wanted self row held while health is at or over its `belowHealth`
   * (issue 33): recorded once each time health climbs back over the line.
   */
  private waitsHealth(entry: BlessingConfig, state: CharacterState, key: string): boolean {
    const share = healthHeldAt(entry, state);
    if (share === null || entry.belowHealth === undefined) {
      this.saidHealth.delete(key);
      return false;
    }
    if (!this.saidHealth.has(key)) {
      this.saidHealth.add(key);
      this.notice?.(
        t('automation.blessing.waitsForHealth', {
          spell: entry.spell,
          percent: Math.round(share * 100),
          below: Math.round(entry.belowHealth * 100)
        }),
        'bless-waits-health'
      );
    }
    return true;
  }

  /** Proposes one party recast if any member is due; true when it did. */
  private castParty(entry: BlessingConfig, state: CharacterState, now: number): boolean {
    if (fightHere(state, this.signs, now) && !entry.inCombat) return false;
    if (!manaAtLeast(state, entry.minMana)) return false;

    const self = (state.name ?? '').toLowerCase();
    for (const member of state.party.members) {
      if (member.invited || member.name.toLowerCase() === self) continue;
      const key = clockKey(entry, member.name);
      if (!this.partyDue(key, entry, now)) continue;
      if (this.waitsOutRest(entry, state, key, `${entry.spell} ${member.name}`)) continue;
      if (this.castLately(key, now)) continue;
      /*
       * Mana is one pool, so a blessing this character cannot pay for is one
       * it cannot pay for on anybody. Stopping is the honest answer; walking
       * the rest of the roster would send the same refusal once per member.
       */
      return this.enqueue(entry, member.name, state, key, now);
    }
    return false;
  }

  /**
   * Whether a buff this character holds has outlived its watchdog.
   *
   * The clock runs from the cast confirmation, not from the proposal, or from
   * the last `st` asked about it (`leftToSheet`), and a wear-off the client
   * read has already taken the buff off the list — this is only the watchdog
   * for the endings it did not read. Its length is the
   * duration measured from earlier cast→wear-off pairs plus slack, so the
   * frame gets to speak first, and the shipped default before anything has
   * been measured. Looked up under both spellings, because the buff carries
   * the wire's and the row carries the player's.
   */
  private lapsed(buff: ActiveBuff, entry: BlessingConfig, now: number): boolean {
    /*
     * The server's own countdown wins where it stated one — Paramud's `st`
     * timer, attributed to this buff by the tracker. It is a live statement
     * rather than a guess from the unmeasured `Dur` column, so it is trusted
     * outright: the recast goes out within a second of the real expiry. This
     * is what the todo asked for — *use the st time if available.*
     */
    // Cast again while up (`until`), the buff keeps the first cast's start and
    // countdown, so the watchdog runs from the send instead.
    const recast = this.rolls.lastSent(clockKey(entry, '@self'));
    if (buff.expiresAt !== undefined && recast <= buff.appliedAt) return now >= buff.expiresAt;
    const learned = this.learnedDuration(buff.spell) ?? this.learnedDuration(entry.spell);
    const watchdogMs =
      learned !== null && learned > 0
        ? learned * 1000 * (1 + tuning().spells.blessSlack)
        : tuning().spells.blessWatchdogMs;
    const asked = this.sheetAskedAt.get(clockKey(entry, '@self')) ?? 0;
    return now - Math.max(buff.appliedAt, asked, recast) >= watchdogMs;
  }

  /**
   * A party member is due on the peer event, and otherwise on the clock —
   * which starts at zero, so a member never blessed is due on first sight:
   * the party formed and the blessing is the point.
   */
  private partyDue(key: string, entry: BlessingConfig, now: number): boolean {
    if (this.dueNow.has(key)) return true;
    const cast = this.castAt.get(key) ?? 0;
    return now - cast >= partyClockSeconds(entry) * 1000;
  }

  /**
   * A null target is this character: cast bare, which lands on the caster.
   *
   * Returns whether anything was proposed. A blessing that cannot be paid for
   * is not one, and **no clock is spent on it**: `proposedAt` is set only
   * when a cast is sent, so the recast goes out on the first status line
   * that can afford it rather than waiting out `blessRetryMs` afterwards. The
   * captured failure this closes is `way of the owl` at `KAI=1` for a spell
   * costing 2 — the server answering `You do not have enough mana to cast that
   * spell.` in the room, every time the clock came round.
   */
  private enqueue(
    entry: BlessingConfig,
    target: string | null,
    state: CharacterState,
    key: string,
    now: number
  ): boolean {
    const found = resolveSpell(entry.spell, state.spellbook, this.realmSpell);
    if (!canPayFor(state, spellCost(found))) return false;
    if (this.partyHold.holds(state, found.realm, entry.spell)) return false;
    const word = found.word;
    this.queue.enqueue({
      command: target === null ? word : `${word} ${target}`,
      // Mid-fight a recast competes for the round like a heal; idle it is the
      // least urgent thing in the client, below walking and the player.
      priority: state.inCombat ? 'combat' : 'probe',
      coalesceKey: `blessing:${key}`,
      decision: 'bless',
      expiresAt: now + tuning().spells.buffExpiresMs,
      reason: t('automation.blessing.reason', { name: entry.spell }),
      // The clocks are spent when the cast leaves, so one held for the round
      // is proposed again rather than waiting out `blessRetryMs`.
      ...gatedCast(this.gate, found.configured, () => this.spend(entry, target, key))
    });
    return true;
  }

  /**
   * The cast left: its clocks start. Returns what puts them back as they
   * were, for a cast the server threw away unread (a stun, 2026-12-10), which
   * is then due again as if it had never gone.
   */
  private spend(entry: BlessingConfig, target: string | null, key: string): () => void {
    const sentAt = this.now();
    const before = {
      lastProposalAt: this.lastProposalAt,
      lastPartyCast: this.lastPartyCast,
      dueNow: this.dueNow.has(key)
    };
    const proposed = stamped(this.proposedAt, key, sentAt);
    const rolled =
      target === null && entry.until !== undefined ? this.rolls.castSent(key, sentAt) : null;
    this.lastProposalAt = sentAt;
    // A party clock runs from the send until a confirmation restarts it
    // or a failure takes it back (`onBlock`).
    const cast = target === null ? null : stamped(this.castAt, key, sentAt);
    if (target !== null) this.dueNow.delete(key);
    const sent = target === null ? null : { key, spell: entry.spell };
    this.lastPartyCast = sent;
    return () => {
      proposed();
      rolled?.();
      // Due on the peer's word again only while no answer has restarted the clock.
      if (before.dueNow && this.castAt.get(key) === sentAt) this.dueNow.add(key);
      cast?.();
      if (this.lastProposalAt === sentAt) this.lastProposalAt = before.lastProposalAt;
      // A self cast leaves it cleared: an answer clears it too, and the two read alike.
      if (sent !== null && this.lastPartyCast === sent) this.lastPartyCast = before.lastPartyCast;
    };
  }

  /**
   * The wear-off notification: the buff that just ended was cast by a party
   * member, so tell their client — `/<caster> @bless-expired <spell>` — and
   * let it recast on the event instead of its clock. Only with the switch on,
   * and only while the caster is still a listed member: a telepath to
   * somebody who left the party is a stranger's screen written on unasked.
   * `ended` is every spell the wear-off sentence could be (`wornOffSpells`),
   * and the telepath names the one on the list.
   */
  private notifyCaster(ended: readonly string[], before: CharacterState): void {
    if (!this.config.notifyPartyOnWearOff) return;
    const held = before.buffs.find((buff) => ended.some((name) => this.same(buff.spell, name)));
    const caster = held?.by ?? null;
    if (held === undefined || caster === null) return;
    const spell = held.spell;
    const still = before.party.members.some(
      (member) => !member.invited && member.name.toLowerCase() === caster.toLowerCase()
    );
    if (!still) return;
    this.queue.enqueue({
      command: `/${caster} @bless-expired ${spell}`,
      priority: 'probe',
      coalesceKey: `bless-expired:${caster.toLowerCase()}:${spell.toLowerCase()}`,
      decision: 'bless-expired-notify',
      expiresAt: this.now() + tuning().spells.buffExpiresMs,
      reason: t('automation.blessing.notifyReason', { caster, spell })
    });
  }

  private arm(): void {
    if (this.timer !== null) return;
    if (!this.enabled || this.entries().length === 0) return;
    this.timer = setInterval(() => {
      /*
       * The clock tick runs both passes back to back — an idle character gets
       * no state changes, and a prioritized entry must not be one only a
       * fight can recast. Priority against the heal is meaningless on a tick
       * where nothing else is being decided.
       */
      const state = this.standingInRealm();
      if (state === null) return;
      this.propose(state, true);
      this.propose(state, false);
    }, tuning().spells.buffTickMs);
    // Never hold the process open for a clock nobody is watching.
    this.timer.unref?.();
  }

  private stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
