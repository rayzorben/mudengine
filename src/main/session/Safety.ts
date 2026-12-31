/**
 * The session's safety decisions that are not a direction: hanging up below
 * a health floor, which on this server family is how a character dies rather
 * than how it escapes, and telling the gang a player opened on it, then
 * hanging up once that attack no longer counts when asked to. It reads
 * what the realm menu said a hang-up costs, what `HangUpWatch` has seen and
 * the settings, says every refusal once, and hangs up through the session's
 * own disconnect. Running away is `Travel`'s, the PvP retreat included. See
 * `mudengine-automation` › `parts/safety.md` › *Hanging up is how you die,
 * not how you escape*.
 */
import { t } from '../app/i18n';
import {
  PVP_WINDOW_MINUTES,
  PVP_WINDOW_MS,
  playersHere,
  type HangUpAssessment,
  type HangUpWatch
} from '../automation/HangUp';
import type { Attendance } from '../automation/Attendance';
import type { GearRecovery } from '../automation/GearRecovery';
import type { CommandQueue } from '../automation/CommandQueue';
import type { SessionModule } from '../automation/Module';
import type { TelnetClient } from '../net/TelnetClient';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { Grounded } from './Grounded';
import type { Publisher } from './Publisher';
import type { RealmMenu } from './RealmMenu';
import type { RoomHazards } from './RoomHazards';
import { RunLanding, type Landing, type LandingRead } from './runLanding';
import { SickHarm } from './sickHarm';
import type { Travel } from './Travel';
import { healthFraction, percentText } from '../../shared/automation';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { nakedAfterDeath } from '../../shared/gearLocks';
import { stanceHere } from '../../shared/mobRules';
import type { AfterRun } from '../../shared/safety';
import type { ConnectionEnd } from '../../shared/types';

const HANG_UP: DecisionKind = 'hang-up';
const GANG: DecisionKind = 'pvp-gang';

/** What the two decisions read, and the one escape they hand on. */
export interface SafetyParts {
  readonly tracker: Pick<CharacterTracker, 'current'>;
  readonly hangUp: Pick<HangUpWatch, 'assess' | 'threatened' | 'monsterNear'>;
  readonly realmMenu: Pick<RealmMenu, 'penalty' | 'noteCommand' | 'options' | 'awaitingChoice'>;
  readonly queue: Pick<CommandQueue, 'enqueue'>;
  readonly travel: Pick<
    Travel,
    'runFromPlayer' | 'escapeUnanswered' | 'landings' | 'hangingUp' | 'healingFirst'
  >;
  readonly client: Pick<TelnetClient, 'connected'>;
  readonly publisher: Pick<Publisher, 'state' | 'noteSafety'>;
  /** The ground: a player's blows reach this ahead of the session's gate. */
  readonly grounded: Pick<Grounded, 'down'>;
  /** Whether anybody is at the keyboard (todo 79). */
  readonly attendance: Pick<Attendance, 'away'>;
  /** The walk back for the kit, which the naked hang-up leaves to finish (todo 79). */
  readonly recoverGear: Pick<GearRecovery, 'busy' | 'deciding'>;
  /** A room that hurts every tick is as near as a monster (todo 20261103-0140-01). */
  readonly roomHazards: Pick<RoomHazards, 'hurtsHere'>;
}

/** What the session that built this answers for it. */
export interface SafetySession {
  /** The automation settings as last loaded. */
  config(): AutomationConfig;
  /** Hang up, and record who asked. See `SessionManager.disconnect`. */
  disconnect(by: ConnectionEnd): void;
  /** Whether the teleport is unanswered or about to go (`FleeGoto.due`), which the hang-up waits on. */
  teleportDue(state: CharacterState): boolean;
  notice: NoticeSink;
}

export class Safety implements SessionModule {
  private readonly tracker: SafetyParts['tracker'];
  private readonly hangUp: SafetyParts['hangUp'];
  private readonly realmMenu: SafetyParts['realmMenu'];
  private readonly queue: SafetyParts['queue'];
  private readonly travel: SafetyParts['travel'];
  private readonly client: SafetyParts['client'];
  private readonly publisher: SafetyParts['publisher'];
  private readonly grounded: SafetyParts['grounded'];
  private readonly attendance: SafetyParts['attendance'];
  private readonly recoverGear: SafetyParts['recoverGear'];
  private readonly roomHazards: SafetyParts['roomHazards'];
  /**
   * Gang alerts already sent, by attacker, so a fight producing a blow line
   * per round is one broadcast per attacker per five-minute window — the
   * server's own window, because that is the clock the alert is about.
   */
  private readonly pvpSaid = new Map<string, number>();
  /** When each attacker's held-back alert was last written down, with the switch off. */
  private readonly pvpRefused = new Map<string, number>();
  /** When each attacker the who list does not name was last said to start the PvP timer. */
  private readonly pvpUnlisted = new Map<string, number>();
  /** The last refusal reported, so it is said once rather than per status line. */
  private lastHangUpRefusal: string | null = null;
  /**
   * A run the hang-up waits on: when the wait began, and how many runs had
   * landed then, so its answer reads as landed or failed. `from` is the
   * landing a monster followed this run out of, or null. Null while none waits.
   */
  private runWaited: {
    readonly since: number;
    readonly landings: number;
    readonly from: Landing | null;
  } | null = null;
  /**
   * The run the hang-up waited on got out (`Landing`): the hang-up stays off
   * while nothing attacks, no monster is here and health holds (`RunLanding`).
   */
  private readonly gotOut = new RunLanding();
  /**
   * The monster a `hangup` row names that the switch left standing in the
   * room, by key, so the refusal is said once while it stays (818).
   */
  private stalkerSaid: string | null = null;
  /** The `hangup` row's occupant left standing in a protected room, by key, said once (todo 87). */
  private protectedSaid: string | null = null;
  /**
   * Why low health with no monster here did not hang up, as last said, so it
   * is said once a stretch and again when the room is first seen (todo 01).
   */
  private nothingHereSaid: string | null = null;
  /** Whether low health held for the player at the keyboard has been said this stretch (todo 79). */
  private attendedSaid = false;
  /** Whether the wait on the heal before the run has been said this hold (`HealFirst`). */
  private healWaitSaid = false;
  /**
   * When the hang-up began to wait on the teleport, or on the run ahead of it,
   * so the two together take `hangUp.afterRunSeconds`. `said` once the
   * teleport's wait has been.
   */
  private teleportWaited: { readonly since: number; said: boolean } | null = null;
  /** Poison or disease taking health, which low health hangs up beside as beside a monster. */
  private readonly sick = new SickHarm();
  /**
   * `retreat-then-hangup`: the attacker and when the latest blow stops
   * counting (`PVP_WINDOW_MS`), after which the hangup goes (todo 78). Null
   * while no player has attacked under that setting.
   */
  private pvpHangUp: { readonly attacker: string; readonly at: number } | null = null;

  constructor(
    parts: SafetyParts,
    private readonly session: SafetySession
  ) {
    this.tracker = parts.tracker;
    this.hangUp = parts.hangUp;
    this.realmMenu = parts.realmMenu;
    this.queue = parts.queue;
    this.travel = parts.travel;
    this.client = parts.client;
    this.publisher = parts.publisher;
    this.grounded = parts.grounded;
    this.attendance = parts.attendance;
    this.recoverGear = parts.recoverGear;
    this.roomHazards = parts.roomHazards;
  }

  private get automationConfig(): AutomationConfig {
    return this.session.config();
  }

  /** On connect and on leaving the realm: what was said was said to the character that was. */
  reset(): void {
    this.pvpSaid.clear();
    this.pvpRefused.clear();
    this.pvpUnlisted.clear();
    this.lastHangUpRefusal = null;
    this.stalkerSaid = null;
    this.protectedSaid = null;
    this.runWaited = null;
    this.gotOut.drop();
    this.nothingHereSaid = null;
    this.attendedSaid = false;
    this.healWaitSaid = false;
    this.teleportWaited = null;
    this.sick.reset();
    this.pvpHangUp = null;
  }

  /**
   * A player opened on this character — MegaMUD's NotifyGang moment, from the
   * evidence the client already reads: `<Name> moves to attack you!` and a
   * player's blow both put the attacker in `attackers` and start the
   * five-minute clock, and `HangUpWatch.observe` is the one place that
   * discriminates a player's blow from a monster's, so it is the one place
   * this is fired from.
   *
   * Both halves are off by default and both are said out loud when they act.
   * The broadcast rides the `combat` band — urgent, and still under the
   * escape: a message must never go out ahead of the way out. The retreat is
   * the pvp block's *own* trigger, whatever `retreat.enabled` says — a PvP
   * opener is not a health threshold — through the same emergency band,
   * coalesced with any other escape, under the same cooldown so a blow per
   * round is one move.
   */
  onPvpBlow(attacker: string, at: number, listed: boolean): void {
    const pvp = this.automationConfig.safety.pvp;
    const state = this.tracker.current;
    if (state.phase !== 'in-game') return;
    if (!listed) this.unlistedAttacker(attacker, at);
    if (!this.automationConfig.enabled) {
      // The blow is a fact the fight record keeps; what the switch holds back
      // is the alert and the run, and a refusal is written down like any other,
      // where the settings would have acted at all. Its clock is its own, so a
      // refusal recorded never stands in for the gang having been told.
      if (!pvp.notifyGang && pvp.action === 'none') return;
      if (!firstInWindow(this.pvpRefused, attacker, at)) return;
      this.publisher.noteSafety({
        at,
        action: 'pvp-alert',
        because: t('session.safety.whyPvp', { attacker }),
        acted: false,
        refused: t('session.safety.refusalSwitchedOff')
      });
      return;
    }

    if (pvp.notifyGang) {
      if (firstInWindow(this.pvpSaid, attacker, at)) {
        /*
         * Off a gang, `bg` has nobody to reach: the server refuses and a
         * record claiming the gang was told would be a claimed action that
         * did not happen. The roster carries this character's own gang on its
         * own `who` row; a row positively showing none is a refusal said out
         * loud and written down. **Unknown still sends** — no row, or a row
         * with nothing read yet, is nobody having said, and withholding a
         * safety broadcast on an unread fact costs more than one refused
         * command.
         */
        const own = state.name
          ? state.online.find((entry) => entry.name.toLowerCase() === state.name?.toLowerCase())
          : undefined;
        if (own !== undefined && (own.gang === null || own.gang.length === 0)) {
          this.session.notice(t('session.safety.pvpNoGang', { attacker }), GANG);
          this.publisher.noteSafety({
            at,
            action: 'pvp-alert',
            because: t('session.safety.whyPvp', { attacker }),
            acted: false,
            refused: t('session.safety.pvpNoGangReason')
          });
        } else {
          // Realm-facing words, composed here rather than in the dictionary:
          // this is a line spoken to the gang over the wire, not chrome copy.
          const parts = [`attacked by ${attacker}`];
          if (state.room.name) parts.push(`at ${state.room.name}`);
          const { hp, hpMax } = state.vitals;
          if (hp !== null) parts.push(hpMax !== null ? `[HP=${hp}/${hpMax}]` : `[HP=${hp}]`);
          this.session.notice(t('session.safety.pvpAlerted', { attacker }), GANG);
          this.publisher.noteSafety({
            at,
            action: 'pvp-alert',
            because: t('session.safety.whyPvp', { attacker }),
            acted: true
          });
          this.queue.enqueue({
            command: `bg ${parts.join(' ')}`,
            priority: 'combat',
            coalesceKey: 'pvp-gang-alert',
            reason: t('session.safety.pvpAlertReason', { attacker }),
            decision: GANG
          });
        }
      }
    }

    /*
     * Not from the ground (todo 760): a player finishing a kill goes on
     * hitting, and every step is refused (`MoveCommand`) — todo 20's
     * *Retreating … at -8%* by the PvP door. The gang alert above still goes:
     * `bg` is answered there, and it is how help is called.
     */
    const windowEnds = at + PVP_WINDOW_MS;
    if (pvp.action === 'retreat-then-hangup') this.hangUpAfterWindow(attacker, windowEnds);
    if (pvp.action !== 'none' && !this.grounded.down)
      this.travel.runFromPlayer(state, attacker, windowEnds);
  }

  /**
   * An attacker no listing names is counted as a player (todo 20261103-0930-01):
   * the PvP timer starts and the hang-up waits it out as it would for one.
   * Said and written down once per attacker per window, switch on or off,
   * since it is a reading and not a send.
   */
  private unlistedAttacker(attacker: string, at: number): void {
    if (!firstInWindow(this.pvpUnlisted, attacker, at)) return;
    const said = t('session.safety.pvpUnlisted', { attacker, minutes: PVP_WINDOW_MINUTES });
    this.session.notice(said, HANG_UP);
    this.publisher.noteSafety({
      at,
      action: 'pvp timer',
      because: t('session.safety.whyPvpUnlisted', { attacker }),
      acted: true
    });
  }

  /**
   * MegaMUD's Flee Then Hangup: the hangup waits until the attack no longer
   * counts, so it is never charged as PvP, and each later blow moves it on.
   * Said when it is first set.
   */
  private hangUpAfterWindow(attacker: string, at: number): void {
    const set = this.pvpHangUp;
    if (set !== null && set.at >= at) return;
    this.pvpHangUp = { attacker, at };
    if (set === null)
      this.session.notice(
        t('session.safety.pvpHangUpLater', {
          attacker,
          minutes: PVP_WINDOW_MINUTES
        }),
        'hang-up-pvp'
      );
  }

  /**
   * A `hangup` row's occupant in a room the realm data marks protected is no
   * reason: nobody can attack there (todo 87). Said once while it stands.
   * Only where the wire names a server built on GreaterMUD's source, which is
   * the only evidence that the mark refuses an attack; on MajorMUD or a realm
   * that has not said, the row still hangs up.
   */
  private unlessProtected(state: CharacterState, stalker: string | null): string | null {
    const honoured = state.realm === 'greatermud' || state.realm === 'paradigm';
    if (stalker === null || state.room.safe !== true || !honoured) {
      this.protectedSaid = null;
      return stalker;
    }
    const key = stalker.toLowerCase();
    if (key !== this.protectedSaid) {
      this.protectedSaid = key;
      const why = whyStalker(state, stalker);
      this.session.notice(t('session.safety.hangUpSafeRoom', { why }), HANG_UP);
      this.publisher.noteSafety({
        at: Date.now(),
        action: 'hang up',
        because: why,
        acted: false,
        refused: t('session.safety.safeRoomReason')
      });
    }
    return null;
  }

  /** A command answering the realm menu: what it said the realm chosen charges, said once. */
  noteRealmChoice(command: string): void {
    const answering = this.realmMenu.awaitingChoice;
    const chosen = this.realmMenu.noteCommand(command);
    const options = this.realmMenu.options;
    if (answering && options.length > 0) {
      this.session.notice(
        t('session.safety.realmOptions', { options: options.join(', ') }),
        'collect-lootbox'
      );
    }
    if (chosen === null) return;
    this.session.notice(
      chosen.percent > 0
        ? t('session.safety.realmCharges', { realm: chosen.realm, percent: chosen.percent })
        : t('session.safety.realmChargesNothing', { realm: chosen.realm }),
      'realm-penalty'
    );
  }

  /**
   * The panic button, and why it mostly refuses to be pressed.
   *
   * Every MegaMUD-era client offers "disconnect when health is low". On this
   * server family an unclean disconnect costs a percentage of **maximum** HP —
   * fatal at low health, and recorded as `DisconnectPenalty` — or drops random
   * items, where a player is fighting the character or fought it in the last
   * five minutes (`HangUpWatch`). See docs/greatermud/combat.md.
   *
   * So the default is off, and switched on the default is to refuse while the
   * client can see a reason. Refusing is *said out loud* rather than done
   * quietly: somebody who turned this on is relying on it, and a safety feature
   * that silently declines is worse than one that was never offered.
   */
  considerHangingUp(state: CharacterState): void {
    // The run's answer is read before anything returns early.
    this.settleTheRun(state);
    this.sick.note(state, this.hangUp.monsterNear(state, Date.now()));
    const safety = this.automationConfig.safety.hangUp;
    if (!this.mayAct(state)) return;
    /*
     * The PvP reaction's own hangup, past the window, under the realm's
     * penalty (todo 78), while the setting still says so. Refused, the other
     * reasons still have their say.
     */
    if (
      this.pvpHangUp !== null &&
      this.automationConfig.safety.pvp.action === 'retreat-then-hangup' &&
      Date.now() >= this.pvpHangUp.at &&
      this.hangUpOrRefuse(
        state,
        t('session.safety.whyPvpOver', { attacker: this.pvpHangUp.attacker }),
        'hang-up-pvp'
      )
    )
      return;
    /*
     * A monster whose row says to hang up on it (todo 818, MegaMUD's
     * *Hangup*) is a reason of its own, under the same switch and the same
     * penalty as the others. The switch off is said, once while it stands
     * here: the fork disconnected whatever the switch said.
     */
    const stalker = this.unlessProtected(
      state,
      stanceHere(state.room.occupants, this.automationConfig.combat.mobRules, 'hangup')
    );
    /*
     * Naked after a death with nobody at the keyboard, somewhere a monster or
     * a player would attack: MegaMUD's `HangupNaked`, under its own switch,
     * Auto-Hangup off included (todos 79, 118). Where a player makes the
     * hangup charged, it goes only while health covers the charge the realm
     * menu stated (`nakedPaysTheCharge`); a naked character has no items to lose.
     */
    if (safety.whenNaked && this.nakedAndAway(state)) {
      const why = t('session.safety.whyNaked');
      const charged = this.refusedHere(state) !== null;
      const paid = charged ? this.nakedPaysTheCharge(state, why) : null;
      if (paid === null) this.hangUpOrRefuse(state, why, 'hang-up-naked');
      else this.hangUpNow(why, paid, 'hang-up-naked');
      return;
    }
    if (!safety.enabled) {
      this.sayStalkerRefused(state, stalker);
      return;
    }

    const fraction = healthFraction(state);
    const hurt = fraction !== null && this.belowTheLine(fraction);
    const company = safety.onPlayerInRoom && playersHere(state).length > 0;
    if (!hurt && !company && stalker === null) {
      this.gotOut.drop();
      this.nothingHereSaid = null;
      this.attendedSaid = false;
      this.teleportWaited = null;
      return;
    }

    const why = hurt
      ? this.whyHurt(state, percentText(fraction))
      : company || stalker === null
        ? t('session.safety.whyCompany')
        : whyStalker(state, stalker);
    const healthAlone = hurt && !company && stalker === null;
    // Health alone is a reason only beside a monster, in a fight or in a room that hurts (todo 01).
    const nothingHere = healthAlone && this.nothingHere(state, why);
    if (!nothingHere) this.nothingHereSaid = null;
    /*
     * MegaMUD's HangupNotAfk off, for health alone: company and a `hangup` row
     * still go (todo 79). And the heal a run for health waits on, which a
     * player or a `hangup` row does not.
     */
    if (nothingHere || (healthAlone && (this.playerIsHere(why) || this.waitForTheHeal(why)))) {
      // Held for another reason: a later run or teleport is waited for from its own start.
      this.teleportWaited = null;
      return;
    }
    if (this.waitForTheRun(state, why)) return;
    if (this.waitForTheTeleport(state, why)) return;
    // Health alone: a player or a `hangup` row is a reason the run did not answer.
    if (!company && stalker === null && this.theRunGotOut(state, why)) return;
    this.hangUpOrRefuse(state, why, HANG_UP);
  }

  /**
   * Another player's `@hangup`, `@relog` or `@panic!`, granted and let through
   * (todo 118): the same hang-up, under the same charge refusals, as the
   * client's own. True when it hung up. `redials` is `@relog`, whose caller
   * dials back.
   */
  hangUpAsked(why: string, redials = false): boolean {
    const state = this.tracker.current;
    return this.mayAct(state) && this.hangUpOrRefuse(state, why, undefined, redials);
  }

  /** Hang up for `why`, or say once why a charge refuses it here. True when it hung up. */
  private hangUpOrRefuse(
    state: CharacterState,
    why: string,
    decision?: DecisionKind,
    redials = false
  ): boolean {
    const refusal = this.refusedHere(state);
    if (refusal !== null) {
      // Once per reason-set, not once per status line: at low health this runs
      // several times a second and a repeated warning is a warning nobody reads.
      const key = refusal.reasons.join('|');
      if (key !== this.lastHangUpRefusal) {
        this.lastHangUpRefusal = key;
        this.session.notice(
          t('session.safety.hangUpRefused', { why, reasons: refusal.reasons.join('; ') }),
          decision
        );
        this.publisher.noteSafety({
          at: Date.now(),
          action: 'hang up',
          because: why,
          acted: false,
          refused: refusal.reasons.join('; ')
        });
      }
      return false;
    }

    const menu = this.realmMenu.penalty;
    this.hangUpNow(
      why,
      this.penalised
        ? t('session.safety.hangingUpClean', { why })
        : menu !== null
          ? t('session.safety.hangingUpUncharged', { why, realm: menu.realm })
          : t('session.safety.hangingUpUnchargedSetting', { why }),
      decision,
      redials
    );
    return true;
  }

  /**
   * Hang up for `why`, saying `notice` and that the character stays offline:
   * only a lost connection is dialled again (`Reconnect`), so nothing brings
   * back a hangup the client chose but Connect or the `@relog` that asked for it.
   */
  private hangUpNow(why: string, notice: string, decision?: DecisionKind, redials = false): void {
    this.lastHangUpRefusal = null;
    this.session.notice(
      redials ? notice : t('session.safety.hangUpStaysOff', { notice }),
      decision
    );
    this.publisher.noteSafety({ at: Date.now(), action: 'hang up', because: why, acted: true });
    // Nothing carried to the next dial, and no relaunch dials either (`Travel.hangingUp`).
    if (!redials) this.travel.hangingUp(why);
    // Through the same path the player's own disconnect takes, so the phase,
    // the walker, the queue and the roster are all torn down identically —
    // said as the *client's* doing, because nobody pressed anything.
    this.session.disconnect('client');
  }

  /**
   * Naked after a death, nobody at the keyboard, and something here that
   * would attack (`HangUpWatch.threatened`: a fight, a monster that attacks
   * on sight or one it cannot place, a player's blow inside five minutes).
   * An unread pack is not naked.
   */
  private nakedAndAway(state: CharacterState): boolean {
    return (
      this.attendance.away &&
      nakedAfterDeath(state) === true &&
      // The walk back for the kit goes into the room that killed it (todo 79).
      !this.recoverGear.busy &&
      !this.recoverGear.deciding(state) &&
      this.hangUp.threatened(state, Date.now())
    );
  }

  /**
   * The notice for a naked hang-up in a charged realm whose menu stated the
   * charge, while health stays `hangUp.nakedMargin` of maximum above it; null
   * where the charge refuses it as any other hang-up. A setting saying the
   * realm charges names no figure, so it always refuses.
   */
  private nakedPaysTheCharge(state: CharacterState, why: string): string | null {
    const menu = this.realmMenu.penalty;
    if (menu === null || menu.percent <= 0) return null;
    const fraction = healthFraction(state);
    const margin = this.automationConfig.safety.hangUp.nakedMargin;
    if (fraction === null || fraction - menu.percent / 100 < margin) return null;
    return t('session.safety.hangingUpNakedCharged', {
      why,
      realm: menu.realm,
      percent: menu.percent,
      health: percentText(fraction)
    });
  }

  /**
   * Whether low health waits because somebody is at the keyboard, which
   * MegaMUD's `HangupNotAfk` off reads as playing by hand. Said once a
   * stretch; the next line after the away time hangs up.
   */
  private playerIsHere(why: string): boolean {
    if (this.attendance.away) return false;
    if (!this.attendedSaid) {
      this.attendedSaid = true;
      this.sayNotHangingUp(why, t('session.safety.hangUpAttended'));
    }
    return true;
  }

  /**
   * Whether the hang-up waits on the heal the run waits on (`HealFirst`), so
   * both decide on the health it leaves. Said and traced once a hold.
   */
  private waitForTheHeal(why: string): boolean {
    if (!this.travel.healingFirst()) {
      this.healWaitSaid = false;
      return false;
    }
    if (!this.healWaitSaid) {
      this.healWaitSaid = true;
      const refused = t('session.safety.hangUpAfterHeal', { why });
      this.session.notice(refused, HANG_UP);
      const at = Date.now();
      this.publisher.noteSafety({ at, action: 'hang up', because: why, acted: false, refused });
    }
    return true;
  }

  /**
   * Whether the hang-up waits for a run on the wire to land, at most
   * `hangUp.afterRunSeconds`. The run goes first and the hang-up decides on its
   * answer (`settleTheRun`): festus ran `ne` and hung up in the same
   * millisecond at 29%, with no chance to see whether the run got him out.
   * A run from a monster that walked in behind the last one says so.
   */
  private waitForTheRun(state: CharacterState, why: string): boolean {
    if (!this.travel.escapeUnanswered) return false;
    const now = Date.now();
    if (this.runWaited === null) {
      const from = this.landingRead(state) === 'followed' ? this.gotOut.landing : null;
      this.runWaited = { since: now, landings: this.travel.landings, from };
      this.teleportWaited ??= { since: now, said: false };
      const refused =
        from === null
          ? t('session.safety.hangUpAfterRun', { why })
          : t('session.safety.hangUpAfterFollowed', { why });
      this.session.notice(refused, HANG_UP);
      this.publisher.noteSafety({
        at: now,
        action: 'hang up',
        because: why,
        acted: false,
        refused
      });
    }
    return now - this.runWaited.since < this.automationConfig.safety.hangUp.afterRunSeconds * 1000;
  }

  /**
   * Whether the hang-up waits for the teleport, which goes on the same line
   * and at the same health: unanswered, or held behind a move (`FleeGoto.due`).
   * At most `hangUp.afterRunSeconds` counted from the run's wait where one
   * came first, so the hang-up is never later than the setting. A teleport
   * that lands leaves a room with no monster; one refused, or unanswered in
   * that time, leaves the hang-up to go. Rayzor's `break` and `sys go sil`
   * went out in the second the socket closed, and neither they nor the
   * `.@panic!` ahead of them reached the game (MajorBBS, 2026-12-28 07:01:56).
   */
  private waitForTheTeleport(state: CharacterState, why: string): boolean {
    if (!this.session.teleportDue(state)) {
      this.teleportWaited = null;
      return false;
    }
    const now = Date.now();
    const waited = (this.teleportWaited ??= { since: now, said: false });
    const left = this.automationConfig.safety.hangUp.afterRunSeconds * 1000 - (now - waited.since);
    if (left <= 0) return false;
    if (!waited.said) {
      waited.said = true;
      const seconds = Math.ceil(left / 1000);
      const refused = t('session.safety.hangUpAfterTeleport', { why, seconds });
      this.session.notice(refused, HANG_UP);
      this.publisher.noteSafety({
        at: now,
        action: 'hang up',
        because: why,
        acted: false,
        refused
      });
    }
    return true;
  }

  /** Why health is a reason: the share, and the poison or disease taking it where one is. */
  private whyHurt(state: CharacterState, percent: string): string {
    return this.sick.taking(state)
      ? t('session.safety.whyHealthSick', { percent })
      : t('session.safety.whyHealth', { percent });
  }

  /**
   * The answer to the run the hang-up waited on, once it has come: landed
   * keeps the health it landed at and whether a monster stood in the room
   * (`gotOut`); a refusal or no answer leaves the hang-up to go. An unknown
   * health is never a run that got out. A run from a monster that followed the
   * last one in keeps that landing's health where it was higher, so health
   * lost on the way is health lost since the run got out.
   */
  private settleTheRun(state: CharacterState): void {
    const waited = this.runWaited;
    if (waited === null || this.travel.escapeUnanswered) return;
    this.runWaited = null;
    if (this.travel.landings > waited.landings)
      this.gotOut.land(state, this.automationConfig.combat.mobRules, waited.from?.hp ?? null);
    else this.gotOut.drop();
  }

  /**
   * Whether the hang-up stays off because the run it waited on got out:
   * nothing attacks where it landed, no monster is in the room and health has
   * not fallen since. Said once. Otherwise the hang-up goes: the run was
   * caught, or a monster followed it in and no second run went on this line
   * (`waitForTheRun` is asked first).
   */
  private theRunGotOut(state: CharacterState, why: string): boolean {
    const read = this.landingRead(state);
    if (read === 'none') return false;
    if (read === 'clear') {
      if (this.gotOut.sayOnce()) this.sayNotHangingUp(why, t('session.safety.runGotOut'));
      return true;
    }
    this.gotOut.drop();
    this.session.notice(t('session.safety.hangUpRunCaught', { why }), HANG_UP);
    return false;
  }

  /**
   * What the next run is to make of the run the hang-up waited on, where the
   * hang-up would go now (`Travel.considerEscape`): `followed` lets it go at
   * once, and the hang-up waits on it; `caught`, or the hang-up already gone,
   * holds it back. Null leaves the run to its own rules.
   */
  afterRun(state: CharacterState): AfterRun | null {
    // Hung up: nothing runs on the lines still arriving while the link closes.
    if (this.publisher.state.phase === 'closing') return 'caught';
    const since = this.landingRead(state);
    if (since === 'none' || since === 'clear') return null;
    if (!this.mayAct(state) || !this.automationConfig.safety.hangUp.enabled) return null;
    // Low health waits for a player at the keyboard, so the run is not held for it (todo 79).
    if (!this.attendance.away) return null;
    const fraction = healthFraction(state);
    if (fraction === null || !this.belowTheLine(fraction)) return null;
    return this.refusedHere(state) === null ? since : null;
  }

  /** What has become of the run that got out, under this character's monster rows. */
  private landingRead(state: CharacterState): LandingRead {
    return this.gotOut.read(state, this.automationConfig.combat.mobRules);
  }

  /**
   * Why a hang-up here is refused, or null where it goes: refused only in a
   * charged realm while `HangUpWatch` sees a reason it would be charged.
   */
  private refusedHere(state: CharacterState): HangUpAssessment | null {
    if (!this.penalised) return null;
    const assessment = this.hangUp.assess(state, Date.now());
    return assessment.clean ? null : assessment;
  }

  /** Automation on, in the realm, and not already closing. */
  private mayAct(state: CharacterState): boolean {
    if (!this.automationConfig.enabled) return false;
    if (state.phase !== 'in-game' || !this.client.connected) return false;
    // Once: the lines already in the socket still arrive while it closes, and
    // each would hang up, and say so, again.
    return this.publisher.state.phase !== 'closing';
  }

  /** A share of health at or below the hang-up line. */
  private belowTheLine(fraction: number): boolean {
    return fraction <= this.automationConfig.safety.hangUp.belowHealth;
  }

  /** Whether a hang-up here is charged: the realm's own menu outranks every setting (`RealmMenu`). */
  private get penalised(): boolean {
    const menu = this.realmMenu.penalty;
    return menu !== null ? menu.percent > 0 : this.automationConfig.safety.hangUp.penalties;
  }

  /**
   * Whether low health stays put because nothing here could hit the
   * character: said once a stretch, and again once a room not yet seen since
   * connecting turns out empty.
   */
  private nothingHere(state: CharacterState, why: string): boolean {
    if (this.hangUp.monsterNear(state, Date.now())) return false;
    if (this.roomHazards.hurtsHere(state) !== null) return false;
    // Poison or disease a tick or two from the ground hurts as a room does (`SickHarm`).
    if (this.sick.taking(state)) return false;
    const refused =
      state.room.resolvedBy === 'remembered'
        ? t('session.safety.hangUpRoomUnseen')
        : t('session.safety.hangUpNoMonster');
    if (refused !== this.nothingHereSaid) {
      this.nothingHereSaid = refused;
      this.sayNotHangingUp(why, refused);
    }
    return true;
  }

  /** A hang-up that stays off for a reason that is not a charge: said and traced. */
  private sayNotHangingUp(why: string, refused: string): void {
    this.session.notice(t('session.safety.hangUpNotBut', { why, refused }), HANG_UP);
    this.publisher.noteSafety({
      at: Date.now(),
      action: 'hang up',
      because: why,
      acted: false,
      refused
    });
  }

  /**
   * A `hangup` row's monster standing here with the switch off: said and
   * recorded once while it stays, and forgotten when it goes.
   */
  private sayStalkerRefused(state: CharacterState, stalker: string | null): void {
    const key = stalker === null ? null : stalker.toLowerCase();
    if (key === this.stalkerSaid) return;
    this.stalkerSaid = key;
    if (stalker === null) return;
    const why = whyStalker(state, stalker);
    const reason = t('session.safety.hangUpOffReason');
    this.session.notice(t('session.safety.hangUpSwitchedOff', { why, reason }), HANG_UP);
    this.publisher.noteSafety({
      at: Date.now(),
      action: 'hang up',
      because: why,
      acted: false,
      refused: reason
    });
  }
}

/** Why a `hangup` row is a reason: a player's row is worded apart from a monster's (todo 87). */
function whyStalker(state: CharacterState, name: string): string {
  const player = state.room.occupants.some((who) => who.name === name && who.kind === 'player');
  return player
    ? t('session.safety.whyMarkedPlayer', { player: name })
    : t('session.safety.whyStalker', { mob: name });
}

/**
 * Once per attacker per PvP window: true, and the clock set, when nothing
 * was recorded for them inside it. The gang alert and the switched-off
 * refusal each keep their own map, so neither stands in for the other.
 */
function firstInWindow(clock: Map<string, number>, attacker: string, at: number): boolean {
  const key = attacker.toLowerCase();
  const last = clock.get(key);
  if (last !== undefined && at - last < PVP_WINDOW_MS) return false;
  clock.set(key, at);
  return true;
}
