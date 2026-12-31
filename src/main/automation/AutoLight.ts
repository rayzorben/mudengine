/**
 * Readying a light before the dark, unasked — MegaMUD's AutoLight.
 *
 * `Walker` has always known, a step ahead, that the next room is dark, and
 * until 2026-09-03 it warned and deliberately did not act, pointing at
 * `automation.rules`. A rule cannot see the step about to be taken, which is
 * the only moment lighting a torch is worth anything: a character that arrives
 * in `pitch black` gets no room block at all — no exits, no occupants — and a
 * light readied *after* that costs a second command to read the room. So this
 * is asked twice, and the first time is the one that matters:
 *
 * - **Before a step** (`beforeStep`, from the walker, with the destination's
 *   recorded level): the light goes out ahead of the direction in the same
 *   band, so the server lights the torch and then moves the character.
 * - **On arrival** (`onCharacter`): a room the server printed a dark phrase
 *   for — a typed direction, a follow, a dark room the realm had no level for
 *   — and, when the arrival was blinding, one `look` behind the light so the
 *   room the character is now standing in gets read.
 *
 * ## The arithmetic is the server's
 *
 * `src/shared/light.ts`: the room's level, plus the race's night vision, plus
 * what every equipped item grants, plus the readied light's reach. Readable at
 * −150 and above. A Gaunt One in a −175 sewer needs nothing; a Kang with a
 * torch reads it at −75. The tracker keeps that sum as `CharacterState.sight`
 * and this reads it; the lights themselves come off the pack with the realm's
 * reach beside each.
 *
 * ## What it will not do
 *
 * - **Light something that would not help.** A pearl lifting `pitch black` to
 *   `very dark` burns for nothing. `chooseLight` refuses, and the refusal is
 *   recorded (`SafetyDecision`) so somebody who packed a torch and stood in the
 *   dark can read why it was not lit.
 * - **Light over a readied light.** The server answers `You already have
 *   something lit!` while anything sits in the readied slot, so a light that
 *   is spent, or lit and not reaching the room, is removed first, two commands
 *   in order. A light that burns out is destroyed by the server and leaves the
 *   slot empty (`withoutReadied`), so the usual case is the one `light`. The
 *   brighter light then stays lit while it reaches, so a pack with a torch
 *   and a lamp swaps once and keeps the lamp lit.
 * - **Ask again after the server refused.** `light-refused` means the pack is
 *   wrong about the slot; nothing is lit until a listing reads it again.
 * - **Say the same thing twice.** One decision per room per answer; a
 *   corridor of six dark rooms with nothing to light is one line, not six.
 * - **Put a light out mid-route.** `extinguishInLight` fires only while nothing
 *   is walking the character: a route's next step may be dark again, and a
 *   torch put out and relit at every doorway is two commands per doorway.
 *
 * ## A light a spell makes
 *
 * With nothing carried that would do, a spell the character knows that hands
 * over a light is cast (illuminate's light ball; `src/shared/castLight.ts`),
 * and `light <item>` goes out behind it, since the server says nothing when
 * the item lands. A cast that fails or is refused is asked again once the
 * first ask has expired. Starlight is the cast alone (`castSelf`).
 *
 * Proposes to `CommandQueue`; nothing here touches a socket. `movement` band
 * for the two that must precede a step, `probe` for the look and the
 * extinguish, which can wait a turn.
 */
import type { CommandQueue } from './CommandQueue';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import type { SafetyDecision } from '../../shared/automation';
import {
  castable,
  chooseCast,
  handsOver,
  hasManaFor,
  knownCastLights,
  spellVision,
  type CastLight,
  type SpellLight
} from '../../shared/castLight';
import { isBlinding, type CharacterState } from '../../shared/character';
import type { MovementConfig } from '../../shared/config';
import {
  carriedLights,
  lightChoiceAt,
  lightIsUsable,
  needsLightAt,
  pastLighting,
  type CarriedLight
} from '../../shared/light';
import { castWord } from '../../shared/spellcraft';
import { roundMsAt } from './RoundBeat';
import type { SessionModule } from './Module';

export interface LightEvents {
  notice?(message: string): void;
  /** The trace: what was lit, what was put out, and what was refused and why. */
  decided?(decision: SafetyDecision): void;
  /** Whether an escape is in flight; nothing is lit while one is. See `on`. */
  escaping?(): boolean;
  /** Whether a move is outstanding; see `SearchEvents.moveInFlight`. */
  moveInFlight?(): boolean;
  /** The realm's spells that hand over a light or are one (`world/castLights.ts`). */
  castLights?(): readonly CastLight[];
  /** The session's figure for the realm's speed (`RealmSpeed`); the server's own where omitted. */
  speed?(): number;
}

/** What `beforeStep` is told about the room being stepped into. */
export interface StepAhead {
  /** The destination's name, for the trace. */
  name: string;
  /** The realm's recorded level, or undefined for a room it records none for. */
  light: number | undefined;
}

export class AutoLight implements SessionModule {
  /** The last decision's key, so an unchanged answer is not recorded again. */
  private lastKey: string | null = null;
  /** The room an extinguish was last proposed in, so a listing repeat does not re-propose. */
  private extinguishedIn: string | null = null;
  /** Where the last decision was taken, so leaving a room re-arms both memories. */
  private decidedIn: string | null = null;
  /** When a light was last asked for, so an extinguish cannot race it. */
  private litAt = 0;
  /**
   * The room an arrival light was decided in, **and the lights it was decided
   * over** (`arrivalKey`). Keyed on the room alone, the decision was taken
   * once per room and never again — so a light that reached the pack *after*
   * the arrival (bought, picked up, or, as on 2026-09-04, sysop-created in a
   * very dark room) was never considered: the refusal said *no light source in
   * the pack* and stood for the rest of the stay, with a glowing pearl on the
   * `i` listing. The pack changing is a new question about the same room.
   */
  private arrivalLitIn: string | null = null;
  /** The lights (`packKey`) a `light` was refused over; nothing is lit until a listing or the pack moves. */
  private refusedOver: string | null = null;
  /** The light last asked for, so the refusal can name it. */
  private asked: string | null = null;
  /** The light spell last cast, so its failure can be told from another spell's. */
  private castSpell: string | null = null;
  /** When a cast that failed or was refused may be asked again in the same room. */
  private castAgainAt = 0;
  /** A spell cast to light a room the server would not describe, owed one `l` once it is up. */
  private lookOwed: SpellLight | null = null;
  /** Whether the blind refusal was said for the blindness the character is under. */
  private saidBlind = false;

  constructor(
    private config: MovementConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly events: LightEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  configure(config: MovementConfig, enabled: boolean): void {
    this.config = config;
    this.enabled = enabled;
  }

  reset(): void {
    this.lastKey = null;
    this.extinguishedIn = null;
    this.arrivalLitIn = null;
    this.decidedIn = null;
    this.litAt = 0;
    this.refusedOver = null;
    this.asked = null;
    this.castSpell = null;
    this.castAgainAt = 0;
    this.lookOwed = null;
    this.saidBlind = false;
  }

  /**
   * The walker is about to send a step into `ahead`.
   *
   * Decided from the realm's level, not from a phrase: the phrase is what the
   * server will print *after* the step, which is too late. A room the realm
   * records no level for is an ordinarily lit one, and nothing is done.
   */
  beforeStep(ahead: StepAhead, state: CharacterState): void {
    if (!this.on(state) || ahead.light === undefined) return;
    this.provide(ahead.light, ahead.name, state, 'movement');
  }

  /**
   * Every state change: an arrival the server described as dark, and a lit
   * room the light can be put out in.
   */
  onCharacter(state: CharacterState, walking: boolean): void {
    if (!this.on(state)) return;
    if (state.afflictions.blind !== 'yes') this.saidBlind = false;
    const here = roomKey(state);
    /*
     * A room the character has left takes its memories with it. `arrivalLitIn`
     * was a single slot cleared only by a new connection, so walking out of a
     * dark room and back in — by a typed direction or a party follow, the two
     * paths `beforeStep` does not cover — found it still set and did nothing
     * at all, leaving the character in the dark with a torch in the pack and
     * nothing in the trace to say why.
     */
    if (here !== this.decidedIn) {
      this.decidedIn = here;
      this.arrivalLitIn = null;
      this.extinguishedIn = null;
      this.lastKey = null;
    }
    this.lookBy(state);
    const phrase = state.room.light;

    if (phrase !== null) {
      /*
       * The server said the room is dark, whatever the realm recorded. Once
       * per room: the phrase is restated on every look and every repaint.
       */
      const decision =
        here === null ? null : arrivalKey(here, carriedLights(state.inventory.items));
      if (decision !== null && this.arrivalLitIn === decision) return;
      const dark = isBlinding(phrase) || this.config.lightDimRooms;
      if (!dark) return;
      this.arrivalLitIn = decision;
      /*
       * The realm's level where it records one — and `undefined`, not zero,
       * where it does not. The server has just said this room is dark; pricing
       * an absent column as *lit* would let missing data outrank the wire,
       * which is the one direction this client never reads it. Undefined takes
       * the guess branch, which is what a dark room nothing can measure wants.
       */
      this.provide(state.room.lightLevel, state.room.name ?? phrase, state, 'movement');
      return;
    }

    this.extinguish(state, walking, here);
  }

  /**
   * `You lit the torch.` in a room the server would not describe: the room has
   * to be asked for again, because nothing reprints it on its own.
   */
  onBlock(block: Block, state: CharacterState): void {
    if (!this.on(state)) return;
    if (block.type === 'light-refused') {
      this.refused(state);
      return;
    }
    if (block.type === 'light-out') {
      this.burntOut(state);
      return;
    }
    if (block.type === 'spell-failed' || block.type === 'spell-refused') {
      this.castMissed(block.groups['spell'], state);
      return;
    }
    if (block.type !== 'user-equipped') return;
    if (!isBlinding(state.room.light)) return;
    const item = block.groups['item'];
    if (item === undefined) return;
    if (!carriedLights(state.inventory.items).some((light) => light.name === item)) return;
    this.look(item);
  }

  /**
   * `Your light ball disappears out of existance.`: the readied light is gone
   * from the pack, and the next one carried is lit now where the realm
   * records this room too dark without it. The room's phrase was printed by
   * the light that burnt out and the server prints no new one until the room
   * is shown again, so the level decides. A room with no recorded level waits
   * for the phrase (`onCharacter`).
   */
  private burntOut(state: CharacterState): void {
    const level = state.room.lightLevel;
    if (level === undefined) return;
    this.provide(level, state.room.name ?? '?', state, 'movement');
  }

  /** One `l` by a light just lit in a room the server would not describe. */
  private look(item: string): void {
    this.queue.enqueue({
      command: 'l',
      priority: 'probe',
      coalesceKey: 'light:look',
      expiresAt: this.now() + tuning().light.expiresMs,
      reason: t('automation.light.reasonLook', { item }),
      decision: 'light-lit'
    });
  }

  /**
   * The same `l` for a spell that lights its caster, once it is up: the
   * tracker reads `You are surrounded by a shimmering light!` as the spell,
   * and nothing reprints the room.
   */
  private lookBy(state: CharacterState): void {
    const cast = this.lookOwed;
    if (cast === null || spellVision([cast], state.buffs) === 0) return;
    this.lookOwed = null;
    if (isBlinding(state.room.light)) this.look(cast.spell);
  }

  /**
   * Whether a light would be readied for the room the character is standing in
   * — the walker's question, asked before it gives up on a room it cannot
   * read (`Holds.holdForLight`).
   *
   * **The pack, not what has been proposed.** `SessionManager.onCharacter`
   * runs the walker before this module, so on the status line that carries the
   * dark room nothing has been enqueued yet and a reading of the queue would
   * answer *no* every time. What is being asked is whether `provide` would
   * find something — which for a room the realm records no level for is the
   * strongest usable unlit light in the pack, exactly as the arrival branch
   * chooses one.
   *
   * A light already lit answers **no**: the room is dark *with* it, so another
   * command changes nothing and the walk should stop and say so. The walker
   * arms its window on the first yes and keeps it for the window's length, so
   * this turning false as the torch lights does not let the hold go.
   */
  couldReady(state: CharacterState): boolean {
    if (!this.on(state) || state.afflictions.blind === 'yes') return false;
    const lights = carriedLights(state.inventory.items);
    // After a refusal `provide` lights nothing until the pack is read again.
    if (this.refusedOver === packKey(lights)) return false;
    // Nor in a room past lighting (`provide`).
    const level = state.room.lightLevel;
    if (level !== undefined && pastLighting(level, tuning().light.ignoreDarkerThan)) return false;
    if (lights.some((light) => !light.lit && lightIsUsable(light))) return true;
    // A light already lit and still dark is the walk's to report; a cast adds nothing to it.
    if (lights.some((light) => light.lit && lightIsUsable(light))) return false;
    const cast = this.castFor(level, state);
    return cast !== null && hasManaFor(cast, state);
  }

  /**
   * The light spell this character knows that would do for a room at `level`,
   * or null. Never one already up: its light is in `sight.vision`.
   */
  private castFor(level: number | undefined, state: CharacterState): CastLight | null {
    const known = knownCastLights(state.spellbook, this.events.castLights?.() ?? []);
    const casts = castable(known, state.buffs);
    return chooseCast(level, state.sight?.vision ?? 0, casts, this.config.lightDimRooms);
  }

  /**
   * `You attempt to cast illuminate, but fail.` or `You have already cast a
   * spell this round!` inside the cast's own window: no light came, and the
   * round's one cast is spent. The decision is open again a round and
   * `castSlackMs` on, as `CastRound` counts a round with no blows. At the
   * ask's own expiry, 4 s, Yin's `star` was refused as a second cast in the
   * round 341 times in two days (Paradigm, 2026-12-29 and -30).
   */
  private castMissed(spell: string | undefined, state: CharacterState): void {
    const expires = this.litAt + tuning().light.expiresMs;
    if (this.castSpell === null || this.now() >= expires) return;
    if (spell !== undefined && spell.toLowerCase() !== this.castSpell.toLowerCase()) return;
    this.arrivalLitIn = null;
    const round = roundMsAt(this.events.speed?.() ?? 1) + tuning().spells.castSlackMs;
    this.castAgainAt = this.now() + round;
    this.events.decided?.({
      at: this.now(),
      action: 'light',
      because: t('automation.light.becauseDark', { room: state.room.name ?? '?' }),
      acted: false,
      refused: t('automation.light.castMissed', { spell: this.castSpell })
    });
  }

  /**
   * `You already have something lit!`: the slot holds a light the pack does
   * not show there. Never read as the asked light being lit; `Routines` owes
   * the `i` (`STALE_AFTER`) and this waits for it.
   */
  private refused(state: CharacterState): void {
    this.refusedOver = packKey(carriedLights(state.inventory.items));
    this.events.decided?.({
      at: this.now(),
      action: 'light',
      because: t('automation.light.becauseDark', { room: state.room.name ?? '?' }),
      acted: false,
      // The light named only while this client's own `light` can be what was answered.
      refused:
        this.asked !== null && this.now() - this.litAt < tuning().light.expiresMs
          ? t('automation.light.refusedAlreadyLit', { item: this.asked })
          : t('automation.light.refusedSomethingLit')
    });
  }

  /** An `i` listing read the slot again, so a refused `light` may be asked anew. */
  onListing(): void {
    this.refusedOver = null;
  }

  private on(state: CharacterState): boolean {
    if (!this.enabled || !this.config.provideLight || state.phase !== 'in-game') return false;
    /*
     * Not while the character is running away. Every module that spends a
     * command in a crisis stands down for the escape — the heal, the potion,
     * the cures, the blessings and `mayRest` all do — and a torch is the least
     * urgent of them: the escape is a move in the `emergency` band and this
     * proposes in `movement`, so a light queued now is a command in front of
     * the one that gets the character out. Lighting it on the way out of a
     * lair is defensible, which is why this is a decision rather than an
     * omission.
     */
    return !(this.events.escaping?.() ?? false);
  }

  /**
   * The decision, for a room at `level`.
   *
   * `level` undefined is the arrival case in a room the realm cannot place:
   * the phrase said it is dark and nothing says how dark, so the strongest
   * usable light is tried and the trace says it was a guess.
   */
  private provide(
    level: number | undefined,
    where: string,
    state: CharacterState,
    priority: 'movement' | 'probe'
  ): void {
    const sight = state.sight;
    const vision = sight?.vision ?? 0;
    const dim = this.config.lightDimRooms;
    const lights = carriedLights(state.inventory.items);
    if (this.refusedOver === packKey(lights)) return;
    // Every room prints dark to a blind character, lit or not (globe of darkness, #16).
    if (state.afflictions.blind === 'yes') {
      // Once a blindness, not once a step of a walk that goes on blind.
      if (!this.saidBlind) this.decline('blind', where, t('automation.light.refusalBlind'));
      this.saidBlind = true;
      return;
    }
    if (level !== undefined) {
      if (!needsLightAt(level, vision, dim)) return;
      if (pastLighting(level, tuning().light.ignoreDarkerThan)) {
        this.decline(`${where}|${level}|past`, where, t('automation.light.refusalPast', { level }));
        return;
      }
    }
    const choice = lightChoiceAt(level, vision, lights, dim);

    if (choice.kind === 'lit' || choice.kind === 'unneeded') return;
    const key = `${where}|${level ?? '?'}|${choice.kind}|${
      choice.kind === 'ready' ? choice.light.name : choice.reason
    }`;
    if (choice.kind === 'none') {
      const cast = this.castFor(level, state);
      if (cast === null) this.decline(key, where, refusalFor(choice.reason, lights));
      else this.cast(cast, `${where}|${level ?? '?'}`, where, state, priority, lights);
      return;
    }

    /*
     * The same answer, again, inside the window the proposal is good for.
     *
     * Only the refusal branch above deduplicated, so a dark room the client
     * could not *place* — where `arrivalLitIn` has no key to compare — asked
     * for the same torch on every status line, in the `movement` band, for as
     * long as the character stood there. That is `restUntil`'s 431 looks in
     * fourteen seconds in a feature that is on by default. Bounded by the
     * proposal's own life rather than by a room, so a light the server never
     * answered is still asked for again once the first ask has expired.
     */
    if (this.lastKey === key && this.now() - this.litAt < tuning().light.expiresMs) return;
    this.lastKey = key;
    this.light(choice.light.name, where, priority, lights);
    this.events.decided?.({
      at: this.now(),
      action: 'light',
      because: t('automation.light.becauseDark', { room: where }),
      acted: true,
      ...(choice.guess
        ? { refused: t('automation.light.guessedReach', { item: choice.light.name }) }
        : {})
    });
  }

  /**
   * `light <item>`, behind a `remove` of whatever sits in the readied slot:
   * a light is readied over another only where that one is spent or does not
   * reach (`chooseLight`), and `light` over an occupied slot is refused.
   */
  private light(
    item: string,
    where: string,
    priority: 'movement' | 'probe',
    lights: readonly CarriedLight[],
    cast?: { command: string; spell: string }
  ): void {
    const readied = lights.find((light) => light.lit);
    const expiresAt = this.now() + tuning().light.expiresMs;
    if (readied !== undefined) {
      this.queue.enqueue({
        command: `remove ${readied.name}`,
        priority,
        coalesceKey: 'light:remove',
        expiresAt,
        reason: lightIsUsable(readied)
          ? t('automation.light.reasonRemoveDim', { item: readied.name })
          : t('automation.light.reasonRemoveSpent', { item: readied.name }),
        decision: 'light-lit'
      });
    }
    if (cast !== undefined) {
      this.queue.enqueue({
        command: cast.command,
        priority,
        coalesceKey: 'light:cast',
        expiresAt,
        reason: t('automation.light.reasonCast', { spell: cast.spell, item, room: where }),
        decision: 'light-lit'
      });
    }
    this.queue.enqueue({
      command: `light ${item}`,
      priority,
      coalesceKey: 'light',
      expiresAt,
      reason: t('automation.light.reasonLight', { item, room: where }),
      decision: 'light-lit'
    });
    this.litAt = this.now();
    this.asked = item;
    this.castSpell = cast?.spell ?? null;
  }

  /**
   * Nothing carried would do and a known spell makes a light: the spell, then
   * `light` for what it hands over, which the pack does not show yet. Not
   * cast on mana the statline says is short.
   */
  private cast(
    cast: CastLight,
    room: string,
    where: string,
    state: CharacterState,
    priority: 'movement' | 'probe',
    lights: readonly CarriedLight[]
  ): void {
    const key = `${room}|cast|${cast.spell}`;
    /*
     * A cast that missed spent the round, whichever room asks next: the
     * walk's step ahead sent `star` 1 ms behind `You attempt to cast
     * starlight, but fail.` (Yin, 2026-12-30 05:13:11). The arrival decision
     * stays open, so the room is asked about again once the round is over.
     */
    if (this.now() < this.castAgainAt) {
      this.arrivalLitIn = null;
      return;
    }
    if (!hasManaFor(cast, state)) {
      const short = { spell: cast.spell, mana: cast.mana ?? 0 };
      const refusal = handsOver(cast)
        ? t('automation.light.refusalCastMana', { ...short, item: cast.item })
        : t('automation.light.refusalCastManaSelf', short);
      this.decline(`${key}|mana`, where, refusal);
      return;
    }
    if (this.lastKey === key && this.now() - this.litAt < tuning().light.expiresMs) return;
    this.lastKey = key;
    const command = castWord(cast.spell, state.spellbook, () => cast.short);
    if (handsOver(cast)) {
      this.light(cast.item, where, priority, lights, { command, spell: cast.spell });
    } else {
      this.castSelf(cast, command, where, priority, isBlinding(state.room.light));
    }
    this.events.decided?.({
      at: this.now(),
      action: 'light',
      because: t('automation.light.becauseDark', { room: where }),
      acted: true
    });
  }

  /**
   * A spell that lights its caster: the cast alone. A light still readied
   * stays, since the server adds both to the room's level. `unread` owes the
   * `l` for a room standing undescribed.
   */
  private castSelf(
    cast: SpellLight,
    command: string,
    where: string,
    priority: 'movement' | 'probe',
    unread: boolean
  ): void {
    this.queue.enqueue({
      command,
      priority,
      coalesceKey: 'light:cast',
      expiresAt: this.now() + tuning().light.expiresMs,
      reason: t('automation.light.reasonCastSelf', { spell: cast.spell, room: where }),
      decision: 'light-lit'
    });
    this.litAt = this.now();
    this.asked = null;
    this.castSpell = cast.spell;
    this.lookOwed = unread ? cast : null;
  }

  /** Nothing lit for `where`, recorded once per `key`. */
  private decline(key: string, where: string, refused: string): void {
    if (this.lastKey === key) return;
    this.lastKey = key;
    this.events.decided?.({
      at: this.now(),
      action: 'light',
      because: t('automation.light.becauseDark', { room: where }),
      acted: false,
      refused
    });
  }

  /**
   * A lit light in a room that does not need it, while nothing is walking.
   *
   * Only where the room is placed — a room the realm cannot place is one the
   * client cannot promise is lit — and never inside a beat of lighting one,
   * so the phrase has time to arrive before it is judged absent.
   */
  private extinguish(state: CharacterState, walking: boolean, here: string | null): void {
    if (!this.config.extinguishInLight || walking || here === null) return;
    if (this.events.moveInFlight?.() === true) return;
    if (this.extinguishedIn === here) return;
    if (this.now() - this.litAt < tuning().light.expiresMs) return;
    const sight = state.sight;
    if (sight === null || sight.lit === null) return;
    const level = state.room.lightLevel ?? 0;
    if (needsLightAt(level, sight.vision, this.config.lightDimRooms)) return;
    this.extinguishedIn = here;
    this.queue.enqueue({
      command: `remove ${sight.lit}`,
      priority: 'probe',
      coalesceKey: 'light:out',
      expiresAt: this.now() + tuning().light.expiresMs,
      // A move typed after the proposal would take the light off in the next room, which may be dark.
      stillWanted: () => this.events.moveInFlight?.() !== true && this.decidedIn === here,
      reason: t('automation.light.reasonExtinguish', { item: sight.lit }),
      decision: 'light-out'
    });
    this.events.decided?.({
      at: this.now(),
      action: 'light',
      because: t('automation.light.becauseLit', { room: state.room.name ?? here }),
      acted: true
    });
  }
}

/**
 * One arrival decision per room *per pack of lights*: the names, whether each
 * is lit and what charge it has left, so a light acquired, lit or spent in the
 * room asks the question again and nothing else does.
 */
function arrivalKey(room: string, lights: readonly CarriedLight[]): string {
  return `${room}|${packKey(lights)}`;
}

/** Each carried light's name, lit flag and charge, in a fixed order. */
function packKey(lights: readonly CarriedLight[]): string {
  const pack = lights.map((light) => `${light.name}:${light.lit ? 1 : 0}:${light.charges ?? '?'}`);
  return pack.sort().join(',');
}

function roomKey(state: CharacterState): string | null {
  return state.room.map === null || state.room.number === null
    ? null
    : `${state.room.map}/${state.room.number}`;
}

function refusalFor(
  reason: 'nothing carried' | 'nothing usable' | 'nothing reaches',
  lights: readonly CarriedLight[]
): string {
  switch (reason) {
    case 'nothing carried':
      return t('automation.light.refusalNothingCarried');
    case 'nothing usable':
      return t('automation.light.refusalNothingUsable', {
        items: lights.map((light) => light.name).join(', ')
      });
    case 'nothing reaches':
      return t('automation.light.refusalNothingReaches', {
        items: lights
          .filter((light) => !light.lit && lightIsUsable(light))
          .map((light) => `${light.name} (${light.reach ?? '?'})`)
          .join(', ')
      });
  }
}
