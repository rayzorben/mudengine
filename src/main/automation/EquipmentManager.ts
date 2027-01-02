/**
 * Which kit the character should be in, and getting it there (todo 00).
 *
 * The gear buttons beside this are presses — *put back what was on*, *wear
 * everything* — and what a press cannot say is *these boots while walking and
 * those while fighting*. That is a decision rather than an action, and one the
 * client is already in a position to make: it knows whether a route is under
 * way, whether anything is swinging, and what is being swung at.
 *
 * The kit is the default set, with whichever set applies laid over it and
 * what the sets took off from a slot the default does not name put back
 * (`wornBefore`); the plan is the diff against what is worn. The ordering
 * rules — the off-hand coming off before a two-hander, the weapon hand before
 * the rest — are `swapPlan`'s and pure. See `mudengine-automation` § *The kit
 * is a set of sets, chosen by what is happening*.
 */
import type { CommandQueue } from './CommandQueue';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Priority } from '../../shared/automation';
import type { Block } from '../../shared/blocks';
import {
  fightSigned,
  fightIsRunning,
  monstersListed,
  type CarriedItem,
  type CharacterState,
  type FightSigns
} from '../../shared/character';
import type { GearConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { mobKey } from '../../shared/world';
import { mobListed } from '../../shared/mobRules';
import { backstabWorth, derivedBackstabWeapon, withBackstabWeapon } from '../../shared/backstab';
import {
  defaultSet,
  comingOff,
  displacedBy,
  equip,
  kitFor,
  OFF_HAND_KEY,
  WEAPON_KEY,
  offRoundPlan,
  overlayFor,
  setItems,
  swapPlan,
  unequip,
  wornBefore,
  wearsOver,
  wornOnceOn,
  type DressFor,
  type GearSet,
  type GearSituation,
  type GearPlan,
  type PlaceLayer,
  type RestFor,
  type TakenOff,
  type Wearer,
  placeKey
} from '../../shared/gear';
import { heldWeapon, otherHandInTheWay, type HandsClash, type HandsGive } from '../../shared/hands';
import { sameItem, WEAPON_HAND } from '../../shared/items';
import type { WieldReason } from '../../shared/reach';
import { GearAsks } from './GearAsks';
import { clashNotices } from './gearNotices';
import { HandsBack, owedNames, type BackStep, type OwedBack } from './HandsBack';
import type { SessionModule } from './Module';
import {
  PlaceGear,
  placeKeptWords,
  placeSourcesWords,
  placeWithheldWords,
  withheldBy,
  type PlaceGearSources
} from './PlaceGear';
import { PlannedGear } from './PlannedGear';
import { WearRefused } from './WearRefused';

/** What a weapon wanted for a fight asks of a bless item's swap. */
export interface BlessSwap {
  /**
   * Hands the weapon hand over from a bless weapon's swap: what is left of it
   * is dropped and the weapon it would have put back is returned, or null
   * where no swap had started.
   */
  yieldHand(): string | null;
}

export interface EquipmentSources extends PlaceGearSources {
  /** Which slot the realm says an item goes in, by name, or null. */
  slotOf(name: string): string | null;
  /** One hand or two, off `Items.WeaponType`, or null where the realm cannot say. */
  handsOf(name: string): 1 | 2 | null;
  /** Whether the next fight opens with a backstab with these in hand (`AutoCombat`). */
  opensWithBackstab(weapons: readonly string[]): boolean;
  /** The swap that puts a bless item on for its `use` (`AutoInvoke`). */
  blessSwap(): BlessSwap;
  /**
   * What a rest or `med` `Recovery` would ask for is for, where the client may
   * sit the character down (`Recovery.dressFor`, `mayRest`); else null.
   */
  restFor(state: CharacterState): DressFor | null;
  /** Who the character is, for which carried weapons it may wield (`wearerOf`). */
  wearer(): Wearer;
  /** Whether the server refused a backstab with this weapon this session (`AutoCombat`). */
  refusesBackstabWith(weapon: string): boolean;
  /** A fight the state stopped showing (`fightHere`), such as the one a `wear` broke. */
  readonly signs: FightSigns;
}

export interface EquipmentEvents {
  notice?: NoticeSink;
}

/** The fight dressed for: its monster, and when the attack about to open it went, until it is answered. */
interface Fight {
  target: string | null;
  openedAt: number | null;
}

/** A carried weapon taken up for a monster the hand cannot hurt, and put back after. */
const SWAP: DecisionKind = 'weapon-swap';

/**
 * What a wield is recorded under and says, by why the weapon went in hand:
 * the reach's swap is Swap Weapon When Immune's, a row's weapon the monster
 * list's (`decisionSettings.ts`).
 */
const WIELDS: Record<
  WieldReason,
  { kind: DecisionKind; says(weapon: string, target: string): string }
> = {
  reach: {
    kind: SWAP,
    says: (weapon, target) => t('automation.gear.reachWield', { weapon, target })
  },
  row: {
    kind: 'row-weapon',
    says: (weapon, target) => t('automation.gear.rowWield', { weapon, target })
  }
};
const OFF_ROUND: DecisionKind = 'off-round-use';

export class EquipmentManager implements SessionModule {
  /** The commands sent and not yet answered, so one the server swallowed is not resent per line. */
  private readonly asks = new GearAsks();
  /** Items said to be missing, once each, until the pack holds them again. */
  private readonly saidMissing = new Set<string>();
  /** Items said to be left off for what the other hand holds, once each a session. */
  private readonly saidClash = new Set<string>();
  /** When the off-round invocation last went out. */
  private invokedAt = 0;
  /** Rounds seen since the last invocation, so `everyRounds` counts rounds and not seconds. */
  private roundsSince = 0;
  /**
   * The weapon put in hand for a monster the hand could not hurt (todo 46)
   * or its row names (null once the server refused it), what it replaced, the
   * off-hand item a two-hander took off, and that monster's key: both wait
   * until the monster is gone (`reachedBack`).
   */
  private reached: {
    weapon: string | null;
    was: string | null;
    offHand: string | null;
    target: string;
    why: WieldReason;
  } | null = null;
  /** What went back in the hands after `reached`, until the pack shows it on. */
  private readonly handsBack: HandsBack;
  /** The fight under way and its monster, kept across the `*Combat Off*` a `wear` causes. */
  private fight: Fight | null = null;
  /** Whether a route or a lap was under way at the last update, for a fight that opens between two. */
  private moving = false;
  /** The armour the room calls for (todo 69). */
  private readonly place: PlaceGear;
  /** What the place layer last asked for, so its notice is said once a change. */
  private placeSaid = '';
  /** Set items said to be kept off by what the place holds, once each while it holds anything. */
  private readonly saidWithheld = new Set<string>();
  /**
   * What the sets took off, to go back on when none fills its slot
   * (`wornBefore`). Kept across `reset`: a link lost in the resting set comes
   * back in it, and what it replaced is still owed.
   */
  private before: readonly TakenOff[] = [];
  /** The vital the rest under way was dressed for, so health filling turns the kit to mana once. */
  private restedFor: RestFor | null = null;
  /** When a step was about to end a rest the status line still shows, or null (`leavingRest`). */
  private leftRestAt: number | null = null;
  /** Backstab weapons said to be carried while the sets are off, once each a session. */
  private readonly saidBackstab = new Set<string>();
  /** Weapons the server would not put in hand, left out of the next reach. */
  private readonly wearRefused = new WearRefused();
  /** The last plan, and its commands still queued: one a later plan leaves out never goes. */
  private readonly planned = new PlannedGear();
  /** The pack as `withGoingOn` last read it: `PlaceGear` keeps its readings by the listing. */
  private going: { from: CarriedItem[]; names: string; items: CarriedItem[] } | null = null;

  constructor(
    private config: GearConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly sources: EquipmentSources,
    private readonly events: EquipmentEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {
    this.place = new PlaceGear(sources, (item) => this.wearRefused.refuses(item));
    this.handsBack = new HandsBack(now);
  }

  configure(config: GearConfig, enabled: boolean): void {
    this.config = config;
    this.enabled = enabled;
  }

  /**
   * A new session or a closed socket. The kit is forgotten rather than kept:
   * a character comes back dressed in whatever the server says, and a
   * remembered set would be this module believing it had already dressed one
   * it has never seen.
   */
  reset(): void {
    this.asks.clear();
    this.saidMissing.clear();
    this.saidClash.clear();
    this.invokedAt = 0;
    this.roundsSince = 0;
    this.reached = null;
    this.handsBack.reset();
    this.fight = null;
    this.moving = false;
    this.planned.clear();
    this.going = null;
    this.place.reset();
    this.placeSaid = '';
    this.saidWithheld.clear();
    this.restedFor = null;
    this.leftRestAt = null;
    this.saidBackstab.clear();
    this.wearRefused.reset();
  }

  /** The player's own sets. */
  private get acting(): boolean {
    return this.enabled && this.config.enabled;
  }

  /** The armour the room calls for, its own switch (`automation.gear.resists`). */
  private get placing(): boolean {
    return this.enabled && this.config.resists && this.sources.carrying?.() !== true;
  }

  /**
   * Dress for the situation, on every state change.
   *
   * `moving` is the session's to answer — a route or a lap under way — because
   * it is the one half of the situation that is not on the wire.
   */
  onCharacter(state: CharacterState, moving: boolean): void {
    this.wearRefused.atLevel(state.progress.level);
    this.moving = moving;
    this.dress(state, moving, this.leavingRest(state));
  }

  /**
   * Whether a step has ended the rest `state` still shows. The room a step
   * lands in is read before the status line that drops `(Meditating)`, and
   * the mana set went back on in between: Soul walked on in the golden
   * chalice (OCI, 2027-01-02 18:14:56 UTC). A step with no answer is given up
   * on after `staleMoveMs`.
   */
  private leavingRest(state: CharacterState): boolean {
    const { resting, meditating } = state.vitals;
    const left = this.leftRestAt;
    if (left === null) return false;
    if ((resting || meditating) && this.now() - left < tuning().parse.staleMoveMs) return true;
    this.leftRestAt = null;
    return false;
  }

  /**
   * An attack that is no backstab is about to go at `target`
   * (`AutoCombatEvents.opens`): the fight's set goes on now, in `combat` and
   * so ahead of that attack in the queue. Worn behind it, a `wear` broke the
   * fight the attack had begun (`EquipCommand.cs:120-123`) and the attack went
   * again: Cretin's `msto`, two `wear`s and a second `msto` at ten bats (OCI,
   * 2026-12-12).
   */
  fightOpens(state: CharacterState, target: string): void {
    this.dress(state, this.moving, false, target);
  }

  /**
   * `stepping` is the walker's next step about to go, which stands a resting
   * character up; `opening` is the monster an attack is about to open on.
   */
  private dress(
    read: CharacterState,
    moving: boolean,
    stepping: boolean,
    opening: string | null = null
  ): void {
    if (read.phase !== 'in-game') return;
    // An unlisted pack shows nothing worn, which is not a `remove` answered.
    if (read.inventory.listedAt !== null) this.asks.settle(read.inventory.items);
    const state = this.withGoingOn(read);
    /*
     * Resting, and no step about to go: a `wear` would stand the character up
     * (`EquipCommand.cs:135,143`) and the next rest tick would pay nothing
     * (`CalcRestTick`'s `BeenResting`). The resting set goes on before the
     * `rest`, ahead of it in the same band; anything else, the reach weapon's
     * return included, waits for the step or the fight that stands it up anyway.
     * A wear leaves meditation alone (orohost wire, todo 860), so nothing waits.
     * A put-back owed with a monster here stands it up too: no fight opens
     * until the put-back is on (`owedBack`), so nothing else would.
     */
    const backHere = this.owedBack(state) !== null && monstersListed(state.room);
    const leavesRest = stepping || opening !== null || fightIsRunning(state) || backHere;
    const holding = state.vitals.resting && !leavesRest;
    this.checkBack(read, holding);
    if (!holding) this.reachedBack(state);
    if (!this.acting) this.sayBackstabWeapon(state);
    if (!this.acting && !this.placing) return;
    /*
     * An unlisted pack is not an empty one. Nothing is worn off a listing
     * nobody has read, and nothing is reported missing on its account either —
     * the same refusal `Wards` makes, for the same reason.
     */
    if (state.inventory.listedAt === null) return;

    const sets = this.acting ? this.setsFor(state) : [];
    const fight = this.fightOn(state, opening);
    const now: GearSituation = {
      moving,
      resting: stepping ? null : this.restFor(state),
      fighting: fight !== null,
      backstab: this.opensWithBackstab(sets),
      target: fight?.target ?? null
    };
    const set = overlayFor(sets, now);
    // The default set is the character's own gear: what it wears replaces what was owed.
    const own = defaultSet(sets)?.wear ?? [];
    const lentBySets = setItems(sets).filter((item) => !own.some((each) => sameItem(each, item)));
    const layer = this.placing
      ? this.place.layer(state, now, this.config.resistMinSaved, lentBySets)
      : this.place.putBackOnly(state, now, lentBySets);
    /*
     * A missing item is said again only once the pack has held it since:
     * cleared at every change of set, Cretin's meditating set said its sold
     * sash of the learned at each meditation (OCI log of 2026-12-16 UTC, 25 times in
     * sixteen minutes). The retry floor is not cleared at a change of set
     * either; `GearAsks` forgets a swap the pack has shown.
     */
    for (const item of this.saidMissing) {
      if (state.inventory.items.some((each) => sameItem(each.name, item))) {
        this.saidMissing.delete(item);
      }
    }

    /*
     * Health filled while resting and mana is still short: the mana set goes
     * on in place of the health set, once, though the `wear` stands the
     * character up and the next `rest` pays one tick late. Only where a mana
     * set is written; with none the rest carries on as dressed.
     */
    const turned =
      holding && this.restedFor === 'hp' && now.resting === 'mana' && set?.when === 'resting-mana';
    if (!state.vitals.resting || turned) this.restedFor = now.resting;
    if (holding && !turned) return;

    const slotOf = (item: string): string | null => this.sources.slotOf(item);
    const handsOf = (item: string): 1 | 2 | null => this.sources.handsOf(item);
    const items = state.inventory.items;
    // A weapon wielded for a monster is `reachedBack`'s to return and the room's
    // armour is the place layer's, so neither is owed back as the character's own.
    const reached = this.reached?.weapon ?? null;
    const placed = this.place.lent;
    const lent = [
      ...layer.wear.values(),
      ...(layer.held?.values() ?? []),
      ...placed,
      ...(reached === null ? [] : [reached])
    ];
    const displaced = displacedBy(sets, now, items, slotOf, handsOf).filter(
      (each) => !lent.some((item) => sameItem(item, each.item))
    );
    // What a swap sent and not yet answered takes off still reads as worn: dropped
    // here, Soul's gauntlets never went back on (OCI, 2027-01-02 17:54:11 UTC).
    const leaving = comingOff(this.asks.unanswered(this.now()), items, slotOf);
    this.before = wornBefore(this.before, items, displaced, leaving);
    const kit = kitFor(
      sets,
      now,
      slotOf,
      layer,
      handsOf,
      this.before.map((each) => each.item)
    );
    // A weapon wielded for a monster outranks a set's until it goes back, and a two-hander keeps the off-hand empty.
    const lentWeapon = this.reached?.weapon ?? null;
    if (lentWeapon !== null && kit.has(WEAPON_KEY)) kit.set(WEAPON_KEY, lentWeapon);
    if (lentWeapon !== null && handsOf(lentWeapon) === 2) kit.delete(OFF_HAND_KEY);
    // Said ahead of the empty kit's return: a slot kept as it is sends nothing.
    this.sayPlace(layer, state);
    if (kit.size === 0) return this.replan([]);
    const plan = swapPlan(kit, items, tuning().spending.maxGear, handsOf, [
      ...setItems(sets),
      ...placed
    ]);
    // With no set applying, what goes on is the default set's.
    const dressed = set ?? defaultSet(sets);
    this.sayWithheld(layer, dressed, kit);
    this.replan(plan.commands);
    const band = bandFor(now, set);
    // Worn for an attack about to go, it goes when the attack would (`Intent.opensFight`).
    this.send(plan, band, dressed, this.kindOf(dressed), opening !== null, true);
  }

  /** Takes the plan of the kit now, and records each queued command it leaves out. */
  private replan(commands: readonly string[]): void {
    for (const command of this.planned.replan(commands, this.now())) {
      this.events.notice?.(t('automation.gear.swapDropped', { command }), 'gear-swap-dropped');
    }
  }

  /** Whether a queued command of the kit's still goes: planned, and not over what `StopperWear` is putting on. */
  private stillGoes(command: string): boolean {
    if (!this.planned.wants(command)) return false;
    return !wearsOver(command, this.sources.goingOn(), (item) => this.sources.slotOf(item));
  }

  /** The state with what `StopperWear` is putting on read as worn, so no set dresses its slot half way through the swap. */
  private withGoingOn(state: CharacterState): CharacterState {
    const { inventory } = state;
    const going = this.sources.goingOn();
    if (going.length === 0) {
      this.going = null;
      return state;
    }
    const names = going.join('\n');
    if (this.going?.from !== inventory.items || this.going.names !== names) {
      const items = wornOnceOn(inventory.items, going, (item) => this.sources.slotOf(item));
      this.going = { from: inventory.items, names, items };
    }
    return { ...state, inventory: { ...inventory, items: this.going.items } };
  }

  /**
   * The vital a rest now is for. Meditation is a rest for mana (the user,
   * 2026-12-15), so the mana set goes on while meditating. A `med` sent
   * ahead of a rest for health (`meditateFirst`) wears the health set where
   * one is written (Cretin, 2026-12-12: the mana set went on and came off
   * around every rest), else the mana set (Soul, 2027-01-02).
   */
  private restFor(state: CharacterState): RestFor | null {
    const wanted = this.sources.restFor(state);
    if (wanted === 'mana-first') {
      return this.config.sets.some((set) => set.when === 'resting-hp') ? 'hp' : 'mana';
    }
    return state.vitals.meditating ? (wanted ?? 'mana') : wanted;
  }

  /**
   * The fight under way and its monster, or null. A `wear` with a target
   * breaks combat (`EquipCommand.cs:120-123`), so once a fight has run, the
   * signs hold it through that `*Combat Off*`; before one has, they do not,
   * or the backstab set would come off ahead of the `bs`. An attack about to
   * open on `opening` is a fight from that line on: while its monster is
   * listed it is held for the wait auto-combat gives the attack's answer
   * (`engageCooldownMs`), signs or none. See `parts/gear.md`.
   */
  private fightOn(state: CharacterState, opening: string | null): Fight | null {
    if (opening !== null) return (this.fight = { target: opening, openedAt: this.now() });
    const last = this.fight;
    const running = fightIsRunning(state);
    // The monster fought last, while the room still lists it.
    const kept = last?.target ?? null;
    const stays = kept !== null && mobListed(state.room.occupants, kept) !== undefined;
    const openedAt = last?.openedAt ?? null;
    const owed =
      !running &&
      stays &&
      openedAt !== null &&
      this.now() - openedAt < tuning().combat.engageCooldownMs;
    const signed = (): boolean =>
      last !== null && fightSigned(state, this.sources.signs, this.now());
    if (!running && !owed && !signed()) {
      this.fight = null;
      return null;
    }
    this.fight = {
      target: state.combat.target ?? (stays ? kept : null),
      openedAt: owed ? openedAt : null
    };
    return this.fight;
  }

  /** The row behind a dressing: the place's armour, the pack's backstab weapon, or a written set, the default included. */
  private kindOf(set: GearSet | null): DecisionKind {
    if (set === null) return 'place-gear';
    const written = this.config.sets.some((each) => each.when === 'backstab');
    return set.when === 'backstab' && !written ? 'backstab-weapon' : 'gear-set-wear';
  }

  /**
   * Put a carried weapon in hand because the one there cannot hurt `target`
   * (todo 46) or the monster's row names it (`AutoCombatEvents.wield`). Not
   * gated on the gear sets: it is the attack's own precondition, sent in
   * `combat` so the queue keeps it ahead of the attack that asked for it.
   */
  wieldFor(state: CharacterState, weapon: string, target: string, why: WieldReason): void {
    if (!this.enabled || state.inventory.listedAt === null) return;
    const items = state.inventory.items;
    // Read before the swap goes: the plan takes the off-hand item off for a two-hander.
    const handsOf = (item: string): 1 | 2 | null => this.sources.handsOf(item);
    const shield = otherHandInTheWay(WEAPON_HAND, handsOf(weapon), items, handsOf);
    const { kind, says } = WIELDS[why];
    if (!this.wieldInHand(state, new Map([[WEAPON_KEY, weapon]]), 'combat', kind)) return;
    // A bless weapon's swap mid-way: the weapon it would put back is the one to come home.
    const swapped = this.sources.blessSwap().yieldHand();
    const was = this.reached?.was ?? swapped ?? heldWeapon(items)?.name ?? null;
    const offHand = this.reached?.offHand ?? shield;
    this.reached = { weapon, was, offHand, target: mobKey(target), why };
    this.events.notice?.(says(weapon, target), kind);
  }

  /**
   * The server's answer to a `wear` sent by `wieldFor`. A refusal drops the
   * weapon from the reach for the session (`refusesWield`), so the next round
   * asks the reach again and the next weapon is tried. What was in hand
   * before the first swap is still the weapon that goes back after the fight.
   */
  onBlock(block: Block, answering: string | null): void {
    for (const item of this.place.asked) {
      if (this.wearRefused.heard(block, answering, item) === null) continue;
      this.place.notWorn(item);
      this.events.notice?.(t('automation.gear.placeRefused', { item }), 'place-gear');
      return;
    }
    const reached = this.reached;
    if (reached === null || reached.weapon === null) return;
    const refused = this.wearRefused.heard(block, answering, reached.weapon);
    if (refused === null) return;
    // The refused weapon stops overriding the kit; what it replaced and the off-hand item are still owed back.
    this.reached =
      reached.was === null && reached.offHand === null ? null : { ...reached, weapon: reached.was };
    this.events.notice?.(
      t('automation.gear.reachRefused', { weapon: refused }),
      WIELDS[reached.why].kind
    );
  }

  /** Whether the server would not put `weapon` in hand this session. */
  refusesWield(weapon: string): boolean {
    return this.wearRefused.refuses(weapon);
  }

  /**
   * The weapon that was in hand before `wieldFor`, back once the monster is no
   * longer in the room and this character fights nothing (`due`).
   */
  private reachedBack(state: CharacterState): void {
    const owed = this.due(state);
    if (owed === null) return;
    this.reached = null;
    if (!this.enabled) return;
    if (this.sendBack(state, owed)) this.handsBack.start(owed);
  }

  /**
   * What `reachedBack` sends now, or null. While the room lists the monster the
   * weapon stays: a heal cast mid-fight prints `*Combat Off*` with the monster
   * still attacking (Yang's `swan` every few seconds against a spectral knight,
   * OCI, 2026-12-24 20:02 UTC), and the next attack needs it in hand. A fight
   * this character has on with another monster holds it too. Another monster
   * swinging at the character does not: no fight opens or is hit back while
   * it is owed (`owedBack`).
   */
  private due(state: CharacterState): OwedBack | null {
    const reached = this.reached;
    if (reached === null || state.inCombat || state.combat.target !== null) return null;
    if (mobListed(state.room.occupants, reached.target) !== undefined) return null;
    return { weapon: reached.was, item: reached.offHand, why: reached.why };
  }

  /**
   * What goes back on before any fight opens or is hit back, or null: what
   * `reachedBack` would send now, or what it sent that the pack does not show
   * on yet. Nothing while the gear is switched off, since nothing is sent.
   */
  owedBack(state: CharacterState): string | null {
    if (!this.enabled) return null;
    const owed = this.handsBack.owed ?? this.due(state);
    return owed === null ? null : owedNames(owed).join(', ');
  }

  /**
   * The weapon wielded for an earlier monster still in hand is `target`'s now:
   * tied to the monster it was put on for, dead already, it would come off at
   * the next heal's `*Combat Off*`.
   */
  keepFor(state: CharacterState, target: string): void {
    const lent = this.reached?.weapon ?? null;
    const held = heldWeapon(state.inventory.items);
    if (this.reached === null || lent === null || held === undefined) return;
    if (sameItem(held.name, lent)) this.reached = { ...this.reached, target: mobKey(target) };
  }

  /**
   * The weapon first, then the off-hand item: a one-hander frees the hand a
   * two-hander held (`swapPlan`). A character that was bare-handed gives up the
   * two-hander for the off-hand item. With a monster here the next attack waits
   * on it, so it goes ahead of the rest of the queue. Whether anything went.
   */
  private sendBack(state: CharacterState, owed: OwedBack): boolean {
    const back = new Map<string, string>();
    if (owed.weapon !== null) back.set(WEAPON_KEY, owed.weapon);
    if (owed.item !== null) back.set(OFF_HAND_KEY, owed.item);
    const band: Priority = monstersListed(state.room) ? 'combat' : 'probe';
    const gives = owed.weapon === null ? 'either' : 'off-hand';
    return this.wieldInHand(state, back, band, WIELDS[owed.why].kind, gives);
  }

  /**
   * The put-back on its way, read off the pack: said done once the server has
   * put everything on, sent again past `putBackRetryMs` with no answer (not
   * while resting, `holding`, or with the gear switched off), and said to have
   * failed after `putBackTries` sends.
   */
  private checkBack(state: CharacterState, holding: boolean): void {
    const step: BackStep | null = this.handsBack.check(state.inventory.items);
    if (step === null) return;
    const { kind } = WIELDS[step.owed.why];
    switch (step.kind) {
      case 'landed': {
        const said = backWords(step.owed.weapon, step.owed.item);
        if (said !== null) this.events.notice?.(said, kind);
        return;
      }
      case 'again': {
        if (!this.enabled || holding) return;
        // The retry floor would hold the same `wear` back for a bless item's while.
        const held = heldWeapon(state.inventory.items);
        this.asks.forget([
          ...step.off.map(equip),
          ...(held === undefined ? [] : [unequip(held.name)])
        ]);
        if (!this.sendBack(state, step.owed)) {
          // Nothing to send (gone from the pack, the gear cap): waited on, it would hold every fight.
          this.handsBack.reset();
          this.events.notice?.(
            t('automation.gear.reachBackNone', { items: step.off.join(', ') }),
            kind
          );
          return;
        }
        this.handsBack.resent();
        this.events.notice?.(
          t('automation.gear.reachBackAgain', { items: step.off.join(', ') }),
          kind
        );
        return;
      }
      case 'failed':
        this.events.notice?.(
          t('automation.gear.reachBackFailed', { items: step.off.join(', '), tries: step.tries }),
          kind
        );
        return;
      default: {
        const unhandled: never = step;
        return unhandled;
      }
    }
  }

  /** `swapPlan` for the hands alone; whether anything was sent. */
  private wieldInHand(
    state: CharacterState,
    hands: ReadonlyMap<string, string>,
    band: Priority,
    decision?: DecisionKind,
    gives: HandsGive = 'off-hand'
  ): boolean {
    const { items } = state.inventory;
    const handsOf = (item: string): 1 | 2 | null => this.sources.handsOf(item);
    const plan = swapPlan(hands, items, tuning().spending.maxGear, handsOf, [], gives);
    if (plan.commands.length === 0) {
      this.sayClashes(plan.clashes, decision);
      return false;
    }
    this.send(plan, band, null, decision);
    return true;
  }

  /** What a plan left off for the other hand's item, said once each. */
  private sayClashes(clashes: readonly HandsClash[], decision?: DecisionKind): void {
    const fresh = clashes.filter(({ item, holds }) => !this.saidClash.has(`${item}|${holds}`));
    for (const { item, holds } of fresh) this.saidClash.add(`${item}|${holds}`);
    for (const said of clashNotices(fresh)) this.events.notice?.(said, decision);
  }

  /** Said once each time the place layer changes what it wants on, and only for what is not on yet. */
  private sayPlace(layer: PlaceLayer, state: CharacterState): void {
    const key = placeKey(layer);
    if (key === this.placeSaid) return;
    this.placeSaid = key;
    const off = (names: Iterable<string>): string[] =>
      [...names].filter(
        (name) => !state.inventory.items.some((item) => item.equipped && sameItem(item.name, name))
      );
    const wear = off(layer.wear.values());
    const back = off(layer.putBack.values());
    if (wear.length > 0) {
      const against = placeSourcesWords(layer.against);
      this.events.notice?.(
        t('automation.gear.forPlace', { items: wear.join(', '), against }),
        'place-gear'
      );
    }
    if (back.length > 0) {
      this.events.notice?.(
        t('automation.gear.placeBack', { items: back.join(', ') }),
        'place-gear'
      );
    }
    for (const kept of layer.kept) this.events.notice?.(placeKeptWords(kept), 'place-gear');
  }

  /** Each item of the set the place keeps off, said once until nothing is held. */
  private sayWithheld(
    layer: PlaceLayer,
    set: GearSet | null,
    kit: ReadonlyMap<string, string>
  ): void {
    if ((layer.held?.size ?? 0) === 0) this.saidWithheld.clear();
    if (set === null) return;
    const slotOf = (item: string): string | null => this.sources.slotOf(item);
    for (const each of withheldBy(layer, set.wear, kit, slotOf)) {
      if (this.saidWithheld.has(each.item)) continue;
      this.saidWithheld.add(each.item);
      const words = placeWithheldWords(each, set.name, layer.heldAgainst ?? null);
      this.events.notice?.(words, 'place-gear');
    }
  }

  /** Whether a backstab set is written or derived and the next fight opens with its weapon. */
  private opensWithBackstab(sets: readonly GearSet[]): boolean {
    const set = sets.find((each) => each.when === 'backstab');
    return set !== undefined && this.sources.opensWithBackstab(set.wear);
  }

  /**
   * The written sets, with the pack's best backstab weapon laid in where the
   * player wrote no backstab set (todo 76). A weapon the next fight would not
   * open with (refused this session, or no backstab opener at all) is never
   * chosen, so nothing changes for a character that does not backstab.
   */
  private setsFor(state: CharacterState): readonly GearSet[] {
    const written = this.config.sets;
    const derived = this.derive(state);
    // Chosen only for a fight that opens with it, so a weapon wielded by hand otherwise is the player's own.
    const weapon =
      derived !== null && this.sources.opensWithBackstab([derived.name]) ? derived : null;
    const chosen =
      weapon === null
        ? null
        : { set: t('automation.gear.backstabWeapon', { item: weapon.name }), item: weapon.name };
    return withBackstabWeapon(written, chosen);
  }

  /**
   * The carried weapon the sets wear for a backstab, or null: none with the
   * sets off, a backstab set written, or the pack unlisted. The one answer
   * the survey's backstab credit reads too (`Errands`).
   */
  backstabWeapon(state: CharacterState): CarriedItem | null {
    return this.acting ? this.derive(state) : null;
  }

  /** `derivedBackstabWeapon` over the pack, a weapon the server refused this session left out. */
  private derive(state: CharacterState): CarriedItem | null {
    if (state.inventory.listedAt === null) return null;
    return derivedBackstabWeapon(
      this.config.sets,
      state.inventory.items,
      this.sources.wearer(),
      (name) => this.sources.refusesBackstabWith(name)
    );
  }

  /**
   * With the sets off, a carried weapon that would backstab harder than the
   * one in hand is said once (todo 76): wearing it unasked would break stealth
   * on a character the player has not given the hand to.
   */
  private sayBackstabWeapon(state: CharacterState): void {
    if (!this.enabled || state.inventory.listedAt === null) return;
    const items = state.inventory.items;
    const hand = heldWeapon(items);
    if (hand === undefined || !this.sources.opensWithBackstab([hand.name])) return;
    const better = this.derive(state);
    if (better === null || this.saidBackstab.has(better.name)) return;
    if ((backstabWorth(better) ?? 0) <= (backstabWorth(hand) ?? 0)) return;
    this.saidBackstab.add(better.name);
    this.events.notice?.(
      t('automation.gear.betterBackstabWeapon', { item: better.name, hand: hand.name }),
      'backstab-weapon'
    );
  }

  /**
   * The walker's next step is about to go. Dressed again here because a
   * `wear` breaks stealth (`EquipCommand.cs:138,165`): the backstab set has
   * to reach the wire before the `sn` that `Walker.sneakFirst` sends next,
   * in the same band, and the queue keeps a band's order.
   */
  beforeStep(state: CharacterState): void {
    if (state.vitals.resting || state.vitals.meditating) this.leftRestAt = this.now();
    this.dress(state, true, true);
  }

  /**
   * The off-round invocation, on `AutoCombat`'s own round beat.
   *
   * Its own entry point rather than a branch of `onCharacter`, because a round
   * is a clock and a status line is not: two status lines inside one round
   * would otherwise buy two invocations, and the item has a use count.
   */
  round(state: CharacterState): void {
    if (!this.acting || state.phase !== 'in-game') return;
    const { item, everyRounds } = this.config.offRound;
    if (item.length === 0 || everyRounds <= 0) return;
    if (state.inventory.listedAt === null) return;
    const target = state.combat.target;
    if (target === null) return;

    this.roundsSince += 1;
    if (this.roundsSince < everyRounds) return;
    /*
     * And a floor in wall-clock too, because a round is counted from a tick
     * this module does not own: a fight whose rounds arrive faster than the
     * dance can be sent would queue a second one behind the first.
     */
    const at = this.now();
    if (at - this.invokedAt < tuning().spells.blessRetryMs) return;

    const commands = offRoundPlan(item, target, state.inventory.items, (name) =>
      this.sources.handsOf(name)
    );
    if (commands.length === 0) {
      // Said once per stretch: the pack does not hold it, and every round
      // saying so would be the console talking over the fight.
      if (this.saidMissing.has(item)) return;
      this.saidMissing.add(item);
      this.events.notice?.(t('automation.gear.offRoundMissing', { item }), OFF_ROUND);
      return;
    }

    this.roundsSince = 0;
    this.invokedAt = at;
    for (const [index, command] of commands.entries()) {
      this.queue.enqueue({
        command,
        priority: 'combat',
        // Per step, so the five of a two-handed dance are five intents and
        // not one coalesced into nothing.
        coalesceKey: `offround:${index}:${command}`,
        expiresAt: at + tuning().spells.buffExpiresMs,
        decision: OFF_ROUND
      });
    }
    this.events.notice?.(t('automation.gear.offRound', { item, target }), OFF_ROUND);
  }

  /** One plan, enqueued, with what it could not do said out loud. `ofKit` is the kit's own, asked again at the send. */
  private send(
    plan: GearPlan,
    priority: Priority,
    set: { name: string } | null,
    decision?: DecisionKind,
    opensFight = false,
    ofKit = false
  ): void {
    const at = this.now();
    const expiresAt = at + tuning().spells.buffExpiresMs;
    let asked = 0;
    for (const command of plan.commands) {
      if (this.asks.waiting(command, at)) continue;
      let sent = false;
      // Counted at the send: one that expired in the queue holds nothing back.
      const queued = this.queue.enqueue({
        command,
        priority,
        coalesceKey: `gear:${command}`,
        ...(opensFight ? { opensFight } : {}),
        expiresAt,
        decision,
        ...(ofKit ? { stillWanted: () => this.stillGoes(command) } : {}),
        onSent: () => {
          sent = true;
          this.planned.sent(command);
          this.asks.sent(command, this.now());
        }
      });
      if (!queued) {
        if (ofKit) this.planned.extended(command, expiresAt);
        continue;
      }
      asked += 1;
      // The queue sends inside `enqueue` where it may, so one gone already waits on nothing.
      if (ofKit && !sent) this.planned.queued(command, expiresAt);
    }
    // Said when something went, so the walker asking before each step does not repeat it.
    if (asked > 0 && set !== null) {
      this.events.notice?.(t('automation.gear.wearing', { set: set.name }), 'gear-set-overlay', {
        topic: 'gear',
        look: 'gear',
        text: t('pills.gearSet', { set: set.name }),
        end: () => 'up',
        lastsMs: tuning().view.pillOpenMs
      });
    }
    for (const item of plan.missing) {
      if (this.saidMissing.has(item)) continue;
      this.saidMissing.add(item);
      this.events.notice?.(t('automation.gear.missingFromSet', { item }), decision);
    }
    // A kit planned while the hands are on their way back reads the lent weapon as staying.
    if (!ofKit || this.handsBack.owed === null) this.sayClashes(plan.clashes, decision);
    if (plan.overflow > 0) {
      this.events.notice?.(
        t('automation.gear.capped', { max: tuning().spending.maxGear, more: plan.overflow }),
        decision
      );
    }
  }
}

/**
 * The band a swap goes out in. A fight's in `combat`; the backstab set's in
 * `movement`, the walker's own, so it is ahead of the next `sn` rather than
 * behind the step; anything else waits in `probe`.
 */
function bandFor(now: GearSituation, set: GearSet | null): Priority {
  if (now.fighting) return 'combat';
  return set?.when === 'backstab' ? 'movement' : 'probe';
}

/** What a weapon going back after the fight says: the weapon, the off-hand item, or both; null for nothing owed. */
function backWords(weapon: string | null, item: string | null): string | null {
  if (weapon === null)
    return item === null ? null : t('automation.gear.reachBackOffHand', { item });
  return item === null
    ? t('automation.gear.reachBack', { weapon })
    : t('automation.gear.reachBackWith', { weapon, item });
}
