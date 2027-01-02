/**
 * Sitting down. Nothing here gets a character up again.
 *
 * The last thing on the roadmap's phase-6a list that had never been built:
 * *"Still not built: rest and heal."* Every MegaMUD-era client has a **Health**
 * tab with a *Rest if below* on it, and this is that — the whole of it, because
 * the whole of it is two thresholds and two commands.
 *
 * ## What the server actually does
 *
 * ```
 * rest              You are now resting.   [HP=34 (Resting) ]:
 * rest              idempotent — the same line, still resting
 * (being attacked)  broken
 * (moving)          broken
 * (casting)         broken   — the wire, 2026-09-02; see below
 * l                 NOT broken
 * ```
 *
 * **Only some commands break a rest, and this module sends none of them.**
 *
 * That last line is the correction that removed half of this file. The client
 * believed *anything* breaks a rest — `<enter> broken. l broken.`, read off
 * `npm run probe:rest` in 2026-08-26 — and built a `restUntil` threshold that
 * sent `l` on reaching it, on the reasoning that standing up costs a command
 * anyway so it may as well re-read the room. A look does not stand a character
 * up. On 2026-08-27 a character sat at full health in a room whose rest `l`
 * could not break, and the threshold answered the same status line the same way
 * 431 times in fourteen seconds
 * (`logs/2026-08-27_21-24-03_main.mudcap.jsonl`).
 *
 * The threshold is gone rather than fixed, because the thing it was for is not
 * needed: **resting blocks nothing.** A character can look, talk and read its
 * pack while sitting down, and the two things it cannot do sitting down — move
 * and attack — end the rest themselves as a side effect. Nothing has to be
 * spent to get a character up; the next command it actually wanted does it.
 *
 * ## Casting *does* break a rest, and that is what `restTo` is for
 *
 * The line above used to read *"look, talk, read its pack and cast"*, and the
 * cast half was never measured — `probe:rest`'s candidate list has no `c` in
 * it. The wire settled it on 2026-09-02
 * (`logs/2026-09-02_09-08-19_festus.mudcap.jsonl`): `[HP=48/KAI=5]: (Resting)`
 * answered with `c swan`, and the very next prompt is `[HP=48/KAI=4]:` with
 * the flag gone and never coming back. The wire wins over the belief.
 *
 * It is expensive. The same capture has the character regenerating 2 HP every
 * 5s sitting and 2 HP every 30s standing, so a heal that mends six points
 * bought them at six times the price of waiting — and then went on paying it
 * for the four minutes back to full, because `restBelow` had already been
 * crossed and nothing here sits a character down above the floor.
 *
 * `restTo` is the ceiling that answers it: `restBelow` starts a stretch of
 * resting and `restTo` carries it on through whatever breaks it, which is the
 * `healBelow`/`healTo` pair applied to the other half of the same recovery.
 * The result is *rest, heal, rest, heal* rather than one rest and a long walk
 * home. Off by default, because widening the band widens what a **manual**
 * move gets sat back down out of.
 *
 * What is left is two floors to go down at, a ceiling to stay down to, and
 * three refusals:
 *
 * - **Asking twice is free but pointless.** The status line carries `(Resting)`
 *   and the tracker already reads it, so this proposes nothing while the flag
 *   is up. That is what keeps a threshold from becoming one `rest` per status
 *   line for as long as the character is hurt. It is a guard on a *state*, not
 *   a memory of having asked — which is exactly why it could not save the
 *   stand-up path, where the flag being up was the trigger rather than the
 *   thing that silenced it.
 * - **And a memory of having asked behind it** (`askedUntil`), because the flag
 *   is the *server's answer* and does not exist until the `rest` has been
 *   answered. Eight probe replies were outstanding at login on 2026-09-02, so
 *   eight status lines came back before the first `rest` did and every one of
 *   them proposed another: eight `You are now resting.` inside 80ms, seven of
 *   them spent from the same budget a fight is fought with. The state guard was
 *   right and simply had nothing to say yet.
 * - **Never while the fight is here.** Being attacked breaks a rest, so a
 *   `rest` sent during a fight is a command spent to be refused — from the
 *   same budget the fight is being fought with. The test is whether anything
 *   is *swinging*, not whether the server's combat flag is up: the flag
 *   outlives an escape by about three and a half seconds, and refusing on it cost
 *   that whole window to a character that had just run away hurt. See
 *   `fightIsHere`, which has the measurements.
 *
 * ## Where it sits
 *
 * Proposes to `CommandQueue` like everything else; nothing here touches a
 * socket. In the `probe` band: below the player, below a walk, above the
 * keep-alive. A rest that arrives a step late has lost nothing, and one that
 * displaced an attack would have.
 *
 * **Not `safety`.** Running away and sitting down are opposite answers to the
 * same number, and the settings that produce them must not be able to fire
 * together: the escape is `emergency` and this is `probe`, so a character below
 * both thresholds runs first and rests wherever it lands.
 */
import { taken, type CommandQueue } from './CommandQueue';
import { countThreats } from './RuleEngine';
import { gapOf, idleVerb, type DownVerb } from './IdleRest';
import { t } from '../app/i18n';
import {
  fightSigned,
  leaderOf,
  NO_FIGHT_SIGNS,
  type CharacterState,
  type FightSigns
} from '../../shared/character';
import type { DressFor, RestFor } from '../../shared/gear';
import {
  membersStill,
  restUpTo,
  type AutomationConfig,
  type CombatConfig,
  type HealthConfig,
  type PartyConfig
} from '../../shared/config';
import type { MobRule, MobWait, MobWaited } from '../../shared/mobRules';
import type { ChunkGate, SafetyDecision } from '../../shared/automation';
import { tuning } from '../app/tuning';
import { holdsMeditate } from '../../shared/abilities';
import { roomAddress } from '../../shared/world';
import type { SessionModule } from './Module';
import { WornMaximums } from './WornMaximums';
import { PoisonDoubt } from './PoisonDoubt';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';

/**
 * Whether the fight the combat flag names is in *this* room.
 *
 * `inCombat` is the server's own `*Combat Engaged*` / `*Combat Off*` pair, and
 * after an escape it is **stale for about three and a half seconds** — the
 * character is a room away and nothing is swinging, but the server has not
 * said so yet. Refusing to rest on the flag alone therefore cost the whole of
 * that window, every time, to a character that had just run for its life at
 * under half health. That is the reported *"2-3 second delay before the rest
 * was sent"*, and the client was never slow: measured on
 * `logs/2026-09-02_11-53-51_festus.mudcap.jsonl`, the `rest` went out **1ms**
 * after `*Combat Off*` arrived.
 *
 * Three things were measured across the recorded sessions before changing it:
 *
 * - **The wait is real and it is the server's.** 44 retreats where nothing was
 *   sent waited a median of 3,493ms from arriving in the new room to
 *   `*Combat Off*`.
 * - **Any command ends it early.** In 15 retreats where something *was* sent —
 *   `c swan`, `exp`, `l festus`, `rest` — `*Combat Off*` came back in the same
 *   response, 1.4-2.4s after arrival rather than 3.5s. The client already acts
 *   through this window; only resting refused to.
 * - **`rest` specifically is accepted there**, which is the question that
 *   mattered: a hand-typed one at
 *   `logs/2026-09-02_09-58-25_festus.mudcap.jsonl` t=94683, 1,774ms after
 *   arriving, was answered `*Combat Off*` and then `You are now resting.` in
 *   one packet. It was not refused, and it did not wait out the timer.
 *
 * So the flag is not the question. Two facts answer it, and the second exists
 * because the first is not enough on its own.
 *
 * **Something recorded as swinging is a fight, flag or no flag.**
 * `CharacterTracker` clears `attackers`, `target` and `health` on a confirmed
 * move — *a step taken leaves the fight's participants behind* — so after a
 * escape both are empty. This half is stronger than the flag it replaces:
 * something swinging at a character that was never formally engaged used to
 * pass the old guard and does not pass this one.
 *
 * **But an empty pair does not mean the fight is over**, and reading it that
 * way was wrong for three cases a review caught before this shipped:
 *
 * - **A fight opened with a spell, or with a bare `a`.** `observeCommand` binds a
 *   target only for `ATTACK_COMMANDS` *with an argument*, and `Cast` is in
 *   neither set — so a caster's whole opening round has the flag up, no
 *   target and no attacker. That is this realm's mystics, which is to say the
 *   character the delay was reported from.
 * - **A kill in a room holding two.** `FightTracker.died` drops the dead
 *   name from both fields and no `*Combat Off*` comes while the survivor is
 *   still engaged.
 * - **A blow nothing can vouch for.** `vouchedFor` files no attacker for a
 *   name the roster, room and party do not know (`Acid burns you for 1
 *   damage!`, captured).
 *
 * What separates all three from an escape is not the participants but **the
 * room**: the thing being fought is standing in it, and after an escape it is a
 * room behind. So an unexplained flag falls back to asking whether this
 * character is alone. Deliberately *anybody*, not just a monster the realm
 * rates hostile — `countThreats` below counts only `attacksOnSight === true`,
 * which is silent for a passive monster this character chose to attack and for
 * every alignment-dependent one until a `who` has been read, so it cannot
 * serve as the backstop here.
 *
 * Room identity is deliberately not used for this. Comparing where the fight
 * began against where the character now stands is the more direct statement,
 * and it needs both rooms *resolved* — which is exactly what a dark cave, the
 * place this character actually fights, does not give.
 */
export function fightIsHere(state: CharacterState): boolean {
  if (state.combat.attackers.length > 0 || state.combat.target !== null) return true;
  if (!state.inCombat) return false;
  return state.room.occupants.length > 0;
}

/** `fightIsHere`, or a fight only the signs show (`fightSigned`, todo 131). */
function fightShown(state: CharacterState, signs: FightSigns, now: number): boolean {
  return fightIsHere(state) || fightSigned(state, signs, now);
}

/**
 * Whether a rest taken now would be broken: a fight here, or a monster here
 * that attacks on sight. The one test for the rest, for the rest asked again
 * at its send, and for `RestAway`'s look and step next door.
 */
export function restWouldBreak(
  state: CharacterState,
  signs: FightSigns,
  rules: readonly MobRule[],
  now: number
): boolean {
  return fightShown(state, signs, now) || countThreats(state, rules) > 0;
}

/** What a reload hands `Recovery`: its block, the master switch, the party, and the monster rows. */
export type RecoverySettings = Pick<AutomationConfig, 'health' | 'enabled' | 'party'> & {
  combat: Pick<CombatConfig, 'mobRules'>;
};

/** Every rest or meditate beside a resting leader is one setting's decision. */
const LEADER: DecisionKind = 'rest-with-leader';

/** The key a rest refused in a room nobody has placed is said once under. */
const UNPLACED = '?';

export class Recovery implements SessionModule {
  private state: CharacterState | null = null;
  /**
   * When a proposed `rest` stops being trusted to be in flight.
   *
   * The declared postcondition this module's own note asks for: a `rest` is
   * expected to produce `(Resting)`, and until it does — or until the deadline
   * lapses — there is nothing to ask again. The state guard alone is not
   * enough, because the flag does not arrive until the server has answered,
   * and at login there were eight probe answers ahead of it in the queue: one
   * `rest` per status line, eight of them inside 80ms, each answered `You are
   * now resting.` (`logs/2026-09-02_09-08-19_festus.mudcap.jsonl`,
   * 2026-09-02).
   *
   * It is a memory of having *asked*, deliberately bounded — a `rest` the
   * server swallowed must still be asked for again — and it is cleared the
   * instant the flag arrives, so a rest broken a second later is re-proposed
   * at once rather than waiting out a timer that has already been answered.
   *
   * It is also the only bound on a case nothing has measured: a realm that
   * *refuses* a rest without setting the flag — a room that forbids one, an
   * encumbrance refusal — leaves the threshold true for ever, and since
   * `SessionManager.reconsider` now asks once a second rather than once a
   * status line, the deadline is what makes that one command every three
   * seconds instead of one every one. `probe:rest` does not ask that question,
   * which is the same omission that hid the casting finding.
   */
  private askedUntil = 0;
  /**
   * Whether this character is in a stretch of resting that `restTo` should
   * carry on.
   *
   * Armed by the **wire**, not by the proposal: whoever sat the character down
   * — this module, or the player typing `rest` — the sitting is what `restTo`
   * continues, and a rest the player started is one they want the benefit of.
   * Armed too by health seen under `restBelow` (todo 825): a heal that stood
   * the character up, or a fight in the room, used to leave it standing above
   * the floor and short of the line. Cleared the moment health reaches the
   * ceiling, and on `reset`.
   */
  private sitting = false;
  /** The same for mana: `restBelowMana` or the wire starts it, `restToMana` ends it. */
  private restingForMana = false;
  /** Leading under `party.manageParty`, the members' vitals held under its floors (`membersStill`). */
  private membersHeld: ReadonlyMap<string, string> = new Map();
  /**
   * A figure a walk is waiting on, in hit points, or null.
   *
   * The walker stands still before a trap until health covers it
   * (`Holds.holdForTrap`, `automation.health.restBeforeTraps`), and that
   * figure is above `restBelow` by construction — so nothing here would sit
   * the character down to it. Handed in by the session on every state rather
   * than remembered across one: a guard on a state is not a memory of having
   * asked, and a walk that ended takes its floor with it.
   */
  private needed: number | null = null;

  /**
   * The verbs the realm has answered with `Your command had no effect.`
   *
   * A mystic on the sanctioned realm answered `med` that way on **every**
   * status line for as long as its Kai was under the threshold — a refused
   * command every three seconds, all evening, because `askedUntil` bounds a
   * rest the server *swallowed* and nothing read the answer when the server
   * refused it outright. The attack verbs already drop a refused word for the
   * session (`AutoCombat`, `attack-refused`); this is the same rule for the
   * two words this module owns. Per session, like theirs: a realm's answer to
   * a verb is a fact about the realm and the class, and both survive a
   * reconnect, but a refusal remembered for ever would outlive a bug fix.
   */
  private readonly refused = new Set<string>();
  /**
   * Whether the *cannot rest while poisoned* refusal has been said for the
   * stretch of poison in progress. Cleared the moment the condition is no
   * longer stated, so a second poisoning says it again — it is a fact about
   * the character's situation, not a lesson about the realm.
   */
  private saidPoisoned = false;
  /** When one `rest` asks the game whether a quiet poison is still there. */
  private readonly poisonDoubt = new PoisonDoubt();
  /** The room a rest was refused in for its spell, said once per room. */
  private saidHurtsIn: string | null = null;
  /**
   * The verb this module last proposed and how long an answer to it is still
   * expected. A refusal is honoured only against this: the server answers in
   * order, but a player's own command can be echoed on a bare line between
   * the prompt and the refusal (`captures/009:141`, `hid` then `bs k`), and
   * a refusal read against the wrong verb would switch a safety feature off
   * for the session on a guess. A declared postcondition with a deadline,
   * which is what `Recovery`'s own rule asks of anything corrective here.
   */
  private proposed: { command: string; until: number } | null = null;
  /** What each figure is full at for the idle rest, whatever set is on. */
  private readonly maximums = new WornMaximums();

  constructor(
    private settings: RecoverySettings,
    private readonly queue: CommandQueue,
    private readonly events: {
      notice?: NoticeSink;
      /**
       * Whether the server refuses `rest` outright while poisoned — the
       * GreaterMUD family's rule (`RestCommand.cs:28`, which tests `Poison`
       * before anything else and answers `You are poisoned!` instead of
       * sitting the character down), and stock MajorMUD's, which answers
       * `You are too sick to rest!`. False while the family is unknown:
       * unknown is never the permissive answer.
       */
      poisonRefusesRest?(): boolean;
      /**
       * A `rest` for health is about to be proposed to a standing character:
       * the moment a regeneration spell can still go out ahead of it, in the
       * same band (`RestSpell`), since a cast stands a resting character up.
       */
      beforeRest?(state: CharacterState, restTo: number): void;
      /** A fight the state stopped showing (`fightSigned`); omitted, the state alone. */
      signs?: FightSigns;
      /**
       * The room's own spell that hurts the character as it stands, named,
       * or null (`RoomHazards.hurtsHere`): no rest is taken where the room takes
       * more than the rest gives back (todo 20261021-1200-01, Rayzor rested
       * four times in the Silver River and died).
       */
      roomHurts?(state: CharacterState): string | null;
      /** A rest refused for the room, for the trace. */
      decided?(decision: SafetyDecision): void;
      /**
       * The health and mana a monster's row waits for before auto-combat
       * opens on it (`AutoCombat.waitingOn`), rested up to; null for none.
       */
      waitingOn?(state: CharacterState): MobWaited | null;
      /** No `rest` from the middle of a chunk: the heal waits for its last line, and goes first. */
      chunk?: ChunkGate;
      /** The state as it stands, for the rest asked again at its send; omitted, the last line shown here. */
      stateNow?(): CharacterState;
      /** The monsters that followed the last step may still be walking in (`RestAway.followed`). */
      followed?(): boolean;
      /** Nothing is taking this character anywhere: a rest then goes to full health. */
      idle?(): boolean;
    } = {}
  ) {}

  /**
   * `fightIsHere`, or a monster here still swinging after a heal's
   * `*Combat Off*` cleared the state, or one auto-combat is about to open on
   * (todo 131): Rayzor sent `rest` after every heal while being hit.
   */
  private fighting(state: CharacterState): boolean {
    return fightShown(state, this.events.signs ?? NO_FIGHT_SIGNS, Date.now());
  }

  private wouldBeBroken(state: CharacterState): boolean {
    const signs = this.events.signs ?? NO_FIGHT_SIGNS;
    return restWouldBreak(state, signs, this.mobRules, Date.now());
  }

  /**
   * The proposal was dropped at its send (`stillWanted`), so nothing is on
   * its way: the window closes for the walk and the lap holding on it, and
   * the refusal is recorded.
   */
  private withdraw(command: string): void {
    this.askedUntil = 0;
    this.proposed = null;
    this.events.decided?.({
      at: Date.now(),
      action: command,
      because: t('automation.recovery.becauseMovedIn'),
      acted: false,
      refused: t('automation.recovery.refusalMovedIn')
    });
  }

  configure(settings: RecoverySettings): void {
    this.settings = settings;
  }

  private get config(): HealthConfig {
    return this.settings.health;
  }

  private get enabled(): boolean {
    return this.settings.enabled;
  }

  private get party(): PartyConfig {
    return this.settings.party;
  }

  /** The monster rows: a monster one says does not attack first is rested beside (`countThreats`). */
  private get mobRules(): readonly MobRule[] {
    return this.settings.combat.mobRules;
  }

  reset(): void {
    this.state = null;
    this.askedUntil = 0;
    this.sitting = false;
    this.restingForMana = false;
    this.membersHeld = new Map();
    this.needed = null;
    this.refused.clear();
    this.saidPoisoned = false;
    this.poisonDoubt.reset();
    this.saidHurtsIn = null;
    this.proposed = null;
    this.maximums.reset();
  }

  /**
   * The server answered a command with `Your command had no effect.`
   *
   * `command` is what the status line echoed, which is the server's own
   * statement of what it was answering — null when the line carried no echo.
   * Only the two words this module proposes are read; a `flee` or a typo of
   * the player's is somebody else's refusal. Said out loud once, because
   * somebody who set `restBelowMana` and sees nothing happen needs to know
   * the realm said no, not the client.
   */
  /**
   * Whether a `rest` would be refused outright for poison.
   *
   * Two facts, both required: the engine is the one with the rule, and the
   * wire has *stated* the condition. `unknown` is not poisoned — the rule
   * every threshold in this client follows — so a character nobody has said
   * is poisoned still rests, and the worst case is the one command this
   * already spends when a rest is broken.
   *
   * The flag that stops it being said twice is cleared by `onCharacter`
   * rather than here: this is reached only when a rest is *wanted*, and a
   * character cured back to full health wants none — so clearing here would
   * leave the sentence unsaid for the next poisoning.
   */
  private restIsPoisoned(state: CharacterState): boolean {
    if (state.afflictions.poisoned !== 'yes') return false;
    return this.events.poisonRefusesRest?.() === true;
  }

  noteNoEffect(command: string | null): void {
    if (command === null) return;
    const verb = command.trim().toLowerCase();
    if (verb !== 'rest' && verb !== 'med') return;
    const asked = this.proposed;
    if (asked === null || asked.command !== verb || Date.now() >= asked.until) return;
    this.proposed = null;
    if (this.refused.has(verb)) return;
    this.refused.add(verb);
    this.askedUntil = 0;
    this.events.notice?.(
      t('automation.recovery.verbRefused', { verb }),
      verb === 'rest' ? 'rest-health' : 'med-mana'
    );
  }

  /**
   * Character state changed.
   *
   * Read down the guards: every one is a refusal, cheapest first, and the last
   * line is the only place anything is proposed. Same shape as every other
   * safety decision here, for the same reason — it should be possible to see at
   * a glance exactly what had to be true.
   */
  /**
   * Whether this line would sit the character down, or keep it sitting —
   * read without deciding, for `RestAway`, which asks before the rest is
   * proposed whether the room it would be proposed in is one to rest in.
   */
  wouldRest(state: CharacterState): boolean {
    return this.restFor(state) !== null;
  }

  /**
   * The vital a rest on this line would be for, or null where none is wanted.
   * Health first where both are short, so the equipment sets dress for health
   * and then for mana (`EquipmentManager`). Standing still, the idle `rest` or
   * `med` answers too (`idleChoice`).
   */
  restFor(state: CharacterState): RestFor | null {
    if (!this.enabled || state.phase !== 'in-game') return null;
    if (this.fighting(state) || this.refused.has('rest')) return null;
    const { hp, hpMax, mana, manaMax, resting } = state.vitals;
    const idle = this.idleChoice(state, this.downNow(state));
    if (idle !== undefined) {
      if (idle === null) return null;
      return idle === 'rest' && this.shortOfHealth(state) ? 'hp' : 'mana';
    }
    const wait = this.waitOf(state);
    if (this.needed !== null && hp !== null && hp < this.needed) return 'hp';
    if (this.below(hp, hpMax, this.config.restBelow)) return 'hp';
    if (this.below(hp, hpMax, wait.health)) return 'hp';
    const { restBelowMana, restToMana } = this.config;
    const ceiling = this.ceiling();
    if (ceiling > 0 && (this.sitting || resting) && this.below(hp, hpMax, ceiling)) return 'hp';
    // And mana, where a rest is how it comes back.
    if (this.meditates(state)) return null;
    if (this.below(mana, manaMax, restBelowMana)) return 'mana';
    if (this.below(mana, manaMax, wait.mana)) return 'mana';
    const carried =
      restToMana > 0 && (this.restingForMana || resting) && this.below(mana, manaMax, restToMana);
    return carried ? 'mana' : null;
  }

  /**
   * `restFor` for the equipment sets, which also wear the mana set for a `med`
   * the floors ask for, before it goes and between one broken by a cast and
   * the next. A rest for health behind a `med` answers `mana-first`.
   */
  dressFor(state: CharacterState): DressFor | null {
    const rest = this.restFor(state);
    if (!this.enabled || state.phase !== 'in-game' || this.fighting(state)) return rest;
    // The idle rest picks its own verb, and `restFor` has answered by it.
    if (this.idleChoice(state, this.downNow(state)) !== undefined) return rest;
    if (rest === 'hp' && this.medBeforeRest(state)) return 'mana-first';
    // The game refuses a poisoned character's `rest`, so only the `med` is left.
    const restTakes = rest !== null && !this.restIsPoisoned(state);
    if (restTakes || !this.meditates(state)) return rest;
    // Standing where no `med` is sent, nothing is put on for one.
    const { mana, manaMax, meditating } = state.vitals;
    const unsafe = this.wouldBeBroken(state) || (this.events.roomHurts?.(state) ?? null) !== null;
    if (!meditating && unsafe) return rest;
    return this.shortOfMana(mana, manaMax, this.waitOf(state).mana) ? 'mana' : rest;
  }

  /** The verb the character is down with, or has asked for. */
  private downNow(state: CharacterState): DownVerb | null {
    if (state.vitals.resting) return 'rest';
    return state.vitals.meditating ? 'med' : this.downAsked();
  }

  onCharacter(state: CharacterState): void {
    this.state = state;
    if (!this.enabled) return;
    if (state.phase !== 'in-game') return;
    const broken = this.wouldBeBroken(state);
    const { hp, hpMax, mana, manaMax, resting, meditating } = state.vitals;
    // A figure seen under its floor starts a stretch, fight or no fight (todo 825).
    if (this.below(hp, hpMax, this.config.restBelow)) this.sitting = true;
    if (this.below(mana, manaMax, this.config.restBelowMana)) this.restingForMana = true;
    this.membersHeld =
      this.party.manageParty && state.party.following === null
        ? membersStill(state, this.config, this.membersHeld, tuning().loop.resumeMarginWhenUncapped)
        : new Map();
    // A rest is broken by being attacked, so one sent while something is
    // actually swinging is a command spent to be told so — out of the same
    // budget the fight is being fought with. The flag alone is not that; see
    // `fightIsHere` and `fighting`.
    if (this.fighting(state)) return;

    /*
     * The poison sentence is said once per stretch of poison, so the memory of
     * having said it is cleared wherever the condition is *observed* to be
     * over — here, off every status line — and not inside the branch that says
     * it. That branch is reached only when a rest is wanted, and a character
     * cured back to full health wants none, so clearing there would leave the
     * next poisoning silent.
     */
    if (state.afflictions.poisoned !== 'yes') this.saidPoisoned = false;
    this.poisonDoubt.note(state, Date.now());

    /*
     * Already down, and nothing sends it back up.
     *
     * The status line says so on every repaint, so there is nothing left to
     * ask — and a character left sitting has lost nothing, because the first
     * step of a walk or the first swing of a fight ends the rest on its way
     * past. This used to be the *second* thing checked, behind a threshold that
     * stood the character up; it is the first thing now, and it is the whole of
     * what this module does about a character that is already resting.
     */
    if (resting || meditating) {
      if (resting) this.sitting = true;
      if (meditating) this.restingForMana = true;
      /*
       * Down, and the one thing still done is switching over between `rest`
       * and `med` (`switchTo`). Neither stands the character up.
       */
      const now: DownVerb = resting ? 'rest' : 'med';
      const idle = this.idleChoice(state, now);
      const other = idle === undefined ? this.switchTo(state, resting) : idle === now ? null : idle;
      if (other === null) {
        // The postcondition met: what was asked for has happened, so the memory
        // of having asked has nothing left to suppress. A rest broken on the
        // very next line is re-proposed on it.
        this.askedUntil = 0;
        return;
      }
      // Not with something here that attacks on sight: the switch would be broken by it.
      if (Date.now() < this.askedUntil || broken) return;
      if (idle !== undefined) {
        this.proposeIdle(other, state);
        return;
      }
      const reason =
        other === 'rest'
          ? t('automation.recovery.reasonHealth')
          : this.medBeforeRest(state)
            ? t('automation.recovery.reasonMedBeforeRest')
            : t('automation.recovery.reasonMana');
      this.propose(other, reason, 'rest-med-switch');
      return;
    }
    /*
     * Asked already, and the answer is still on its way. Everything below
     * re-derives from the state, and the state cannot say *yet* — see
     * `askedUntil`.
     */
    if (Date.now() < this.askedUntil) return;
    // Nor on the heels of a step, before what follows the character has walked in.
    if (this.events.followed?.() === true) return;
    /*
     * Nor with something in the room that attacks on sight: measured on the
     * road above the arena, where the monsters wander up — rest, attacked,
     * fight, rest, all evening. A rest about to be broken is a command spent.
     */
    if (broken) return;

    const idle = this.idleChoice(state, null);
    const wait = this.waitOf(state);
    const restWanted = this.wantsRest(hp, hpMax, wait.health) && !this.refused.has('rest');
    /*
     * Never in a room whose own spell hurts and nothing carried stops: the
     * rest's three health ticks lose to the river's fifteen a tick, and the
     * river takes them sitting as standing. Said once per room; the way out
     * is `RestAway`'s where the client is taking the character somewhere,
     * and the player's where it is not.
     */
    const hurts = this.events.roomHurts?.(state) ?? null;
    if (hurts !== null && (idle || restWanted || this.wantsMana(mana, manaMax, wait.mana))) {
      const room = roomAddress(state.room) ?? UNPLACED;
      if (this.saidHurtsIn !== room) {
        this.saidHurtsIn = room;
        this.events.notice?.(t('automation.recovery.restHurts', { spell: hurts }), 'rest-health');
        this.events.decided?.({
          at: Date.now(),
          action: 'rest',
          because: t('automation.recovery.becauseHurts', { spell: hurts }),
          acted: false,
          refused: t('automation.recovery.refusalHurts')
        });
      }
      return;
    }
    if (idle) {
      this.proposeIdle(idle, state);
      return;
    }
    // The idle rest the poison refuses is said like any other.
    if (idle === null && this.restIsPoisoned(state) && this.idleChoice(state, null, false)) {
      this.sayPoisoned('rest-idle');
      return;
    }
    // A rest the poison refuses does not stand in mana's way.
    const restTakes = restWanted && !this.restIsPoisoned(state);
    /*
     * Mana, and only for a class that has any. A warrior's status line carries
     * no `MA=` at all — `manaMax` is null and `below` refuses. Rested for with
     * `med` under `useMeditate` once health needs no rest; otherwise with
     * `rest`, which is how a class without the Meditate ability gets its mana
     * back (the user, 2026-10-03). `meditateFirst` meditates ahead of a rest
     * for health whatever the mana settings say (`medBeforeRest`).
     */
    if (restWanted && this.medBeforeRest(state)) {
      this.propose('med', t('automation.recovery.reasonMedBeforeRest'), 'med-before-rest');
      return;
    }
    const manaWanted = this.wantsMana(mana, manaMax, wait.mana);
    if (manaWanted && this.meditates(state) && !restTakes) {
      this.propose('med', t('automation.recovery.reasonMana'), 'med-mana');
      return;
    }
    const restForMana = manaWanted && !this.meditates(state) && !this.refused.has('rest');
    if (restWanted || restForMana) {
      const restKind: DecisionKind = restWanted ? 'rest-health' : 'rest-for-mana';
      /*
       * **A poisoned character cannot rest at all on this engine.**
       * `RestCommand.cs:28` tests `GetAbility(Poison)` before anything else
       * and answers `You are poisoned!` instead of sitting the character
       * down, so every `rest` proposed here is a command spent to be told
       * the same thing — and the client would keep spending them, because
       * `askedUntil` expires and nothing else refuses (todo 17).
       *
       * Read off the affliction the wire states, never off that sentence:
       * `You are poisoned!` is the refusal *and* a poison onset in other
       * realms, and reading it as an onset would reset the cure's
       * once-per-onset clock every time a rest was attempted.
       *
       * Said once per stretch of poison, and it names the cure, because a
       * character that cannot rest and has no cure configured is stuck in a
       * state it cannot recover from and the player is the only one who can
       * change that.
       */
      const now = Date.now();
      // A poison that has taken no health for a while may be one whose wear-off
      // line was missed: one `rest` goes, and the game's answer is the fact.
      const asks = this.restIsPoisoned(state) && this.poisonDoubt.quiet(now);
      if (this.restIsPoisoned(state) && !asks) {
        this.sayPoisoned(restKind);
        return;
      }
      // The regeneration spell waits with the rest: its retry clock starts at the offer.
      if (this.midChunk()) return;
      if (restWanted) this.events.beforeRest?.(state, this.config.restTo);
      const queued = this.propose(
        'rest',
        restWanted ? t('automation.recovery.reasonHealth') : t('automation.recovery.reasonMana'),
        restKind
      );
      if (asks && queued) {
        this.poisonDoubt.asked(now);
        const seconds = Math.round(tuning().rest.poisonQuietMs / 1000);
        this.events.notice?.(t('automation.recovery.restPoisonCheck', { seconds }), restKind);
      }
      return;
    }

    if (this.restForMembers(state)) return;

    /*
     * Sitting down because the leader has. The party listing's flag and `stops
     * to rest` say who is resting; a follower still standing while its leader
     * mends is a follower a lair finds alone. `med` only for a class with mana
     * to meditate — a warrior's `med` is answered with a refusal in the room.
     */
    if (!this.party.restWithLeader || state.party.following === null) return;
    // Nor beside a resting leader while poisoned: the game refuses that `rest` as any other.
    if (this.restIsPoisoned(state)) return;
    const leader = leaderOf(state);
    if (leader?.activity?.state === 'resting') {
      if (this.refused.has('rest')) return;
      this.propose(
        'rest',
        t('automation.party.reasonRestWithLeader', { leader: leader.name }),
        LEADER
      );
    } else if (leader?.activity?.state === 'meditating' && manaMax !== null && manaMax > 0) {
      // Down beside the leader, by whichever verb this character rests for mana with.
      const name = leader.name;
      if (this.meditates(state)) {
        this.propose(
          'med',
          t('automation.party.reasonMeditateWithLeader', { leader: name }),
          LEADER
        );
      } else if (!this.refused.has('rest')) {
        this.propose(
          'rest',
          t('automation.party.reasonRestWhileLeaderMeditates', { leader: name }),
          LEADER
        );
      }
    }
  }

  /**
   * Leading under `party.manageParty`, sitting down while a member here is
   * under this character's own rest floors, until it is back to the rest-up
   * line: the lap waits for it (`PartyWait`), and this character mends beside
   * it. Never poisoned, which the server refuses (`restIsPoisoned`).
   */
  private restForMembers(state: CharacterState): boolean {
    if (this.membersHeld.size === 0 || this.refused.has('rest')) return false;
    if (this.restIsPoisoned(state)) return false;
    const who = [...new Set(this.membersHeld.values())].join(', ');
    this.propose('rest', t('automation.party.reasonRestForMember', { who }), 'rest-for-members');
    return true;
  }

  /**
   * A walk is waiting for this many hit points before its next step, or null.
   * See `needed`; `Walker.restingFor` is the one source.
   */
  needAtLeast(hp: number | null): void {
    this.needed = hp;
  }

  /**
   * Whether a `rest` is on the wire with its answer still to come.
   *
   * `askedUntil` has always existed, to stop this module asking again while the
   * last ask is in flight; nothing outside it read the window, and that was the
   * bug (todo 14). `rest`, `sn` and a direction went out one millisecond apart,
   * every one of them decided correctly in the same tick from the same state,
   * and the character sat down and stood straight back up seven times out of
   * seven.
   *
   * **This is a claim, not a question.** The two guards on resting
   * (`SessionManager.mayRest`) are asked *before* a rest and are still right;
   * what was missing is that once the rest is asked for, nothing else may move
   * the character until the server has said whether it landed. The window ends
   * by itself — `(Resting)` arriving clears it, `tuning.rest.askedMs` expires —
   * so nothing that waits on it can deadlock, and nothing in the wait depends
   * on the walk moving.
   */
  get restInFlight(): boolean {
    return Date.now() < this.askedUntil;
  }

  /** The last state seen, for tests. */
  get current(): CharacterState | null {
    return this.state;
  }

  /**
   * Whether to sit this character down, and the bookkeeping that makes
   * `restTo` a ceiling rather than a second floor.
   *
   * `restBelow` starts a stretch of resting; `restTo` is what carries it on
   * once something has broken it. The difference matters because the server
   * keeps a character resting long past `restBelow` for free — so the floor on
   * its own describes only how a rest *begins*, and the first thing to break
   * one above it left the character standing for the rest of the recovery, at
   * a sixth of the regeneration (2 HP per 5s sitting against 2 HP per 30s
   * standing, measured 2026-09-02). On this realm a cast is one of those
   * things: `c swan` sent to a `(Resting)` prompt, and every prompt after it
   * without the flag.
   *
   * Unknown is not low, here as everywhere: a character with no maximum is
   * neither sat down nor kept down, and the stretch is ended rather than left
   * open on a figure nothing has restated.
   */
  private wantsRest(hp: number | null, hpMax: number | null, waitFor: number): boolean {
    // A walk standing still for a trap: rest to the figure it names, which
    // is a floor in hit points rather than a share, and above `restBelow`.
    if (this.needed !== null && hp !== null && hp < this.needed) return true;
    if (this.below(hp, hpMax, this.config.restBelow)) return true;
    // A monster here waits for this share (`waitingOn`): rested up to it, no stretch after.
    if (this.below(hp, hpMax, waitFor)) return true;
    const ceiling = this.ceiling();
    if (ceiling <= 0 || !this.sitting) return false;
    if (this.below(hp, hpMax, ceiling)) return true;
    this.sitting = false;
    return false;
  }

  /**
   * Where a stretch of resting ends. `restTo`, or full health once nothing else
   * is moving the character: Soul stood at 77% and 96% in one room doing
   * nothing, a cast above `restTo` having ended the stretch (2026-11-26, the
   * user). Off (`restTo` 0) stays off.
   */
  private ceiling(): number {
    const { restTo } = this.config;
    return restTo > 0 && this.events.idle?.() === true ? 1 : restTo;
  }

  /**
   * Down already: the other of `rest` and `med` to switch to, or null to stay
   * as it is. Resting goes to `med` once health needs no more rest and mana is
   * short, or at once under `meditateFirst` (`medBeforeRest`); meditating goes
   * to `rest` only for health, once mana is at its line under `meditateFirst` or at
   * once without it. A `med` the player typed is never swapped for a rest
   * for mana, which adds none. A poisoned character is not switched to a rest
   * it cannot take.
   */
  private switchTo(state: CharacterState, resting: boolean): DownVerb | null {
    const { hp, hpMax, mana, manaMax } = state.vitals;
    const wait = this.waitOf(state);
    const wanted = this.wantsRest(hp, hpMax, wait.health) && !this.refused.has('rest');
    const first = wanted && this.medBeforeRest(state);
    const rest = wanted && !this.restIsPoisoned(state);
    const med = this.wantsMana(mana, manaMax, wait.mana) && this.meditates(state);
    if (resting) return first || (med && !rest) ? 'med' : null;
    return rest && !first ? 'rest' : null;
  }

  /**
   * Whether mana is rested for with `med`: `useMeditate`, where the character
   * can meditate.
   */
  private meditates(state: CharacterState): boolean {
    return this.config.useMeditate && this.canMeditate(state);
  }

  /**
   * Whether `med` is worth sending: not once an `abil` listing says the
   * character lacks Meditate, nor once the realm has refused it. Unknown
   * tries `med`, since the refusal is one command and is said (todo 50).
   */
  private canMeditate(state: CharacterState): boolean {
    return !this.refused.has('med') && holdsMeditate(state.abilities) !== false;
  }

  /**
   * Whether a rest for health waits behind a `med`: `meditateFirst`, with mana
   * under `restToMana` (the user, 2026-12-24; full where that is 0,
   * `restUpTo`). `useMeditate` and `restBelowMana` do not apply to it (the
   * user, 2026-12-11): the mana meditated back is what the heal spells are
   * cast from. An unknown mana figure meditates for nothing.
   */
  private medBeforeRest(state: CharacterState): boolean {
    if (!this.config.meditateFirst || !this.canMeditate(state)) return false;
    return this.below(state.vitals.mana, state.vitals.manaMax, restUpTo(this.config).mana);
  }

  /**
   * Standing still and above every floor, the verb to be down with by the
   * bigger gap (`idleVerb`), or null with nothing to rest for or no verb to
   * rest with; undefined where the floors and stretches decide (the user,
   * 2026-12-15). Health counts with `restBelow` on, mana with `restBelowMana`
   * or meditating on. `med` is sent under either meditate switch, and a `med`
   * already down (the player's) is kept. `heedPoison` false asks what the
   * choice would be if the poison let the character rest. Full is
   * `WornMaximums`', so the set worn for the rest never asks for another.
   */
  private idleChoice(
    state: CharacterState,
    down: DownVerb | null,
    heedPoison = true
  ): DownVerb | null | undefined {
    const { hpMax, manaMax } = this.maximums.read(state);
    if (this.events.idle?.() !== true || this.belowAFloor(state)) return undefined;
    const { hp, mana } = state.vitals;
    const { restBelow, restBelowMana, useMeditate, meditateFirst } = this.config;
    const restable = !this.refused.has('rest') && !(heedPoison && this.restIsPoisoned(state));
    const switchedOn = useMeditate || meditateFirst || down === 'med';
    const meditates = switchedOn && this.canMeditate(state);
    const verb = idleVerb(
      {
        hp: restable && restBelow > 0 ? gapOf(hp, hpMax) : 0,
        mana: meditates || restBelowMana > 0 ? gapOf(mana, manaMax) : 0,
        meditates
      },
      down
    );
    return verb === 'rest' && !restable ? null : verb;
  }

  /**
   * The verb sent and not yet answered. The set going on for it moves both
   * gaps, and a choice made again there would put on the other set.
   */
  private downAsked(): DownVerb | null {
    const asked = this.restInFlight ? this.proposed?.command : undefined;
    return asked === 'rest' || asked === 'med' ? asked : null;
  }

  /** Whether health is what an idle `rest` is for, read as `idleChoice` reads it. */
  private shortOfHealth(state: CharacterState): boolean {
    return this.below(state.vitals.hp, this.maximums.read(state).hpMax, 1);
  }

  /** Under a figure that starts a stretch: `restBelow`, `restBelowMana`, a walk's or a monster's wait. */
  private belowAFloor(state: CharacterState): boolean {
    const { hp, hpMax, mana, manaMax } = state.vitals;
    const wait = this.waitOf(state);
    if (this.needed !== null && hp !== null && hp < this.needed) return true;
    return (
      this.below(hp, hpMax, this.config.restBelow) ||
      this.below(hp, hpMax, wait.health) ||
      this.below(mana, manaMax, this.config.restBelowMana) ||
      this.below(mana, manaMax, wait.mana)
    );
  }

  /** That the server refuses a poisoned character's rest, once per stretch of poison. */
  private sayPoisoned(kind: DecisionKind): void {
    if (this.saidPoisoned) return;
    this.saidPoisoned = true;
    this.events.notice?.(t('automation.recovery.restPoisoned'), kind);
  }

  /** The idle rest's ask; a rest for health lets the regeneration spell go first. */
  private proposeIdle(verb: DownVerb, state: CharacterState): void {
    const forHealth = verb === 'rest' && this.shortOfHealth(state);
    if (forHealth && !state.vitals.meditating) {
      if (this.midChunk()) return;
      this.events.beforeRest?.(state, this.ceiling());
    }
    const reason = forHealth
      ? t('automation.recovery.reasonIdleHealth')
      : t('automation.recovery.reasonIdleMana');
    this.propose(verb, reason, 'rest-idle');
  }

  /** `wantsRest` for mana: `restBelowMana` starts a stretch and `restToMana` carries it (todo 825). */
  private wantsMana(mana: number | null, manaMax: number | null, waitFor: number): boolean {
    if (this.shortOfMana(mana, manaMax, waitFor)) return true;
    if (this.config.restToMana > 0) this.restingForMana = false;
    return false;
  }

  /** What `wantsMana` decides, without ending the stretch. */
  private shortOfMana(mana: number | null, manaMax: number | null, waitFor: number): boolean {
    const { restBelowMana, restToMana } = this.config;
    if (this.below(mana, manaMax, restBelowMana)) return true;
    if (this.below(mana, manaMax, waitFor)) return true;
    return this.restingForMana && this.below(mana, manaMax, restToMana);
  }

  /** What a monster here waits for (`events.waitingOn`), 0 for each figure nothing waits on. */
  private waitOf(state: CharacterState): MobWait {
    return this.events.waitingOn?.(state)?.wait ?? { health: 0, mana: 0 };
  }

  /**
   * Below a threshold, with `unknown` meaning *no*.
   *
   * A maximum that has not arrived yet must never start anything, which is the
   * rule an unknown maximum follows everywhere in this client: it is what stops
   * a meter painting red and a character running from a fight it was winning. Here
   * it stops a character sitting down in a corridor because the stat sheet is
   * three hundred milliseconds away.
   */
  private below(value: number | null, max: number | null, threshold: number): boolean {
    if (threshold <= 0) return false;
    if (value === null || max === null || max <= 0) return false;
    return value / max < threshold;
  }

  /** Whether more of the chunk this line came in is unread (`events.chunk`). */
  private midChunk(): boolean {
    return this.events.chunk?.over() === false;
  }

  /** True when the queue took it. */
  private propose(command: string, reason: string, decision: DecisionKind): boolean {
    // Treated as a refused offer: nothing is on its way, and the chunk's last line asks again.
    if (this.midChunk()) return false;
    // The queue can ask `stillWanted` inside `offer`, so a drop there is noted from within it.
    let dropped = false;
    const offered = this.queue.offer({
      command,
      decision,
      priority: 'probe',
      /*
       * One key for the whole module, not one per command.
       *
       * `rest` and `med` are the same intent — *sit this character down over
       * the number that is low* — and only one of them can be right at a time.
       * A key each would let both sit in the queue, and the queue would send
       * them in order: the second one landing on a character the first had
       * already sat down.
       */
      coalesceKey: 'recovery',
      expiresAt: Date.now() + tuning().rest.expiresMs,
      /*
       * Asked again at the send, against the state as it stands: a monster
       * that moved in while this waited its turn breaks the rest with its
       * first blow. A state nobody can show is not a safe one. The drop is
       * the one answer the queue acts on, so the window is closed here and
       * not on a later line `Recovery` may never be shown.
       */
      stillWanted: () => {
        const now = this.events.stateNow?.() ?? this.state;
        if (now !== null && !this.wouldBeBroken(now)) return true;
        dropped = true;
        this.withdraw(command);
        return false;
      },
      reason
    });
    // Refused (a screen up, the link down, a word the realm lacks): nothing is
    // on its way, so nothing waits on it and the next line asks again.
    if (!taken(offered) || dropped) return false;
    // Asked. Nothing else is proposed until the status line says it worked, or
    // until the deadline says it never will — see `askedUntil`.
    this.askedUntil = Date.now() + tuning().rest.askedMs;
    // And a refusal inside that window is this verb's — see `proposed`.
    this.proposed = { command, until: this.askedUntil };
    return true;
  }
}
