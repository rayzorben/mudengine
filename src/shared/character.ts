/**
 * What the client believes about the character and the room it is standing in.
 *
 * Derived entirely from parsed blocks — the client never asks the server a
 * question to populate this, it only listens. Everything is nullable and
 * timestamped, because at any moment most of it is *unknown* rather than zero:
 * a freshly connected client knows nothing, and a level-1 warrior genuinely has
 * no mana. Rendering an unknown as `0` is how a HUD lies.
 *
 * Dependency-free: the main process derives it, the renderer draws it.
 */
import type { Appearance } from './appearance';
import type { Sight } from './light';
import type { RoomSurvey } from './survey';
import type { Alignment } from './alignment';
import type { Loadout } from './gear';
import type { Stash } from './stash';
import type { Corpses } from './corpses';
import type { DeathPiles } from './deathPile';
import type { HeldLoots } from './heldLoot';
import type { PersonalSpawns } from './personalSpawns';
import type { AlignmentCost, MobDisposition, Standing } from './mobs';
import type {
  CurrencyEntity,
  ExitEntity,
  ItemEntity,
  MobEntity,
  NpcEntity,
  PlayerEntity
} from './entities';
import type { ExperienceTable } from './experience';
import type {
  PassageRoom,
  Direction,
  RoomCommand,
  SpellStoppers,
  WorldLair,
  WorldShop,
  WorldSpell
} from './world';
import type { WoundBand } from './wounds';
import type { StatedSheet } from './stated';
import type { TrainedAttribute } from './training';
import { NO_TALLY, type CombatTally } from './tally';

/**
 * Where the session is in the login sequence.
 *
 * The status line is the discriminator — nothing else reliably separates "at a
 * menu" from "in the realm", which is why both reference clients ended up
 * keying on it.
 */
export type SessionPhase =
  /** Connected, nothing recognised yet. */
  | 'unknown'
  /** A login or menu prompt has been seen. */
  | 'authenticating'
  /** A status line has been seen: we are in the game. */
  | 'in-game';

/**
 * Whether this character is moving unseen.
 *
 * Its own state rather than a boolean on `Vitals`, because it has three
 * meaningful values and a boolean can only hold two: `sneaking` and `seen` are
 * both things the server has *said*, and `unknown` is the ordinary case of
 * nobody having tried. A rule that guards on "am I sneaking" must not fire
 * because nothing has happened yet.
 *
 * It matters for play: sneaking is what decides whether the things in the next
 * room notice you arrive.
 */
export type Stealth = 'unknown' | 'sneaking' | 'seen';
export const STEALTH_STATES: readonly Stealth[] = ['unknown', 'sneaking', 'seen'];

/**
 * Whether the server has said a condition is on this character.
 *
 * Three-state like `Stealth`, and for the same reason: `unknown` is nobody
 * having said, which is the state at every login and is not `no`. `yes` is the
 * onset sentence (`You are blind.`), `no` the one that ends it (`You can see
 * again!`); nothing else moves either, so a cure that the server answers with
 * nothing leaves the flag where it was — honest, and the reason `Cures` casts
 * once per onset rather than once per status line.
 */
export type Affliction = 'unknown' | 'yes' | 'no';
export const AFFLICTION_STATES: readonly Affliction[] = ['unknown', 'yes', 'no'];

/** The four conditions the corpus has sentences for, on and off. */
export interface Afflictions {
  blind: Affliction;
  poisoned: Affliction;
  diseased: Affliction;
  /**
   * Held where the character stands, by anything — paralysis (`Your legs are
   * paralyzed!`), a knockdown (`You are flat on your back!`), webbing, a net,
   * a chain, a roar. One flag rather than one per effect, because the server
   * keeps one: `ActionFigure.CheckForHoldPerson` asks whether any active spell
   * grants `HoldPerson` (74) and refuses the move, and `holdsMovement` is that
   * same ability row read off the realm's own spell table. The two sentences
   * fixed in the server's code reach it through `patterns.ts`; the twenty the
   * realm states as message data reach it through the spell message table.
   * Ended by `You can move again!`, by the holding spell's own wear-off, or by
   * a step that lands — see `stoodUp`.
   */
  held: Affliction;
  /**
   * Confused: every command has a chance of being thrown away before the
   * server reads it (`ActionFigure.CheckConfusion`, todo 05). Read from the
   * realm's `Confusion` rows both ways, from `You are confused!`, and from
   * the fumble itself, which proves it.
   */
  confused: Affliction;
  /**
   * Afraid: on every spell tick the effect is up, a roll shoves the character
   * through a random exit it could walk (`Spell.cs`, `GMUDAbilityType.Fear`),
   * and the server prints only the room it lands in. Set by the landing of a
   * spell whose row carries `Fear` (60), and cleared by that spell's wear-off
   * message (todo 66).
   */
  afraid: Affliction;
}

export const NO_AFFLICTIONS: Afflictions = {
  blind: 'unknown',
  poisoned: 'unknown',
  diseased: 'unknown',
  held: 'unknown',
  confused: 'unknown',
  afraid: 'unknown'
};

/** Every condition by name, the runtime half of `Afflictions`. */
export const AFFLICTION_NAMES = Object.keys(NO_AFFLICTIONS) as ReadonlyArray<keyof Afflictions>;

/** What a death leaves: `Player.Killed` ends every spell effect (`RemoveSpellAbilities`, `Player.cs:1503`), so each condition is `no`. */
export const AFFLICTIONS_ENDED: Afflictions = {
  blind: 'no',
  poisoned: 'no',
  diseased: 'no',
  held: 'no',
  confused: 'no',
  afraid: 'no'
};

/**
 * A duration spell the wire has confirmed on this character.
 *
 * Established by the cast confirmation — `You cast bless on yourself!`,
 * `Naji casts bless on you!` — which is the one onset signal the wire frames
 * and names: the per-spell onset sentences (`You feel protected!`) are realm
 * message data that none of the three realm databases on hand export, so they
 * cannot be enumerated and are deliberately not matched. Ended by the wear-off
 * frames (`user-buff-expired`), by dying, or by leaving the realm.
 *
 * **No duration is carried, because the wire never states one.** The realm's
 * own `Dur` column is in units nothing has measured, so how long a buff is
 * trusted to last is configuration (`BlessingConfig.fallbackSeconds`) — the
 * player's knowledge, exactly as a threshold is — and `Blessings` compares it
 * against `appliedAt`. A wear-off the client can read ends the buff sooner and
 * more honestly than any clock.
 */
export interface ActiveBuff {
  /** The spell's name as the cast confirmation printed it. */
  spell: string;
  /** Who cast it — a party member's name — or null when this character did. */
  by: string | null;
  /** Epoch ms of the cast confirmation. */
  appliedAt: number;
  /**
   * When the buff will end, epoch ms, where the server has *stated* it — the
   * Paramud `st` sheet's `You feel safe from evil! (90s)` timer, attributed to
   * this buff through the learned onset map. Absent on a realm whose `st` does
   * not print a countdown (MajorMUD, GreaterMUD), where the wear-off sentence
   * and the sheet's own listing end the buff. It is the server's own
   * statement, not the unmeasured `Dur`
   * column, so `Blessings` prefers it: a recast then goes out within a second
   * of the real expiry rather than on a watchdog that may be minutes off.
   */
  expiresAt?: number;
  /**
   * The other spells this buff could be, when the sentence that established
   * it belongs to several — `You feel lucky!` is bless, chant, weapon major
   * bless, glass orb and dark blessing, one message record between them. Set
   * only for a buff established by such a sentence with no cast to name it;
   * `spell` is the likeliest (the one the spellbook knows, else the first)
   * and these are the rest, so a reader asking *is bless up* is answered yes
   * whichever of them it really is. Absent when the buff was named by a cast.
   */
  candidates?: readonly string[];
}

/** The buff's spell and every other its sentence could mean (`candidates`). */
export function buffNames(buff: Pick<ActiveBuff, 'spell' | 'candidates'>): string[] {
  return [buff.spell, ...(buff.candidates ?? [])];
}

/**
 * One row of the `sp` / `pow` listing — a spell or power this character
 * knows, in the realm's own words. The listing is authoritative: a `sp`
 * replaces the whole list, and `You have learned a new power …!` appends
 * between listings. Every field but the name is the row's own column and
 * nullable, because a row learned from the level-up line has only a name.
 */
export interface KnownSpell {
  /** The full name, which is what a cast command sends. */
  name: string;
  /** The realm's own casting word (`swan`, `mihe`). */
  short: string | null;
  /** The level column — the level the spell asks for, not this character's. */
  level: number | null;
  /** The mana or kai column. */
  cost: number | null;
}

/**
 * What `abil` said this character's abilities sum to, keyed by the realm's own
 * ability id.
 *
 * The listing is GreaterMUD's — `AbilitiesCommand.cs`, registered as `abil`
 * and `abilities` — and OmniverseBBS has added one to MajorMUD. It is
 * the only place on the wire a **quest counter** is ever stated. The quest
 * book said in as many words that a character's progress through a chain
 * could not be known; on this realm it can, and this is how.
 *
 * **Summed across every source the listing printed**, which is what the realm
 * itself tests: `checkability`, `checkabilityexact` and `testability` all read
 * `Player.GetAbility(id).Sum`, and that sums the granted, worn, spell, race
 * and class containers together. Reading the granted section alone would be a
 * different number from the one the server gates on.
 *
 * **A complete listing enumerates, so an id it does not name is zero** — the
 * coin rule, and for the same reason: the containers are printed whole, so an
 * absent id is a modifier the server does not hold rather than one nobody has
 * mentioned. That reading is only true of a listing that ran to its end, and
 * `complete` is what says whether this one did. In an **incomplete** listing an
 * absent id is *unknown* and falls back to whatever else the reader has — the
 * guess being refused is the zero, not the rows that did arrive. Before any
 * listing this is null — nobody has said — and null is not a character with no
 * abilities.
 *
 * **A row printed at zero is not the same as an absent one.** `Bash(31) 0` is
 * a modifier whose sum happens to be nothing, and the realm's `failability`
 * gate turns on exactly that difference, so a listed id is kept at its stated
 * value rather than dropped for being zero.
 */
export interface AbilitySums {
  /** Every id the listing named, and what it summed to. */
  sums: Readonly<Record<number, number>>;
  /**
   * The `Spell effects` section alone: what the spells on the character add
   * to each id, which is the figure a rolled spell's cast is judged by
   * (`spellEffectSum`). Absent where the `abil` list was kept without its sections,
   * which reads as unknown.
   */
  spells?: Readonly<Record<number, number>>;
  /**
   * Whether the listing ran to its last section, and so whether an id it does
   * not name reads as **zero** or as *unknown*.
   *
   * False is rare and not hypothetical: the server writes the listing in a
   * tight loop and appends the prompt at the end, but a regeneration tick
   * repaints that prompt on its own clock — and a repaint is what terminates a
   * batch. What arrived is still what the server printed and is kept; only the
   * enumeration is given up.
   *
   * A sum from an incomplete listing can also be **short** where an id appears
   * in a section that never arrived. For a quest counter that is the safe
   * direction — it under-claims what has been done — and it would additionally
   * need an item, a spell, a race or a class to grant a quest counter, which
   * nothing on the shipped realm does.
   */
  complete: boolean;
  /**
   * Epoch ms of the listing this was read from.
   *
   * Read, and drawn: nothing on the wire ever reports a counter moving, so
   * this figure is only ever as fresh as the last `abil` and a card that drew
   * it without saying when would be claiming to know something current.
   */
  at: number;
  /**
   * Epoch ms at which `abil <id>` last stated one id's `spells:` row by
   * itself (`user-ability-row`), where that is later than `at`. The id's
   * figure in `spells` is then that row's, and the list's other rows keep `at`.
   */
  rowsAt?: Readonly<Record<number, number>>;
  /**
   * What was worn when the list was read (`wornNames`), absent where the
   * inventory had not been listed. A total from `abil <id>` is split into
   * the spells' share only while the same gear is worn (`abilityTotalStated`).
   */
  worn?: readonly string[];
  /**
   * The list is a MajorMUD board's own (OmniverseBBS). An id GreaterMUD added,
   * left out of it, is unknown and not zero (`holdsMeditate`).
   */
  stock?: boolean;
}

/** The names of everything worn, wielded or lit, sorted; null before an `i` listing. */
export function wornNames(inventory: Inventory): readonly string[] | null {
  if (inventory.listedAt === null) return null;
  return inventory.items
    .filter((item) => item.equipped)
    .map((item) => item.name)
    .sort();
}

/**
 * What a listing says one id sums to: its stated figure, zero where a complete
 * listing leaves it out, and null before any listing or where an incomplete
 * one does (see `complete`).
 */
export function listedSum(listing: AbilitySums | null, id: number): number | null {
  if (listing === null) return null;
  return listing.sums[id] ?? (listing.complete ? 0 : null);
}

/**
 * Which member of the family the server on the other end belongs to.
 *
 * Read off the wire rather than configured: the menu prompt says
 * `[MAJORMUD]:` or `[PARADIGM]:`, and GreaterMUD's welcome names itself. The
 * parser is written to be realm-agnostic — every frame it matches was widened
 * against the capture corpus until it read all three — so this is a fact for
 * a rule or a card to branch on where the realms genuinely differ (the party
 * listing's ranks, the prompt's optional fields), not a switch the patterns
 * turn on. Null until the wire has said.
 */
export type RealmFamily = 'majormud' | 'greatermud' | 'paradigm';

/** The runtime list beside the type, for a family read off a file. */
export const REALM_FAMILIES_PLAYED: readonly RealmFamily[] = ['majormud', 'greatermud', 'paradigm'];

export function asRealmFamilyPlayed(value: unknown): RealmFamily | null {
  return REALM_FAMILIES_PLAYED.find((family) => family === value) ?? null;
}

export interface Vitals {
  hp: number | null;
  /** Null when the class has none at all, which is not the same as zero. */
  mana: number | null;
  /** `MA` for casters, `KAI` for monks. */
  manaType: 'MA' | 'KAI' | null;
  /** From the stat sheet; the status line does not carry maxima. */
  hpMax: number | null;
  manaMax: number | null;
  resting: boolean;
  meditating: boolean;
}

/** Whether the prompt shows the character resting or meditating. */
export function restingOrMeditating(vitals: Pick<Vitals, 'resting' | 'meditating'>): boolean {
  return vitals.resting || vitals.meditating;
}

/**
 * One exit.
 *
 * The game does not always give a bare direction: a real capture from the local
 * server is `Obvious exits: north, east, closed gate west`, where the west exit
 * carries its own obstacle description. Keeping the direction separate from the
 * qualifier means Phase 4 can path on `west` while the HUD can still say *why*
 * it is not simply walkable.
 */
export interface RoomExit {
  /** Normalised compass direction, or the raw text when it is not one. */
  direction: string;
  /** `closed gate`, `door`, and the like. Null for a plain exit. */
  note: string | null;
}

/**
 * The barrier an exit's note calls shut (`closed gate` → `gate`), or null. One
 * reading for the walk and the opened-way memory, so the two agree on a door.
 */
export function shutBarrier(note: string | null | undefined): string | null {
  if (note === null || note === undefined) return null;
  return /^closed\s+(?<barrier>.+)$/.exec(note)?.groups?.['barrier'] ?? null;
}

/**
 * One thing standing in the room, and which of the two kinds it is.
 *
 * `Also here:` is one comma-separated line and it mixes players and monsters
 * with nothing in the grammar to separate them. Working out which is which is
 * what makes the rest possible — a client that cannot tell cannot auto-attack
 * anything without risking starting a fight with a person, and cannot count
 * "how many things are about to hit me" at all.
 *
 * Three sources answer it, in this order, and none of them is a guess about the
 * *shape* of the word:
 *
 * 1. **The realm roster.** A name a `who` listing gave is a player, full stop.
 * 2. **The listing's own annotations.** `*` and `(Hidden)` are printed only for
 *    players and ` (Charmed)` only for monsters (`Player.cs`), so any of the
 *    three settles it outright.
 * 3. **The realm data.** A name the `Monsters` table carries is a monster, and
 *    it brings a disposition with it.
 *
 * Only when all three say nothing does the capitalisation heuristic decide, and
 * it decides *cautiously*: lower case is taken as a monster with no disposition
 * — which is exactly what the `mobs` guard field has always meant — and a
 * capitalised stranger stays `unknown`, because a named NPC and a player who
 * has not been listed yet look identical and neither is safe to swing at.
 */
export interface RoomOccupant {
  /** The name as the listing spelled it, with the annotations taken off. */
  name: string;
  /**
   * The realm's whole row for it, where this is a monster the realm can place.
   *
   * **The classification above is what is load-bearing and it stays**: the
   * three-state `kind` is why the client does not swing at a capitalised
   * stranger, and partitioning the room into `mobs` / `npcs` / `players` alone
   * would have nowhere to put `unknown`. So the entity hangs off the occupant
   * rather than replacing it — hydrated in main when the room completes or a
   * newcomer joins it, which is what lets a card show a monster's health and drops and
   * lets an automation choose a target by them without asking anybody.
   *
   * Absent for a player, for `unknown`, and for a monster the realm cannot
   * name — the last of which is not an error but the ordinary case on a
   * derivative realm.
   */
  mob?: MobEntity;
  /** The person's record, where the roster or the registry knows them. */
  player?: PlayerEntity;
  /** The realm's resident for this room, where `Rooms.NPC` names this one. */
  npc?: NpcEntity;
  /**
   * Player, monster, or nothing said either way.
   *
   * `unknown` is a real answer and not a stand-in for `mob`. It is what a
   * capitalised name nobody has listed is, and treating those as monsters is
   * how a client comes to attack a person.
   */
  kind: 'player' | 'mob' | 'unknown';
  /**
   * Whether it starts fights, when the realm data names it. See `shared/mobs`.
   *
   * Null for a player, for a monster the realm cannot place, and on a realm
   * file built before dispositions were indexed.
   */
  disposition: MobDisposition | null;
  /** True when the realm data's rows for this name disagree about that. */
  uncertain: boolean;
  /**
   * Whether attacking it costs this character ten evil points.
   *
   * A fact about the realm's alignment column rather than about the monster's
   * behaviour — `Mob.GetEPCostForAttacking` charges for a `Good` or
   * `LawfulGood` target and nothing for any other. Separate from `disposition`
   * because a `LawfulGood` guard afoot and the same guard on a gate behave
   * differently and cost the same. `sometimes` when the rows sharing this name
   * disagree, which is the case that keeps the refusal from swallowing the
   * commonest monster in the realm.
   */
  costly: AlignmentCost;
  /** `(Charmed)` — a monster under somebody's control. */
  charmed: boolean;
  /** `(Petrified)`: a boss this character is flagged for. It cannot be attacked and picks no fight with this character. */
  petrified: boolean;
  /** `(Hidden)` — a player who is hiding. */
  hidden: boolean;
  /** `*` — the realm charges no experience to attack this player. */
  free: boolean;
}

/**
 * The four phrases the server prints about a room's light, dimmest last.
 *
 * A graded scale, not a flag: the realm data records a light *level* per room
 * (−999 … +1000) and a lit torch demonstrably moves the phrase up a rung —
 * `1/607 Sewer Tunnel` (level −175) reads `barely visible` in the dark and
 * `dimly lit` with a pearl lit (measured live, 2026-08-27). Which level
 * produces which phrase has **not** been sampled, so nothing here encodes a
 * threshold; the phrase is what the server said and the level is what the
 * realm file recorded, and they are kept as two separate facts.
 */
export const ROOM_LIGHTS = ['dimly lit', 'barely visible', 'very dark', 'pitch black'] as const;

export type RoomLight = (typeof ROOM_LIGHTS)[number];

/**
 * The phrases that arrive **instead of** a room block rather than alongside one.
 *
 * `dimly lit` and `barely visible` are printed *after* `Obvious exits:` and
 * annotate a room the client has already read. The other two are the whole
 * block: no name, no description, no occupants, no exits — so nothing else
 * will ever complete that room and the arrival has to be handled where the
 * light line is.
 *
 * `pitch black` was missing for a phase, and its absence was worse than
 * blindness: the client went on reporting the room it had been in *before*,
 * with a full exit list and no ambiguity. Ninety-five rooms in the shipped
 * realm print it.
 */
export const BLINDING_LIGHTS: readonly RoomLight[] = ['very dark', 'pitch black'];

/** Whether this phrase came instead of a room block. */
export function isBlinding(light: string | null | undefined): light is RoomLight {
  return light !== null && light !== undefined && BLINDING_LIGHTS.includes(light as RoomLight);
}

export interface Room {
  name: string | null;
  /**
   * The prose paragraph under the name, joined into one string.
   *
   * It has no marker of its own — it is simply whatever the server prints
   * between the name and the lines that do have markers — so it is collected
   * into the room *draft* and discarded with the draft if the room never
   * completes. Null when the server sent none, which happens in brief mode.
   */
  description: string | null;
  /**
   * The ways out, joined to where each one goes.
   *
   * `ExitEntity` rather than `RoomExit`: the wire prints a direction and
   * sometimes a note, and the realm knows the destination, what the passage
   * demands and which item opens it. Joining them in main is what lets a card
   * draw an obstacle badge and name a key without a round trip. The wire still
   * leads — an exit the realm does not know keeps its direction with a null
   * destination, and one the realm knows that the server did not print is not
   * added.
   */
  exits: ExitEntity[];
  /**
   * Everything on the `Also here:` line, mobs and players alike — and which is
   * which. See {@link RoomOccupant}.
   */
  occupants: RoomOccupant[];
  /**
   * What is on the floor, hydrated.
   *
   * Was `string[]`, and that was the shape that made the Room card ask main
   * over IPC what the realm knew about each name *after* it had already drawn
   * once without the answer — and that left `AutoLoot` unable to ask what
   * anything weighed or was worth.
   */
  items: ItemEntity[];
  /**
   * Coins on the floor. Null is *nothing has said*, never zero.
   *
   * Its own field rather than a row in `items`, for the reason the pack's
   * coins are their own field: `18 gold` in the item list lands in the
   * encumbrance count and in the paste of what is lying here.
   */
  cash: CurrencyEntity | null;
  /**
   * What a `search` turned up here, which the room itself does not list.
   *
   * Its own list rather than folded into `items`, because the two are not the
   * same floor. A search's finds **stay concealed** — a bare Enter afterwards
   * reprints the room with no `You notice` line at all — so folding them in
   * would have the card claim they are lying in the open, and would replace the
   * open floor with them into the bargain. The difference is also actionable:
   * hidden coins refuse a bare `get` and want the quantity (see
   * `room-hidden-items`), which is what `AutoLoot` reads it for.
   *
   * The most of each item any search here showed: the server rolls every
   * hidden copy at each search and lets a `get` take what any of them showed
   * until an exit (`mostSeen`). Emptied by walking out, like the rest of the
   * room.
   */
  hidden: ItemEntity[];
  /** What the last bare search here showed by itself, for the find record's rates. */
  searchShowed: ItemEntity[];
  /** Coins a `search` turned up. Null is *nothing has said*, never zero. */
  hiddenCash: CurrencyEntity | null;
  /** From `Location: map,room` in the profile, when it has been seen. */
  map: number | null;
  number: number | null;
  /**
   * How the location was arrived at, and how much to trust it.
   * `null` when the room has not been matched to the realm data at all.
   * `remembered` is where the character stood before the socket closed or the
   * client was restarted, until the server prints a room (`parse/lastRoom.ts`).
   */
  resolvedBy:
    | 'coordinates'
    | 'movement'
    | 'neighbour'
    | 'chain'
    | 'unique-name'
    | 'exit-signature'
    | 'dead-reckoning'
    | 'scattered'
    | 'also-here'
    | 'remembered'
    | null;
  confidence: number;
  /** Rooms still consistent with the evidence, when it is ambiguous. */
  ambiguous: number;
  /**
   * The rooms the evidence still allowed, and what each was ruled out by.
   *
   * Kept so the client can *show its working*. "You are at 1,219" and "you are
   * at one of four places called Guild Street and I picked this one because you
   * walked south" are very different claims, and only the second can be argued
   * with — which matters, because a confidently wrong location sends the
   * pathfinder somewhere else entirely.
   *
   * Bounded: a name shared by thirty rooms is interesting as a count, not as a
   * list.
   */
  candidates: RoomCandidate[];
  /**
   * What the server last said about this room's light, or null when it said
   * nothing — which is the ordinary case, because a normally lit room prints
   * no phrase at all.
   *
   * Kept because it is the difference between "the move produced nothing" and
   * "the move produced a room the character cannot see": `Walker` reported the
   * first for the second and blamed the server for a silence that never
   * happened.
   */
  light: RoomLight | null;
  /**
   * How many times this character has arrived somewhere, counted from the
   * session's first room.
   *
   * **The one thing that tells an arrival from a reprint**, and the only thing
   * that can: a room is otherwise addressed by its name and the exits it
   * printed, and a maze is a maze precisely because that address is not
   * unique. Three rooms called `Secret Passage` with `east, west` in a row
   * (bearfather, 2026-09-17) are one address, so `AutoSearch` searched the
   * first and believed it was still standing in it for the other two.
   *
   * The tracker already knows: a room block that consumed a pending move is an
   * arrival and every other one is a reprint, which is the same test that
   * decides whether a search's finds are carried across. This is that fact
   * published rather than recomputed, so nothing downstream has to guess at it.
   * Unchanged by a `look`, a courtesy reprint after a fight and the idle
   * Enter — all of which leave the character where it was standing.
   */
  arrival: number;

  // --- what the realm knows, attached the moment the room resolved --------
  //
  // Every one of these was an IPC round trip made by a React effect after the
  // card had already drawn without the answer. They are facts about the room
  // the client already had in memory, and the only reason they crossed the
  // wire on demand is that the room was a bag of strings when they were added.
  /** The shop this room holds, where the realm records one. */
  shop?: WorldShop | null;
  /** What the realm says can spawn here. */
  lair?: WorldLair | null;
  /** The words this room answers to, from its own script. */
  commands?: RoomCommand[];
  /** The spell the realm casts on whoever stands here. */
  spell?: WorldSpell | null;
  /** What stops that spell, named (todo 72). Absent where nothing does. */
  spellStoppedBy?: SpellStoppers;
  /**
   * The timed passage this room is inside (`WorldGraph.spellOver`, todo 104):
   * the way in put a spell on the character that runs out in here.
   */
  passage?: PassageRoom | null;
  /**
   * The realm's own light level, which is a **different claim** from `light`:
   * that is the phrase the server printed, this is what the data records.
   */
  lightLevel?: number;
  /** Protected in the realm data (`WorldRoom.safe`): nobody can attack here. Absent is unknown. */
  safe?: true;
  /** On a timer in the realm data (`WorldRoom.keepMoving`): no rest, no wait for the party's bars. */
  keepMoving?: true;
  /** The creature the realm ties to this room — `Rooms.NPC`. */
  npc?: NpcEntity | null;
}

/** One room the evidence allowed, for the resolution trace. */
export interface RoomCandidate {
  map: number;
  room: number;
  name: string;
  /** True for the one that was chosen. */
  chosen: boolean;
}

/**
 * One thing the character is carrying, and where it is.
 *
 * The name and the slot are separate fields because the two sources that talk
 * about an item write it two ways: an `i` listing annotates anything worn or
 * wielded with the slot it sits in (`padded boots (Feet)`), while every
 * sentence about it — dropping it, selling it, putting it on — writes the bare
 * name. Keeping the annotation glued to the name is what made a drop match
 * nothing; keeping it as a field means both spellings are still available and
 * neither has to be reconstructed.
 *
 * `slot` is the listing's own word, never one this client invented. The realm
 * database does record a `Worn` code per item, but it is a *number* — 1, 2, 5 —
 * and the words the listing prints for each are not written down anywhere we
 * have read. Mapping the two by eye would put a made-up label under a heading
 * that looks like the server's, which is the reassuring guess this project
 * refuses everywhere else. So a slot is known once a listing has named it, and
 * is null until then.
 */
/**
 * One thing in the pack — **the same entity as everything else**.
 *
 * `CarriedItem` was its own shape (name, slot, in-use, charges) and
 * `ItemEntity` is that plus what the realm knows about the kind, so this is an
 * alias rather than a second type: the pack, the floor, a shop's shelf and a
 * monster's drop table are one thing seen in four places, and holding four
 * shapes is how the Carrying card came to be unable to say what anything
 * weighed while the Reference card beside it could.
 *
 * The wire half is unchanged and is what every existing reader uses:
 *
 * - `slot` is where the listing said it sits — `Head`, `Weapon Hand` — or,
 *   for an item this session has never seen listed worn, where listings have
 *   said items of its `Worn` code sit (`shared/lore.ts`, learned realm-wide).
 *   Null while it is merely carried, and also while it is worn somewhere no
 *   listing has named yet, which is why it is not the same question as
 *   `equipped`.
 * - `slotSource: 'realm'` means **no listing has ever named it** and the word
 *   is the realm database's own answer for that code. Kept apart because the
 *   two are not the same claim: a listing's word is the server's, the realm's
 *   is this client's reading of a number, and the card says which so a heading
 *   that looks like the server's cannot quietly fill with words it never
 *   printed.
 * - `equipped` is worn, wielded or lit — in use rather than in the pack.
 * - `charges` is uses left where the listing stated one (`glowing pearl
 *   (Readied/0)`). Not a slot: the number after the slash is how much of a
 *   torch or a pearl is left, and the server treats a spent one as *absent*
 *   (`use glowing pearl` → `You don't have glowing pearl.`, captured live
 *   2026-08-27). Null where no listing has stated one.
 */
export type CarriedItem = ItemEntity;

/**
 * The five kinds of coin the realm's listings name, richest first.
 *
 * Richest first because that is the order the server prints them in — `2 runic
 * coins, 16 platinum pieces, 353 gold crowns, 450 silver nobles` — and a row
 * that reordered them would be a second vocabulary for a fact the server has
 * already put in an order.
 */
export const DENOMINATIONS = ['runic', 'platinum', 'gold', 'silver', 'copper'] as const;

export type Denomination = (typeof DENOMINATIONS)[number];

/** The denomination a word names, or undefined for one the ladder does not (a realm's renamed coin). */
function denominationOf(word: string): Denomination | undefined {
  return DENOMINATIONS.find((name) => name === word);
}

/**
 * The denomination a coin noun names: its first word only (`gold` of `gold
 * crowns`, `Runic` of `Runic Coins`), because the rest is realm data and a
 * realm that renames a coin stops being counted rather than being guessed.
 */
export function coinNamed(noun: string): Denomination | undefined {
  return denominationOf(noun.trim().split(/\s+/)[0]?.toLowerCase() ?? '');
}

/**
 * How many of each the listing named.
 *
 * **Null is not zero here either.** A denomination the listing did not mention
 * is one nobody has said anything about, and a fresh session knows nothing at
 * all; neither is `0 runic`, and neither is drawn.
 *
 * Coins are ordinary inventory — the listing prints them exactly as it prints a
 * helm — and they are deliberately *not* `CarriedItem`s: putting `9 copper
 * farthings` in the item list would put it in the encumbrance count and in the
 * paste of what somebody is carrying, where it is not an item anybody means.
 */
export type Coins = Readonly<Record<Denomination, number | null>>;

export const NO_COINS: Coins = {
  runic: null,
  platinum: null,
  gold: null,
  silver: null,
  copper: null
};

export interface Inventory {
  items: CarriedItem[];
  keys: string[];
  /**
   * What the realm says the purse is worth, in copper.
   *
   * The server's own arithmetic and never this client's: `Wealth:` **is** a
   * normalised total of the coins, confirmed seven ways in the corpus —
   * `28 gold crowns` → `2800`, `12 platinum pieces` → `120000`, and
   * `65 runic coins, 51 platinum pieces, 118 gold crowns` → `65521800`, which
   * is exact at 1 000 000 / 10 000 / 100. Nothing here recomputes it; it is one
   * more thing the listing states, and like every maintained listing it is the
   * figure from the last one until the next. One exception: a death empties
   * it to 0 (`Player.Killed` gives the purse to the corpse) until the next
   * listing says otherwise.
   */
  wealth: number | null;
  /** How many of each coin, as the listing counted them. See {@link Coins}. */
  coins: Coins;
  encumbrance: number | null;
  encumbranceMax: number | null;
  /**
   * The word the server puts after the figures — `Encumbrance: 0/2400 - None
   * [0%]` — kept verbatim because it is the server's own grading and the
   * thresholds behind it are unsampled; `@enc` answers with it.
   */
  encumbranceWord: string | null;
  /**
   * When an `i` listing last landed, or null if none ever has.
   *
   * The difference between *carrying nothing* and *nobody has looked*, which
   * `items: []` cannot state and which the router needs before it may treat a
   * missing item as a wall: without it, an exit gated on `rope and grapple`
   * would be shut against every character that has never listed its pack — and
   * 157 of the shipped realm's exits are gated on exactly that. Null is not
   * zero, here as everywhere.
   *
   * A *time* rather than a flag, because the same fact answers the next
   * question after it: how old the pack is. `i` is in the default
   * `onEnterRealm`, so it is set within a second of entering the realm — but
   * the probe list is the player's, and a character configured never to ask on
   * the way in is a legitimate choice that must not silently become a
   * character that cannot route.
   */
  listedAt: number | null;
  /**
   * The `Items` rows the pack holds, joined from both halves of the listing.
   *
   * By *name*, because a name is all the wire ever gives, and refused where
   * the name is shared: `iron key` is three rows and saying which one is in
   * the pack would be the coin toss the router declines everywhere else
   * (`WorldGraph.packRows`). Joined at the one place a state is
   * committed, the way `sight` and `loadout` are, so a thing picked up counts
   * from the sentence that announced it rather than from the next `i`.
   *
   * **Not an answer on its own**: empty is as true of a character carrying
   * nothing as of one nobody has listed, and `listedAt` is what tells the two
   * apart. `packRows` is the pairing; read that rather than this wherever an
   * absence would be taken as *not carried*.
   */
  rows: number[];
  /**
   * The rows a listed name may be where the name is shared, the candidates
   * `rows` refuses to pick between. One of them is perhaps carried, which is
   * neither yes nor no: a door keyed to one of them is tried
   * (`packHolds`).
   */
  maybeRows: number[];
}

/**
 * Every name `i` lists, a copy each: the carried items, then the keys, which
 * the server prints on a line of their own.
 */
export function carriedNames(inventory: Pick<Inventory, 'items' | 'keys'>): string[] {
  return [...inventory.items.map((item) => item.name), ...inventory.keys];
}

/**
 * The realm rows a **listed** pack holds, or null where nobody has listed it.
 *
 * The one place `Inventory.rows` and `Inventory.listedAt` are read together,
 * because every reader that asks *is this in the pack* has to know the
 * difference between no and nobody has looked: a keyed door is a wall only for
 * a pack that has been read, a room's ask says *you are not carrying this*
 * only then, and the quest book ticks an item only then. Null is that silence.
 */
export function packRows(inventory: Inventory): number[] | null {
  return inventory.listedAt === null ? null : inventory.rows;
}

/**
 * How long a session has to have run before the Vitals card shows an
 * experience rate.
 *
 * Under this, `expThisSession` divided by the elapsed time is dominated by
 * whatever happened in the first few seconds and swings by orders of magnitude
 * between status lines. `@exp` reads the Combat Stats card's scope instead
 * (`experienceRate`).
 */
export const EXP_RATE_SETTLE_MS = 120_000;

export interface Progress {
  level: number | null;
  exp: number | null;
  expNeeded: number | null;
  /**
   * Lives left, off the stat sheet's `Lives/CP:` and counted up by `You gain
   * N additional lives.` Parsed since the sheet was, stored since 2026-08-29
   * — `@lives` is what wanted it, and a fact the parser produced and nothing
   * kept is a fact the client did not have.
   */
  lives: number | null;
  /**
   * What each level costs this character, from `exp` or from the realm data.
   *
   * Null until one of the two has said. It is a property of the *character* —
   * the base progression scaled by its race and class — so it survives leaving
   * the realm, and `ExperienceTable.source` records which half said it. See
   * `src/shared/experience.ts` for both, and for why the realm always wins.
   *
   * `expNeeded` above cannot answer for it: the realm reports 0 the moment the
   * next level is affordable, which is true and says nothing about the level
   * after — and a character that has not trained in a while is several levels
   * past the one the realm has granted.
   */
  expTable: ExperienceTable | null;
  /** Gained since the session started, so a session's rate can be shown. */
  expThisSession: number;
  /**
   * When the first status line of this session arrived — the denominator of
   * the experience rate. Stamped once and kept across a disconnect, because
   * `expThisSession` is too: a rate whose halves reset separately lies.
   */
  realmEnteredAt: number | null;
  /**
   * Two skills off the stat sheet that decide what a door costs to go
   * through: the realm's `Door [1000 picklocks/strength]` takes either. Null
   * until a sheet has said; a route with neither known treats a difficult
   * door as the wall it probably is.
   */
  strength: number | null;
  picklocks: number | null;
  /**
   * Two more skills off the same sheet, kept because they are what a blow's
   * size turns on and `FightLog` records damage with nothing to explain it by.
   *
   * `martialArts` decides an unarmed character's damage and `magicRes` how much
   * of a spell lands, so a Mystic's numbers are unreadable without them. Guard
   * fields, so a rule can say "do not melee this until martial arts is up".
   */
  martialArts: number | null;
  magicRes: number | null;
  /**
   * The rest of the sheet, kept since 2026-09-03 because the Self card is
   * the first surface to draw it — a fact the parser produced and nothing
   * kept was a fact the client did not have. Every one is nullable and null
   * until a sheet has said; none is ever drawn as zero.
   *
   * `charm` also decides what a shop charges: the server knocks
   * `(charm − 50) ÷ 5` percent off the marked-up price (`BuyCommand.TryToBuy`),
   * which is how the supplies errand prices a purchase before walking to it.
   * `stealthSkill` is the sheet's `Stealth:` figure and deliberately not
   * `stealth`, which on this state is whether the character is *currently*
   * hidden.
   */
  intellect: number | null;
  willpower: number | null;
  agility: number | null;
  health: number | null;
  charm: number | null;
  perception: number | null;
  stealthSkill: number | null;
  thievery: number | null;
  traps: number | null;
  tracking: number | null;
  spellcasting: number | null;
  armourClass: number | null;
  damageResist: number | null;
  /** `Lives/CP:` — the second figure, the realm's combat points. */
  cp: number | null;
}

/**
 * Whether the sheet's `Stealth:` rules out `sn` and `hide`: zero or below.
 * `SneakCommand.cs` rolls `Stealth − (players − 1 + mobs) ≥ rand(1,100)`, so
 * neither passes, and Heavy encumbrance takes the figure below zero (Rayzor at
 * -63, 2026-11-08). An unread sheet (null) rules out nothing.
 */
export function noStealth(progress: Pick<Progress, 'stealthSkill'>): boolean {
  return progress.stealthSkill !== null && progress.stealthSkill <= 0;
}

/*
 * The alignment vocabulary lives in `./alignment` and is re-exported here.
 *
 * It is part of the character model as far as every caller is concerned, so
 * moving the file must not move anybody's import. It moved because it was the
 * *value* `players.ts` imported from here while this file imported `NO_PLAYERS`
 * from there (the registry was a field here until todo 730) — a cycle that
 * left `EMPTY_CHARACTER.players` undefined for whichever module the bundler
 * evaluated second. `./alignment` has the whole account.
 */
export { ALIGNMENTS, isHostile } from './alignment';
export type { Alignment } from './alignment';

/**
 * Somebody else in the realm.
 *
 * `alignment` and `title` come from a `who` listing and are **null when not
 * known**, which is the ordinary case for somebody who has walked in since the
 * last one: the arrival broadcast carries a name and nothing else. Null is not
 * `Neutral`, so the card says "unknown". A blank column on the who list is
 * how the realm prints Neutral, and is read as such (`alignmentOf`).
 */
export interface Adventurer {
  name: string;
  alignment: Alignment | null;
  /** The class-and-rank string, e.g. `Apprentice`. */
  title: string | null;
  /** Trailing status letters the listing carries, e.g. `S` for sleeping. */
  flags: string | null;
  /**
   * The gang the listing names behind the title (`Squire  of EyeExploredDora`),
   * or the one a `look` at them printed in parentheses. From a listing, null
   * means the row named none — a full row states the whole fact; on a
   * provisional entry it means nobody has said.
   */
  gang: string | null;
  /** True while this is only known from an arrival broadcast. */
  provisional: boolean;
}

/**
 * The fight this character is in.
 *
 * `inCombat` was a boolean, which answers "am I fighting" and nothing else —
 * and every decision worth automating needs the other half: *what*, and *what
 * is hitting me*. A rule that says "run below 30%" is a rule anybody can
 * write; a rule that says "attack what is already attacking me" needs this.
 *
 * Assembled from the combat blocks the classifier already produces. Nothing new
 * is asked of the server and no new pattern is guessed at — the shapes here are
 * the ones a live capture produced.
 *
 * **Every field is honest about absence.** A fight whose target has not been
 * named — because the character was attacked and has not swung back — has a
 * null target, not an empty string standing in for one.
 */
/**
 * Who has worn a monster down, and by how much.
 *
 * Split rather than totalled because the two halves answer different questions.
 * `mine` is what this character has contributed, which is what decides whether
 * the kill — and the experience — is going to be theirs. `others` is what the
 * rest of the room has contributed, which is what decides whether a fight that
 * looks winnable is winnable *because* four other people are in it.
 */
export interface Damage {
  /** Dealt by this character. */
  mine: number;
  /** Dealt by everybody else in the room, added together. */
  others: number;
}

/**
 * How the thing this character is fighting is holding up.
 *
 * **The server never states a monster's health.** Not in a status line, not on
 * a hit, not on a death. The one sentence it will volunteer is the wound band
 * in the answer to `look <mob>` (`src/shared/wounds.ts`), and that is a fifth of
 * a bar wide. Everything else here is arithmetic: a maximum from the realm data
 * or from what previous fights taught, minus the damage lines the stream
 * carries.
 *
 * So this is an **estimate, and says which parts of it are known.** `source`
 * names where the maximum came from and is null when nothing knows one, at
 * which point `remaining` is null too — an unknown monster gets a damage tally
 * and the server's own word for its condition, not a bar drawn against a number
 * that was made up.
 */
export interface TargetHealth {
  /** The monster, as `mobKey` spells it: lowercased, article stripped. */
  name: string;
  /**
   * Maximum health to draw a bar against, or null when nothing knows one.
   *
   * From the realm data where it names this monster, and otherwise from what
   * previous fights against it taught. Never guessed.
   */
  max: number | null;
  /** Where `max` came from. Null when there is none. */
  source: 'realm' | 'learned' | null;
  /**
   * The realm data's own span, when several of its rows share this name.
   *
   * Five monsters are called `cocoon` and they run from 100 to 250 health. A
   * name cannot choose between them, so the card says so rather than printing
   * one of the five as though it were the answer. `max` is the high end; see
   * `WorldMob`.
   */
  span: [number, number] | null;
  /** Damage dealt to it this fight, split by who dealt it. */
  damage: Damage;
  /**
   * What is believed left, 0–1, or null when no maximum is known.
   *
   * Not simply `1 - damage/max`: a monster regenerates while the fight runs and
   * nothing announces it, so an estimate built from damage alone only ever
   * falls and drifts further below the truth the longer a fight lasts. Each
   * `look` re-anchors it to the band the server reported and the arithmetic
   * carries on from there.
   */
  remaining: number | null;
  /**
   * The last thing the server itself said about it, from a `look`.
   *
   * The only hard reading available, and the only information at all about a
   * monster nothing can put a maximum on. Kept beside `remaining` rather than
   * folded into it because they say different things: `remaining` is where the
   * arithmetic has got to, and this is what was actually observed.
   */
  observed: WoundBand | null;
  /**
   * Share of full lost since that look, net of what it healed back: the blows
   * that come off both edges of the band; all of it once killed. Null with no
   * look, or no maximum while it lives.
   */
  sinceLook: number | null;
}

/**
 * Hit points believed left: `remaining` of `max`, as the Combat card prints
 * it. Null while either is unknown, never 0.
 */
export function healthLeft(health: Pick<TargetHealth, 'max' | 'remaining'> | null): number | null {
  if (health === null || health.max === null || health.max <= 0 || health.remaining === null)
    return null;
  return Math.round(health.remaining * health.max);
}

export interface Combat {
  /** From the status line's `*Combat Engaged*`. The server's own word for it. */
  engaged: boolean;
  /**
   * What this character last swung at.
   *
   * Null until it swings: being attacked does not tell you what you are
   * fighting, only what is fighting you, and those differ the moment a second
   * monster joins in.
   */
  target: string | null;
  /**
   * The realm's whole row for what is being fought, where it can place it.
   *
   * **Beside `target` rather than replacing it**, which is the decision
   * `TargetHealth` already records and for the identical reason: `target` is a
   * *name*, it is a rule guard field, and a rule that swings at `{target}`
   * must go on working whether or not anything can say what it is swinging at.
   *
   * What this adds is everything a decision wants and a name cannot carry —
   * how much health it has, what it resists, whether it is undead, what it
   * drops, and whether it casts something on death. Null for a player, for a
   * monster the realm cannot name, and before this character has swung.
   */
  targetEntity: MobEntity | null;
  /**
   * Everything that has hit or swung at this character in the current fight,
   * most recent first.
   *
   * A list rather than one name, because being fought by three things is the
   * situation that decides whether to run — and it is exactly the situation a
   * single `attacker` field hides.
   *
   * **Names, deliberately, and not entities.** Anything hitting this character
   * is in this room whatever the last listing said, so the tracker puts it
   * into `room.occupants` — where it now arrives with its `mob` entity
   * attached. A second hydrated copy here would be the same fact kept twice,
   * and the two would disagree the moment one listing corrected the other.
   */
  attackers: string[];
  /**
   * How the target is holding up, or null when there is no target to judge.
   *
   * Beside `target` rather than replacing it: `target` is a *name*, it is a
   * rule guard field, and a rule that swings at `{target}` must go on working
   * whether or not anything can put a number on what it is swinging at.
   */
  health: TargetHealth | null;
  /**
   * The same estimate for every monster name the room lists, keyed by `mobKey`
   * (todo 20261018-1314-01): the arena fills each monster's token from it.
   * Monsters that share a name share one entry, since the wire cannot say which
   * of them a blow landed on. A listed name with no entry is unknown.
   */
  healthHere: Readonly<Record<string, TargetHealth>>;
  /** Epoch ms of the last blow either way, for mid-round timing. */
  lastBlowAt: number | null;
  /** Blows exchanged in this fight, for a card that says how it is going. */
  blows: number;
  /**
   * Monsters somebody **outside the party** was last seen fighting, keyed by
   * `mobKey` of the monster as the sentence spelled it: `<Name> moves to
   * attack <mob>!`, a hit or a miss naming both sides. A party member's fight
   * is `party.engaged`, which assisting acts on; this is everybody else's, and
   * it is the fact MegaMUD's *PoliteAttacks* reads (`combat.joinFights`) —
   * opening on a monster another player is already working is stealing the
   * kill, and on a PvP realm it is an invitation. Newest sighting per monster;
   * how old one may be before it is nobody's is the consumer's, and the room
   * changing forgets the lot.
   */
  claimed: Record<string, { by: string; at: number }>;
}

export const NO_COMBAT: Combat = {
  engaged: false,
  target: null,
  targetEntity: null,
  attackers: [],
  health: null,
  healthHere: {},
  lastBlowAt: null,
  blows: 0,
  claimed: {}
};

/**
 * Somebody travelling with this character.
 *
 * The party roster is **the only place another character's health is visible**,
 * and it costs one command rather than a second connection — which makes it the
 * most valuable thing on this server for a client running four characters.
 *
 * Health and mana are fractions, like everything else here, so one number holds
 * at every level. Mana is null for a class that has none, which is not the same
 * as zero: the roster omits the column entirely for a warrior.
 */
/**
 * The wire's word for the second pool, as `Vitals.manaType`: the prompt
 * prints `MA=` or `KAI=` (`M=`/`K=` short), the party listing `[M:` or `[K:`.
 */
export function poolNamed(word: string | undefined): Vitals['manaType'] {
  if (word === 'MA' || word === 'M') return 'MA';
  if (word === 'KAI' || word === 'K') return 'KAI';
  return null;
}

export interface PartyMember {
  name: string;
  className: string | null;
  /** 0–1, or null if the roster did not say. */
  health: number | null;
  /** Null when the class has none at all. */
  mana: number | null;
  /**
   * Which resource `mana` is: the roster prints `[M:` for mana and `[K:` for
   * kai (MajorMUD's `[K:  2%]` in the corpus). Null with no column.
   */
  pool: Vitals['manaType'];
  /** Where they stand in the formation. */
  /** MajorMUD's listing has a middle rank as well; GreaterMUD's has two. */
  rank: 'front' | 'mid' | 'back' | null;
  /** What they are doing, or null when nothing has said. See `PartyActivity`. */
  activity: PartyActivity | null;
  /**
   * Whether the invitation is still outstanding.
   *
   * The realm calls a party *following*, so `invite` is an offer and not a
   * party: the listing prints `[Invited]` where the health, the flag and the
   * rank would be, and nothing else about the row differs. It is a fact about
   * the person rather than three absent fields — somebody no listing has
   * reached yet and somebody who has not answered are different states, and
   * drawing them the same way says the invitation was accepted.
   */
  invited: boolean;
  /**
   * The absolute figures, when this member's own client answered `@health`.
   *
   * The party listing gives a **percentage** and nothing else, which is the
   * right shape for a bar and the wrong one for deciding whether a heal will
   * cover the gap: 30% of 4,434 and 30% of 62 are the same bar and different
   * emergencies. `@health` is the only thing on this server that says the
   * numbers about somebody else, and it costs a telepath rather than a
   * command.
   *
   * Null until a reply has arrived, and **not** cleared by a listing: a
   * percentage does not contradict a pair of numbers, it is coarser than one.
   * The reply also sets `health` and `mana`, so a member whose client answers
   * fills the same bar the listing would have.
   */
  vitals: { hp: number; hpMax: number; mana: number | null; manaMax: number | null } | null;
  /**
   * The figures off this member's own stat sheet, when their client answered
   * `@stats` (a mudengine member, todo 86). Null until one has: a MegaMUD
   * member never answers it, and the party listing carries none of them.
   * Kept across listings, as `vitals` is.
   */
  sheet: MemberSheet | null;
  /**
   * The member's conditions as their own client shares them through the peer
   * gateway (todo 20261031-1156-01), from a fresh sheet only. Every condition
   * is `unknown` otherwise: the listing's `P` is `activity`, a separate fact.
   */
  afflictions: Afflictions;
}

/**
 * A party row that says nothing but the name: a member the announcements
 * added, or a test's. Every fact is unknown until a listing or a sheet says it.
 */
export function partyMember(name: string, over: Partial<PartyMember> = {}): PartyMember {
  return {
    name,
    className: null,
    health: null,
    mana: null,
    pool: null,
    rank: null,
    activity: null,
    invited: false,
    vitals: null,
    sheet: null,
    afflictions: NO_AFFLICTIONS,
    ...over
  };
}

/**
 * A member's own stat sheet, as their `@stats` answer states it: the six
 * attributes, always together, then the level, Traps and Picklocks, each null
 * when the answer left it out. Strength, Traps and Picklocks decide who goes
 * at a trap or a locked door; the Party card shows the lot.
 */
export type MemberSheet = Readonly<Record<TrainedAttribute, number>> & {
  level: number | null;
  traps: number | null;
  picklocks: number | null;
};

/**
 * What the roster's status flag says a party member is doing.
 *
 * The listing prints a single letter between the health and the rank, and it is
 * the only thing on this server that reports another character's condition at
 * all — a member sitting down is one that is not about to answer a heal or a
 * step, which is the fact a party of four is run on.
 *
 * `R` is resting: capture 122 shows a character's own prompt carrying
 * `(Resting)` while its row carries `R`. `M` is meditating, the kai classes'
 * form of the same thing, seen live on 2026-08-27.
 *
 * `P` is poisoned. GreaterMUD's `PartyCommand.cs` prints `R`, else `M`, else
 * `P` when the member carries a poison, so a resting member's poison is not on
 * the row. That rests on the server's source; the wire shows `P` on a whole
 * party mid-fight with tasloi shamans (capture 039) and nothing contradicts it.
 * `PartyCures` cures on it.
 *
 * **An unrecognised letter keeps its letter and claims nothing**: expanding it
 * would put a condition on the card the server never stated.
 */
export type PartyActivity =
  | { state: 'resting' }
  | { state: 'meditating' }
  | { state: 'poisoned' }
  | { state: 'unknown'; flag: string };

/**
 * The letter as printed, read for what has actually been established.
 *
 * Compared case-insensitively and kept case-exact: every listing seen prints it
 * upper case, so a lower-case one is a realm's variation on a flag that has been
 * established rather than a flag that has not — but an unrecognised letter is
 * reported exactly as it arrived, since that is all there is to go on.
 */
export function partyActivity(flag: string | undefined): PartyActivity | null {
  if (flag === undefined || flag.length === 0) return null;
  const letter = flag.toUpperCase();
  if (letter === 'R') return { state: 'resting' };
  if (letter === 'M') return { state: 'meditating' };
  if (letter === 'P') return { state: 'poisoned' };
  return { state: 'unknown', flag };
}

/**
 * What a member was seen fighting: one monster as the room spelled it, or the
 * whole room at once (`<Name> moves to attack everyone in the room.`), which
 * names no monster (todo 756).
 */
export type PartyFight = { kind: 'mob'; target: string; at: number } | { kind: 'room'; at: number };

export interface Party {
  /**
   * Who this character is following, or null when leading or alone.
   *
   * The realm calls a party *following*: `invite` offers and `join` accepts,
   * and what the server reports is who follows whom.
   */
  following: string | null;
  /** Everyone in it, including this character. Empty when there is no party. */
  members: PartyMember[];
  /**
   * What each member was last seen fighting, keyed by the member's name as the
   * server printed it, with the monster as the room spelled it and when.
   *
   * From the sentences the server volunteers about *other* people's blows —
   * `<Name> moves to attack <mob>!`, a hit or a miss naming both sides — which
   * the tracker already reads for the room. Kept beside the roster rather than
   * on the member because a listing replaces the members and knows nothing
   * about fights; the assist reads it through `following`, and only while the
   * monster is still in the room and the sighting is fresh.
   */
  engaged: Record<string, PartyFight>;
  /**
   * The monster last seen attacking each member, keyed like `engaged` and from
   * the same volunteered sentences read the other way round — the attacker a
   * member's name follows in a blow or a swing (`The aged earth dragon claws
   * Joe for 50 damage!`, captures 040/041). `engaged` is the member's own
   * fight; this is the fight brought *to* them, which need not be the same
   * monster — and the member being pummelled without swinging back is exactly
   * the one `automation.party.defendParty` exists for. Never a player on
   * either end: a person attacking a member is that member's PvP fight, not a
   * thing this client joins.
   */
  threatened: Record<string, PartyThreat>;
}

/** The monster last seen hitting a member, as the room spelled it, and when (`Party.threatened`). */
export interface PartyThreat {
  target: string;
  at: number;
}

export const NO_PARTY: Party = { following: null, members: [], engaged: {}, threatened: {} };

/**
 * A room nobody has read yet.
 *
 * A factory rather than a frozen constant because `Room` holds four arrays and
 * a caller that took a shared one would append another room's exits to it.
 *
 * It lives here rather than in the tracker because `EMPTY_CHARACTER` states the
 * same shape a few lines below and the two **have to move together** — a field
 * added to `Room` and to one of them fails at neither compile time nor run
 * time; it simply arrives undefined on whichever path did not get it. That is
 * the closed-union failure this codebase keeps being bitten by, wearing a
 * different hat, and `EMPTY_CHARACTER` now reads its room from here so there is
 * only one list.
 */
export function emptyRoom(): Room {
  return {
    name: null,
    description: null,
    exits: [],
    occupants: [],
    items: [],
    cash: null,
    hidden: [],
    searchShowed: [],
    hiddenCash: null,
    map: null,
    number: null,
    resolvedBy: null,
    confidence: 0,
    ambiguous: 0,
    candidates: [],
    light: null,
    arrival: 0
  };
}

/**
 * One line of the counter's own `list`, as the counter quoted it.
 *
 *     shortbow                      25          20 gold crowns (You can't use)
 *
 * The price is kept as the **words the server printed** — a denomination, not
 * copper — because the realm file quotes base prices in copper and the
 * counter quotes in coin, and a number this client converted would be one the
 * shop can disagree with; `quotedInCopper` in `coins.ts` converts for a
 * comparison, never for display. The note is the counter's judgment for this
 * character's class and race, which the realm file cannot hold and which
 * decides whether the line is worth reading at all.
 */
export interface ShopListedItem {
  name: string;
  /** How many are on the shelf, or null where the listing printed none. */
  quantity: number | null;
  /** `20 gold crowns`, `Free` — verbatim. */
  price: string;
  /** `You can't use`, or null when the counter said nothing against it. */
  note: string | null;
}

/**
 * What the counter said when this character asked `list`, in this room.
 *
 * The realm file is the lead and the counter is the authority: stock rotates,
 * a shop sells out, and a derivative edits the table — so this outranks the
 * shipped stock wherever the two name the same thing, and it is cleared the
 * moment the character completes another room, because a quotation is about
 * the shop it was made in. `at` is when it arrived; a quote is not refreshed
 * by standing still.
 */
export interface ShopListing {
  items: ShopListedItem[];
  at: number;
}

/**
 * What the last gang listing said, as a listing rather than as its rows.
 *
 * The members themselves go to the player registry, where they outlive any one
 * listing; this is the fact *about* the listing, which the rows cannot state.
 *
 * `short` is the header's count when it disagreed with the rows that parsed,
 * and null when they agreed. The server builds that count by incrementing
 * alongside each row it prints, so the two are equal by construction and a gap
 * means this client failed to read a row — a member missing from the card with
 * nothing saying so, which is the silent shrink the party roster already has
 * scar tissue from. Kept so the card can say the listing was short instead of
 * quietly drawing fewer people than the gang has.
 */
export interface GangListing {
  /** The gang the header named, or null where it named none. */
  gang: string | null;
  /** How many rows were read. */
  expected: number;
  /** The header's count where it disagreed with the rows read; null when it agreed. */
  short: number | null;
  at: number;
}

/**
 * What one bank last said it holds for this character.
 *
 * **Not part of the purse.** `Inventory.wealth` is what the character is
 * carrying; this is what a vault is holding, and the two move in opposite
 * directions on the same command. A bank is also not one number: a character
 * banks in several towns, and `bank` answers only for the one it is standing
 * in.
 *
 * `shop` is the realm's own shop id, and it is the key. The printed name is
 * not: the same vault is `Bank of Godfrey` on the wire, `The Bank of Godfrey
 * (#8)` on MajorMUD and `Bank of Godfrey` in the realm data, so merging by
 * name would list one bank twice for a character who has banked on both. The
 * id is absent on GreaterMUD, which prints no `(#N)` — hence null, and hence
 * the name as the fallback key, case-folded with any leading `The` gone.
 *
 * `at` is when this figure was last made true, and it is load-bearing rather
 * than decorative. A `bank` states it; a deposit or a withdrawal made in the
 * same room then *maintains* it, which is the standing shape here and is what
 * `Ledger.creditVault` (`parse/ledger.ts`) does — the sentence names no bank,
 * but the `bank` that answered in this room did, and the room has not changed.
 * What nothing can maintain is another session, another character, or interest, so
 * a balance is still a reading from a moment that may already have moved. A
 * card shows the time beside the figure so a stale number reads as stale
 * instead of as current.
 */
export interface BankBalance {
  /** The realm's shop id where the header printed one; null on a realm that does not. */
  shop: number | null;
  /** As the header spelled it, with any leading `The` removed. */
  name: string;
  /** On deposit, in copper. Zero is an emptied vault; a bank never asked is simply absent. */
  copper: number;
  /** When the bank stated it. */
  at: number;
}

/**
 * Folds a bank's printed name to something two realms can be compared on.
 *
 * The fallback key, used only where the header printed no shop id. `Bank of
 * Godfrey` and `The Bank of Godfrey` are one vault, and the realms disagree on
 * the article exactly as they disagree on the id — so the same normalisation
 * `bareName` does for an item is done here for a place. Deliberately *not*
 * `bareName` itself: that also strips a trailing parenthesis, which for a bank
 * is the shop id and is lifted by the pattern rather than discarded.
 */
export function bankKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/^the\s+/, '')
    .trim();
}

/**
 * The balance this character's record holds for a bank row: by the shop id
 * the header printed, searched across every row first, else by the name
 * through `bankKey`, since one realm prints no id (a null id matches no row
 * by id) and the two spell the article differently. Null is a vault nobody
 * has asked, never an empty one.
 */
export function balanceOf(
  shop: { id: number | null; name: string },
  banks: readonly BankBalance[]
): BankBalance | null {
  const byId = banks.find((bank) => bank.shop !== null && bank.shop === shop.id);
  if (byId) return byId;
  const key = bankKey(shop.name);
  return banks.find((bank) => bankKey(bank.name) === key) ?? null;
}

/**
 * What the realm says the prompt is, and whether the last prompt agreed.
 *
 * `reported` is `pro`'s `Statusline:` row, verbatim — the class-default word
 * `full`, or the template somebody set, this client or another. The tracker
 * builds an exact matcher from a template (`src/shared/statline.ts`) and reads
 * every prompt through it; `exact` says whether the last one fitted. Null
 * while there is no matcher — `full`, or a template the client cannot build
 * from — because the tolerant pattern is then the reader and there is nothing
 * for a prompt to agree with.
 *
 * `exp` is the `Exp=` figure the last prompt printed, as printed, and null on
 * a prompt that carries none. `expBehind` is how far that figure is behind
 * what `exp` or the stat sheet stated, and null until one of them has been
 * read beside a prompt carrying `Exp=`: the prompt's figure is unchecked
 * until then (`promptExpUnchecked`).
 */
export interface StatusLineFacts {
  reported: string | null;
  exact: boolean | null;
  exp: number | null;
  expBehind: number | null;
}

/**
 * What the prompt's `Exp=` was last found behind by, for the prompt arriving
 * now. Null on entering the realm: what the last stay measured is not carried
 * into this one, and the next `exp` measures it afresh.
 */
export function promptExpBehind(state: CharacterState): number | null {
  return state.phase === 'in-game' ? state.statline.expBehind : null;
}

/**
 * Whether the experience figure rests on a prompt nothing has checked.
 * MajorMUD Plus leaves a quest reward out of the prompt's `%x`, so a prompt's
 * figure can be far under the character's until `exp` or `st` states it.
 */
export function promptExpUnchecked(statline: StatusLineFacts): boolean {
  return statline.exp !== null && statline.expBehind === null;
}

/**
 * The character's experience, or null while it rests on a prompt nothing has
 * checked. What a rate or a difference is measured from: Soul's first prompt
 * back in the realm was 4,400,000 under `exp` (themajorbbs, 2026-11-28), and
 * a loop measured from it read 6.7M an hour against the 400k it made.
 */
export function checkedExp(state: CharacterState): number | null {
  return promptExpUnchecked(state.statline) ? null : state.progress.exp;
}

/**
 * What the realm says a race's attributes run between: floor at creation,
 * ceiling at full training.
 *
 * Six optional pairs rather than six required ones, because a derivative may
 * state some columns and not others, and an attribute with no stated range is
 * a different fact from one whose range happens to be narrow.
 */
export interface AttributeSpans {
  strength?: [number, number];
  intellect?: [number, number];
  willpower?: [number, number];
  agility?: [number, number];
  health?: [number, number];
  charm?: [number, number];
}

export interface CharacterState {
  phase: SessionPhase;
  /** See `RealmFamily`. */
  realm: RealmFamily | null;
  name: string | null;
  /**
   * Both names off the stat sheet — `Name: Festus Marcus` — for a surface
   * that titles itself with the whole of it. `name` stays the first, which is
   * what every listing and every sentence uses.
   */
  fullName: string | null;
  race: string | null;
  className: string | null;
  /** Gender, hair and eyes from a look at this character, or null before one. See `Appearance`. */
  appearance: Appearance | null;
  vitals: Vitals;
  room: Room;
  progress: Progress;
  inventory: Inventory;
  /**
   * Who else is in the realm.
   *
   * Seeded by a `who` listing and then *maintained* by the arrival and
   * departure broadcasts, which cost nothing: the server volunteers them, and
   * asking again would spend from the same command budget everything else
   * shares. An entry added that way is `provisional` until a listing confirms
   * what it is.
   */
  online: Adventurer[];
  /** The counter's own `list` for the room the character is in, or null. */
  shopListing: ShopListing | null;
  /** What the last `bg` said about this character's gang, or null before one. */
  gangListing: GangListing | null;
  /**
   * What each bank has said it holds, one entry per bank that has answered.
   *
   * **Merged, never replaced** — and that is the inversion worth noticing,
   * because every other listing on this state is authoritative and replaces
   * what was there. This one is authoritative about *one* bank: `bank`
   * reports the vault the character is standing in and says nothing whatever
   * about the others, so replacing the array would empty every other bank on
   * the strength of a command that never mentioned them.
   *
   * Empty until a bank has answered. A vault never visited is absence, not a
   * balance of zero — the distinction the whole state keeps, and here the
   * comfortable reading is the wrong one twice over: an unasked bank drawn as
   * empty is a character told they have no savings they in fact have.
   */
  banks: BankBalance[];
  /**
   * What was in each worn slot, kept across a death and across a session.
   *
   * **Not what is worn now** — that is `inventory.items`, where `equipped` and
   * `slot` say it. This is the memory of what *was*, and the two diverge at
   * exactly the moment it is wanted: dying takes everything off and leaves it
   * in the pack, and at that moment `slot` is null on every item, because a
   * slot is where the *listing* said something sits and the listing no longer
   * says.
   *
   * Seeded at `reset()` from the character's own record (`Belongings`) like
   * the balances above, and re-learned from every listing after that. Empty
   * before anything has been seen worn; a slot is never emptied by an item
   * coming off, only replaced by something else going into it — which is how
   * swapping a helm by hand quietly re-teaches it. See `shared/gear.ts`.
   */
  loadout: Loadout;
  /**
   * What the character hid, where and when, seeded from its record at
   * `reset()` like the loadout and kept by `You hid` / `You took`. See
   * `src/shared/stash.ts`.
   */
  stash: Stash;
  /**
   * Where this character's corpses lie, one per room, seeded from its record
   * at `reset()` like the stash. A death adds one and walking into the room
   * takes it off; every map draws a gravestone on each (`useRoomMarks`). See
   * `src/shared/corpses.ts`.
   */
  corpses: Corpses;
  /**
   * What each death left on the floor and is not back yet, one list a death,
   * seeded from its record at `reset()` like the stash. A death writes one
   * from the inventory, `You took` crosses an item off, and a list goes when
   * nothing is out or `deathPile.forgetHours` after its pick-up. See
   * `src/shared/deathPile.ts`.
   */
  deathPiles: DeathPiles;
  /**
   * What this character picked up of other players' and has not given back
   * yet, one list a player, seeded from its record like the stash. See
   * `src/shared/heldLoot.ts`.
   */
  heldLoot: HeldLoots;
  /**
   * The bosses this character is flagged for and its summon charges, on a
   * realm with personal monster spawns; null until a line there spoke of
   * either. See `src/shared/personalSpawns.ts`.
   */
  spawns: PersonalSpawns | null;
  /**
   * Where the character last died, and when (todo 07, 2026-09-12).
   *
   * Written at `user-dies` from the room the character was standing in,
   * *before* the trail is cleared — the trail clear is right for the escape
   * and destroys the one fact going back for the kit needs. Kept across a
   * socket like the loadout, because a reconnect after a death is the common
   * case; null until a death, and null on a new session.
   */
  lastDeath: { map: number | null; number: number | null; name: string | null; at: number } | null;
  /**
   * The room a `look <direction>` described, read as a different room from
   * the one the character stands in (todo 08, 2026-09-12). `RestAway` reads
   * it before stepping into a neighbour to rest; nothing else changes on a
   * peek, which is `Room.coffee`'s `wasLooking` rule kept. Null until a peek
   * is answered, and the last one afterwards — `at` says how stale.
   */
  peeked: { direction: Direction | null; room: Room; at: number } | null;
  /**
   * The last `rm` answer the server printed beyond its coordinates
   * (`src/shared/survey.ts`). Kept with the room it describes and read through
   * `surveyHere`: a step away hides it, and walking back in shows it again
   * with its age, since `Spawn:` may have changed since.
   */
  survey: RoomSurvey | null;
  /**
   * What the character sees by, worked out from the race, the kit and the
   * pack — `src/shared/light.ts`. Null until the realm has named the race or
   * a listing has read the pack, because a sight worked out from nothing is a
   * number that says the character can see in the dark when nobody has said.
   * Recomputed by the tracker at the one place a state is committed, the way
   * `loadout` is.
   */
  sight: Sight | null;
  /**
   * What the realm says this race's six attributes run between, or null.
   *
   * Joined from the race table beside `sight` and for the same reason: a
   * number on a stat sheet says nothing on its own, and 93 strength against
   * the Kang range of 55 to 160 says how far up its own race this character
   * has come. Null until the realm has named the race, and an attribute the
   * realm states no range for is simply absent — the sheet then draws that one
   * plainly rather than against a range nobody stated.
   */
  attributeSpans: AttributeSpans | null;
  /**
   * Whether a fight is on.
   *
   * Kept as its own field beside `combat.engaged` because they answer different
   * questions: the server's `*Combat Engaged*` marker is authoritative and
   * arrives on a status line, and blows can land before or after it. Guards and
   * the HUD read this; `combat` describes the fight it is in.
   */
  inCombat: boolean;
  combat: Combat;
  /**
   * What this character's fighting has added up to — the Combat Stats card.
   *
   * Beside `combat` rather than inside it, because `combat` is emptied every
   * time a fight ends (`NO_COMBAT`) and this is the thing that must survive
   * that. Reset by `leaveRealm`, like everything else that stops being true
   * when a character is no longer in the realm.
   */
  tally: CombatTally;
  party: Party;
  /** Whether this character is moving unseen. See `Stealth`. */
  stealth: Stealth;
  /**
   * Whether this character is on the ground and refusing every command
   * (todo 20, 2026-09-12).
   *
   * **Not an affliction.** The four in `afflictions` are conditions a
   * character has *while acting*, and three of them are three-state because
   * nobody may have said. This is a floor under acting at all: the server
   * prints `You drop to the ground!` at `CurHP < 1` and answers every command
   * with `MortallyWounded`'s sentence until the character is up.
   *
   * **Recoverable, which is why it is worth holding.** `Misc.DeathHP` is −30
   * (The Experiment: 2 lower for every level, −70 at level 20, and a larger
   * bleed, so it still takes about 15 minutes), so that many hit points
   * separate dropping from dying; bleeding costs one a tick, `aid <name>` from
   * another player stops the bleeding, and a character no longer bleeding
   * regains one a tick. A client that goes quiet leaves room for all three;
   * one that keeps sending spends the budget on refusals.
   *
   * Two-state and not three, because unlike an affliction the *absence* of
   * evidence is decisive here: a status line with positive health is proof the
   * character is up, and there is no window in which nobody has said.
   */
  mortallyWounded: boolean;
  /** What the server has said is wrong with this character. See `Affliction`. */
  afflictions: Afflictions;
  /**
   * The duration spells the wire has confirmed on this character, newest last.
   *
   * A record of casts and wear-offs, not a claim of effect: a buff the server
   * ended with a sentence the client cannot read (the per-spell custom
   * endings — `Your skin returns to normal.` — are unenumerable realm message
   * data) stays here until the configured fallback clock or a death removes
   * it. `Blessings` is the reader.
   */
  buffs: ActiveBuff[];
  /**
   * What the `sp` / `pow` listing said this character knows — null until one
   * has been read, which is not the same as an empty book. Null is what a
   * settings screen shows as "not read yet" rather than "knows nothing";
   * `Belongings` seeds it from the last session on the same realm.
   */
  spellbook: KnownSpell[] | null;
  /**
   * What the last `abil` said, or null until one has been read.
   *
   * Not seeded from the last session, unlike the spellbook: a quest counter
   * moves while somebody plays, and a stale one would tell the quest book a
   * chain is further along than it is — the reassuring direction, which is the
   * one this project refuses.
   */
  abilities: AbilitySums | null;
  /**
   * What each `stat all` said, newest first, one per basis and monster
   * (`keepSheet`), or null until one has been read. Each carries what it was
   * computed from; `statedNow` says what of the matching one still holds.
   */
  stated: readonly StatedSheet[] | null;
  /** See `StatusLineFacts`. */
  statline: StatusLineFacts;
  /** Epoch ms of the last status line, i.e. the last confirmed heartbeat. */
  lastStatusAt: number | null;
  /** Epoch ms of the last change to any of the above. */
  updatedAt: number | null;
}

export const EMPTY_CHARACTER: CharacterState = {
  phase: 'unknown',
  realm: null,
  name: null,
  fullName: null,
  race: null,
  className: null,
  appearance: null,
  vitals: {
    hp: null,
    mana: null,
    manaType: null,
    hpMax: null,
    manaMax: null,
    resting: false,
    meditating: false
  },
  room: emptyRoom(),
  progress: {
    level: null,
    exp: null,
    expNeeded: null,
    lives: null,
    expTable: null,
    expThisSession: 0,
    realmEnteredAt: null,
    strength: null,
    picklocks: null,
    martialArts: null,
    magicRes: null,
    intellect: null,
    willpower: null,
    agility: null,
    health: null,
    charm: null,
    perception: null,
    stealthSkill: null,
    thievery: null,
    traps: null,
    tracking: null,
    spellcasting: null,
    armourClass: null,
    damageResist: null,
    cp: null
  },
  inventory: {
    items: [],
    keys: [],
    wealth: null,
    coins: NO_COINS,
    encumbrance: null,
    encumbranceMax: null,
    encumbranceWord: null,
    listedAt: null,
    rows: [],
    maybeRows: []
  },
  online: [],
  shopListing: null,
  gangListing: null,
  banks: [],
  loadout: [],
  stash: [],
  corpses: [],
  deathPiles: [],
  heldLoot: [],
  spawns: null,
  mortallyWounded: false,
  lastDeath: null,
  peeked: null,
  survey: null,
  sight: null,
  attributeSpans: null,
  inCombat: false,
  combat: NO_COMBAT,
  tally: NO_TALLY,
  party: NO_PARTY,
  stealth: 'unknown',
  afflictions: NO_AFFLICTIONS,
  buffs: [],
  spellbook: null,
  abilities: null,
  stated: null,
  statline: { reported: null, exact: null, exp: null, expBehind: null },
  lastStatusAt: null,
  updatedAt: null
};

/** The fields that say when a state was read, and nothing about the character. */
const STAMPS: ReadonlySet<string> = new Set<keyof CharacterState>(['lastStatusAt', 'updatedAt']);

/**
 * Whether `next` says anything `was` does not, when each was read aside. Each
 * part is compared as the object it is, since a part no line moved is the
 * object it was. A status line restating the last one moves the stamps alone,
 * and that is 55% of a character's updates (Festus's 96 minutes, 11,476 of
 * 20,909, 2026-12-14). A stamp read for the first time, or no longer read,
 * says more: unknown and known are two answers.
 */
export function saysMore(was: CharacterState, next: CharacterState): boolean {
  if (was === next) return false;
  const before = was as unknown as Record<string, unknown>;
  const after = next as unknown as Record<string, unknown>;
  for (const key in after) {
    if (after[key] === before[key]) continue;
    if (!STAMPS.has(key) || after[key] === null || before[key] === null) return true;
  }
  for (const key in before) if (!(key in after)) return true;
  return false;
}

/** Fraction 0–1, or null when either side is unknown. */
export function ratio(current: number | null, max: number | null): number | null {
  if (current === null || max === null || max <= 0) return null;
  return Math.min(1, Math.max(0, current / max));
}

/* -------------------------------------------------------------------------- */
/* Thresholds                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * How alarming a vital is.
 *
 * `unknown` is a first-class level, not a stand-in for `ok`. Until the stat
 * sheet has been seen the status line carries no maximum, so there is no
 * fraction to compare and nothing honest to say about it — and painting a bar
 * red because a maximum has not arrived yet is worse than saying nothing.
 */
export type VitalLevel = 'unknown' | 'ok' | 'caution' | 'critical';

/**
 * Where a meter turns yellow and where it turns red, as fractions of maximum.
 *
 * Fractions rather than points, so the thresholds scale with the character: 25%
 * is 7 HP at level one and 750 at level fifty, and both are the same amount of
 * trouble. `megamind-client` got this half right — its `hangIfBelow` was a
 * percentage of maximum, but its healing trigger was a hard-coded `health < 25`
 * that means "almost dead" early on and "a scratch" later.
 */
export interface VitalThresholds {
  /** At or below this fraction of maximum, the meter warns. */
  caution: number;
  /** At or below this fraction, it alarms. Never above `caution`. */
  critical: number;
}

/**
 * Classify a vital against its thresholds.
 *
 * Comparison is `<=` on purpose: a threshold of 0.25 means "25% is already
 * critical", which is how a player reads it. Both bounds are treated as
 * fractions of the maximum, so this is the one place the scaling lives.
 */
export function vitalLevel(
  current: number | null,
  max: number | null,
  thresholds: VitalThresholds
): VitalLevel {
  const fraction = ratio(current, max);
  if (fraction === null) return 'unknown';
  // `critical` is clamped to `caution` at load, but a caller passing literals
  // should still get the more urgent of the two rather than the earlier test.
  if (fraction <= Math.min(thresholds.critical, thresholds.caution)) return 'critical';
  if (fraction <= thresholds.caution) return 'caution';
  return 'ok';
}

/**
 * The gang the realm roster names for one character, or `undefined` for unsaid.
 *
 * Three answers, not two, and the third is the point: a name the roster has
 * never listed, or listed only from an arrival broadcast, is **unknown** —
 * `undefined` — while a row a listing wrote in full and left without a gang
 * has none, which is a real `null`. Collapsing the two would let a client
 * decide somebody is not in its gang on the strength of never having asked,
 * and the standing rule is that unknown is never the reassuring answer.
 *
 * Here rather than in `remotes.ts` because it is a fact about the roster, and
 * three readers want it: the permission gate in `evidenceAbout` (`RemoteEvidence.ts`), the
 * Gang card, and the flyout that says why somebody is getting through.
 */
export function gangOnRoster(
  state: CharacterState,
  name: string | null
): string | null | undefined {
  if (name === null) return undefined;
  const entry = state.online.find((row) => row.name.toLowerCase() === name.trim().toLowerCase());
  if (entry === undefined) return undefined;
  if (entry.gang !== null) return entry.gang;
  return entry.provisional ? undefined : null;
}

/**
 * This character's own gang, per the roster — `undefined` while nothing has said.
 *
 * Its own row is on the same listing every other row is, which is what makes a
 * comparison possible without a self-`look` (whether that prints the gang has
 * never been observed, and is not needed).
 */
export function ownGang(state: CharacterState): string | null | undefined {
  return gangOnRoster(state, state.name);
}

/**
 * Has this name **joined** this character's party?
 *
 * Here rather than in either caller because it is the party half of one
 * permission gate, and the gate has two readers: `evidenceAbout` (`RemoteEvidence.ts`), which
 * answers the `@` command, and the Player flyout's Access face, which tells the
 * player whether it will be answered. `AutoCombat.quarry`'s lesson is that two
 * halves of one gate in two files agree exactly until one of them is edited.
 *
 * **An invitation is not membership.** `invited` marks an offer nobody has
 * accepted — the listing prints `[Invited]` where the health and the flag would
 * be — so a row carrying it is not counted. That closes half of the objection
 * that retired the old `party` permission *ground*: if an offer counted,
 * `invite` would be the gesture by which anybody handed themselves this
 * character's party remotes.
 *
 * **It does not close the other half, and that is stated rather than glossed.**
 * `withJoined` puts a full member on the roster for `<name> started to follow
 * you.` without asking whether this character ever invited them, and on this
 * realm following somebody is how a party is joined — so if the server honours
 * an uninvited `follow`, that verb is the same gesture one word along. Nobody
 * has asked the wire; `npm run probe:party -- --pair soul,yang` is where to.
 * What bounds the cost meanwhile is the shipped grant, which is two facts
 * about this character's own body (`RemotesConfig.party`).
 *
 * Two-state, unlike `gangOnRoster`. A gang is learned from a `who` row that may
 * never have been read, so *nobody has said* is a real state there; the party
 * roster is this client's own listing, established by `party` and kept true by
 * the sentences the server volunteers, so a name not on it is a name not in the
 * party.
 */
export function joinedTheParty(state: CharacterState, name: string | null): boolean {
  if (name === null) return false;
  const key = name.trim().toLowerCase();
  if (key.length === 0) return false;
  return state.party.members.some((member) => !member.invited && member.name.toLowerCase() === key);
}

/**
 * How the realm ranks this character, from the roster's own row for it.
 *
 * The `who` listing is the only place it appears — the stat sheet does not
 * carry it — so this is null until one has arrived, which is the ordinary state
 * for the first few seconds of a session and is why every consumer treats null
 * as *unknown* rather than as neutral. Here beside `ownGang` because four
 * readers want it — the rule engine's threat count, auto-combat's pick, the
 * hang-up watch and the roster notices — and two of them had grown their own
 * copy of these four lines.
 */
export function ownAlignment(state: Pick<CharacterState, 'name' | 'online'>): Alignment | null {
  if (state.name === null) return null;
  const mine = state.name.toLowerCase();
  return state.online.find((entry) => entry.name.toLowerCase() === mine)?.alignment ?? null;
}

/** What a monster weighs about this character before it is struck (`attacksOnSight`). */
export function standingOf(state: Pick<CharacterState, 'name' | 'online' | 'inventory'>): Standing {
  return { alignment: ownAlignment(state), pack: packRows(state.inventory) };
}

/**
 * The party members standing here under `share` of their health, by name
 * (todo 831): what a leader waits for (`PartyConfig.waitBelow`). Not this
 * character, not an invitation nobody accepted, and not a member who has
 * walked out of the room, who has stood up. An unstated health is not low.
 */
export function membersBelow(state: CharacterState, share: number): string[] {
  if (share <= 0) return [];
  const here = standingHere(state);
  return joinedMembers(state)
    .filter((member) => here.has(member.name.toLowerCase()))
    .filter((member) => member.health !== null && member.health < share)
    .map((member) => member.name);
}

/**
 * Leading, the members standing here whose class the realm says can sneak
 * (`stealthClass`, the class row's `ClassStealth`): whose next fight opens
 * with a backstab if they get into the shadows first. Empty while following,
 * and an unknown class or one with no row never counts.
 */
export function sneakersHere(
  state: Pick<CharacterState, 'name' | 'party' | 'room'>,
  stealthClass: (className: string) => boolean | null
): string[] {
  if (state.party.following !== null) return [];
  const here = standingHere(state);
  return joinedMembers(state)
    .filter((member) => here.has(member.name.toLowerCase()))
    .filter((member) => member.className !== null && stealthClass(member.className) === true)
    .map((member) => member.name);
}

/** The names of the people standing in this room, lower-cased. */
export function standingHere(state: Pick<CharacterState, 'room'>): Set<string> {
  return new Set(state.room.occupants.map((who) => who.name.toLowerCase()));
}

/** Everybody besides this character who has joined its party: an invitation is not membership. */
export function joinedMembers(state: Pick<CharacterState, 'name' | 'party'>): PartyMember[] {
  const self = state.name?.toLowerCase() ?? null;
  return state.party.members.filter(
    (member) => !member.invited && member.name.toLowerCase() !== self
  );
}

/**
 * The levels of the joined members walking behind a leading character, null
 * for one whose own client never answered `@stats`; following, none, since
 * the leader's walk decides the way.
 */
export function walkerLevels(state: Pick<CharacterState, 'name' | 'party'>): (number | null)[] {
  if (state.party.following !== null) return [];
  return joinedMembers(state).map((member) => member.sheet?.level ?? null);
}

/** Whom this character's party has invited and nobody has answered for, by name. */
export function invitedMembers(state: Pick<CharacterState, 'party'>): string[] {
  return state.party.members.filter((member) => member.invited).map((member) => member.name);
}

/** The joined member called `name`, whatever its case, or undefined. */
export function joinedMember(
  state: Pick<CharacterState, 'name' | 'party'>,
  name: string
): PartyMember | undefined {
  const key = name.toLowerCase();
  return joinedMembers(state).find((member) => member.name.toLowerCase() === key);
}

/** The same, by name. */
export function partyMembers(state: CharacterState): string[] {
  return joinedMembers(state).map((member) => member.name);
}

/** The members of the party this character leads: none while it follows somebody. */
export function ledMembers(state: CharacterState): string[] {
  return state.party.following === null ? partyMembers(state) : [];
}

/** Whether anybody besides this character has joined its party. */
export function inAParty(state: CharacterState): boolean {
  return joinedMembers(state).length > 0;
}

/** Whether this character is with a party at all: following a leader, or joined by anybody. */
export function withAParty(state: CharacterState): boolean {
  return state.party.following !== null || inAParty(state);
}

/** The row called `name` in the party list, whatever its case and whether or not it has joined, or undefined. */
export function memberNamed(
  state: Pick<CharacterState, 'party'>,
  name: string | null
): PartyMember | undefined {
  if (name === null) return undefined;
  const key = name.toLowerCase();
  return state.party.members.find((member) => member.name.toLowerCase() === key);
}

/** The party member this character follows, from the party list, or undefined. */
export function leaderOf(state: CharacterState): PartyMember | undefined {
  return memberNamed(state, state.party.following);
}

/** Whether this character follows `who` (`party.following`). */
export function follows(state: CharacterState, who: string): boolean {
  return state.party.following?.toLowerCase() === who.trim().toLowerCase();
}

/**
 * Whether `Also here:` lists a monster, a room's own resident included
 * (`GateFacts.monstersHere`). A name nobody has placed is not counted.
 */
export function monstersListed(room: Pick<Room, 'occupants'>): boolean {
  return room.occupants.some((who) => who.kind === 'mob');
}

/**
 * Whether the server has placed this room since login, rather than the client
 * remembering where the character stood before (`resolvedBy: 'remembered'`).
 */
export function placedByServer(room: Pick<Room, 'map' | 'number' | 'resolvedBy'>): boolean {
  return room.map !== null && room.number !== null && room.resolvedBy !== 'remembered';
}

/**
 * What a room's placement rests on: evidence of its own (an address, a name or
 * exits only one room has, a draw's landing), the room before it (a step from
 * there), a guess (a dark room placed by the step alone), or nothing the
 * server printed since login.
 */
export type PlacedOn = 'own' | 'before' | 'guess' | 'none';

export function placedOn(resolvedBy: Room['resolvedBy']): PlacedOn {
  switch (resolvedBy) {
    case 'coordinates':
    case 'unique-name':
    case 'exit-signature':
    case 'scattered':
    case 'also-here':
      return 'own';
    case 'movement':
    case 'neighbour':
    case 'chain':
      return 'before';
    case 'dead-reckoning':
      return 'guess';
    case 'remembered':
    case null:
      return 'none';
    default: {
      const unhandled: never = resolvedBy;
      return unhandled;
    }
  }
}

/**
 * Whether a fight is running around this character right now: the server's
 * own flag, or anything this client has recorded as swinging.
 *
 * The second half makes it a walk's question and not a repeat of
 * `state.inCombat`. `CharacterTracker` files an attacker the moment a blow
 * names one, a round before `*Combat Engaged*` on a monster that opened the
 * fight, and a step sent in that round walks the character out of a fight it
 * is in, which `cancelQueued` cannot recall.
 *
 * `Recovery.fightIsHere` asks the narrower question resting needs: it falls
 * back to "is anybody standing here" to explain a flag with nothing behind
 * it, and for a walk a monster standing in the room is not by itself a reason
 * to stop. Both rest on the same measurement: the flag outlives an escape by a
 * median 3,493ms and a confirmed move clears `attackers` and `target`, so a
 * character that got away reads as fighting for about three seconds and then
 * walks on. Kept beside the state it reads, so every module and an extension
 * ask one way.
 */
export function fightIsRunning(state: CharacterState): boolean {
  return state.inCombat || state.combat.attackers.length > 0 || state.combat.target !== null;
}

/** A monster, or someone unknown: an occupant the client does not know is a player. */
const notAPlayer = (occupant: RoomOccupant): boolean => occupant.kind !== 'player';

/**
 * A monster this character can fight. One marked `(Petrified)` cannot be
 * attacked by this character and picks no fight with it (`RoomOccupant.petrified`).
 */
export const canBeFought = (occupant: RoomOccupant): boolean =>
  occupant.kind === 'mob' && !occupant.petrified;

/**
 * Whether a monster petrified for this character stands in the room. While
 * one lives there the server refuses a heal on anyone but the caster (`A dark
 * force prevents your healing magic here!`).
 */
export function petrifiedHere(state: CharacterState): boolean {
  return state.room.occupants.some((occupant) => occupant.petrified);
}

/** Not a player, and not a monster petrified for this character. */
const couldFight = (occupant: RoomOccupant): boolean => notAPlayer(occupant) && !occupant.petrified;

/** Anything in the room that could be fought: a monster not petrified for this character, or someone unknown. */
export function monstersHere(state: CharacterState): boolean {
  return state.room.occupants.some(couldFight);
}

/** How many in the room could be fought, as `monstersHere` reads them. */
export function monstersCounted(state: CharacterState): number {
  return state.room.occupants.filter(couldFight).length;
}

/** Anything in the room that is not a player, a petrified monster included: its area spells still land. */
export function anythingHere(state: CharacterState): boolean {
  return state.room.occupants.some(notAPlayer);
}

/** What says a fight is here when the state does not: asked of the session, never worked out. */
export interface FightSigns {
  /** A monster still in `state`'s room hit or swung at this character lately (`HangUpWatch.swungHere`). */
  monsterSwung(now: number, state: CharacterState): boolean;
  /** A monster auto-combat would open on here now (`AutoCombat.quarry`). */
  quarry(state: CharacterState): boolean;
}

/** No signs wired: the state alone answers, as it did before todo 131. */
export const NO_FIGHT_SIGNS: FightSigns = { monsterSwung: () => false, quarry: () => false };

/**
 * A fight the state has stopped showing: a monster still here that swung at
 * the character lately, or one auto-combat is about to open on (todo 131).
 * A heal's `*Combat Off*` clears the flag, the attackers and the target
 * together while the monster goes on swinging, and an `aa` unanswered is
 * not yet a fight on the state. The monster that swung must still be here,
 * so a run that got out reads as out and a kill beside a monster that never
 * swung reads as over.
 */
export function fightSigned(state: CharacterState, signs: FightSigns, now: number): boolean {
  return signs.monsterSwung(now, state) || signs.quarry(state);
}

/** `fightIsRunning`, or a fight only the signs show: the one test for a cast or a search. */
export function fightHere(state: CharacterState, signs: FightSigns, now: number): boolean {
  return fightIsRunning(state) || fightSigned(state, signs, now);
}

/**
 * The same arrival in the same room: the name alone is not enough, since the
 * desert is a thousand rooms called `Scorching Desert` (`Room.arrival`).
 */
export function sameVisit(
  a: Pick<Room, 'name' | 'arrival'>,
  b: Pick<Room, 'name' | 'arrival'>
): boolean {
  return a.name === b.name && a.arrival === b.arrival;
}
