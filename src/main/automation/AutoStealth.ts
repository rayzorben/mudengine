/**
 * Getting back into the shadows between fights, so the next one opens from
 * them, and, with Auto-Sneak on Move, before whatever move comes next: the
 * standing-still half of stealth the walker's `sn` before a step never had.
 *
 * A backstab is worth about four ordinary swings (measured 2026-09-12; see
 * `mudengine-automation` § *The opener is re-armed between fights*), and the
 * server grants it in two places only: `sn` and `hide`, both refused while a
 * monster is in the room. A hunting character sneaks in, backstabs once, and
 * then stands in a lair that keeps making monsters, in plain sight, because
 * nothing ever asked for the shadows back.
 *
 * `hide` while standing still: it rolls the whole Stealth figure against 150,
 * uncapped and uncrowded (`HideCommand.cs:46`). `sn` while a lap or a route
 * has the character: the step ahead is what the sneak is for, and the walker
 * asks again before it (`sneakFirst`). Neither receipt is trusted: the state
 * goes to `unknown` on the send, where the opener is spent and the cost of a
 * failed roll is one downgraded swing.
 */
import type { CommandQueue } from './CommandQueue';
import { cannotSneakHere } from './Walker';
import { SNEAK_KEY } from './walk/Sneak';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import {
  fightIsRunning,
  noStealth,
  type CharacterState,
  type FightSigns
} from '../../shared/character';
import { commandOf } from '../../shared/commands';
import type { CombatConfig, MovementConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import type { SessionModule } from './Module';
import { MonstersFollowing } from './MonstersFollowing';

export interface StealthEvents {
  notice?: NoticeSink;
  /** Whether an escape is in flight; nothing hides on the way out of a room. */
  escaping?(): boolean;
  /**
   * Whether a lap is running or a route is walking. Between steps the answer
   * is `sn`, because the step ahead is what the stealth is for.
   */
  moving?(): boolean;
  /** Whether a move is outstanding: the room's list is the room being left. */
  moveInFlight?(): boolean;
  /**
   * Whether the server has refused the opener this session — for this
   * character or for the weapon in hand (`AutoCombat.openerRefused`). A hide
   * for a backstab the server will not perform is a wasted command.
   */
  openerRefused?(): boolean;
  /**
   * Whether this character's class carries `ShadowHome` on the loaded realm —
   * `restsInTheShadows` (`src/shared/abilities.ts`), which reads the realm's
   * own `Classes.Abil-n` and requires the GreaterMUD family.
   *
   * With it, `hide` and `sneak` do not clear `Resting` (`HideCommand.cs:20`,
   * `SneakCommand.cs:28`) and `rest` does not break stealth
   * (`RestCommand.cs:31`), so the two do not undo each other in either
   * direction and a resting character may be asked for the shadows.
   */
  restsHidden?(): boolean;
  /** Whether sneaking is given up while the pack holds a heavy Stealth loss (`SneakGiveUp`). */
  sneakGivenUp?(state: CharacterState): boolean;
  /** Whether auto-combat is switched on for this session (`SessionSwitches`). */
  combatOn(): boolean;
  /** Whether a monster here swung at this character lately, so it follows the character out. */
  signs?: Pick<FightSigns, 'monsterSwung'>;
}

/** What decides whether to ask: the opener's settings and Auto-Sneak on Move. */
export interface StealthSettings {
  combat: CombatConfig;
  movement: Pick<MovementConfig, 'sneak'>;
}

/** Past this the move roll gains nothing (`Exits.cs:149` clamps at 100). */
const WALKING_STEALTH_CEILING = 100;

const HIDE_SNEAK: DecisionKind = 'hide-sneak';

export class AutoStealth implements SessionModule {
  /** When the shadows were last asked for, so a failed roll retries at a stated rate. */
  private askedAt = 0;
  /** The arrival that ask was made in (`Room.arrival`); the floor holds within it only. */
  private askedArrival: number | null = null;
  /** Whether *Stealth 0* has been said this session. */
  private saidNoSkill = false;
  /** Whether the Stealth ceiling has been said this session. */
  private saidCeiling = false;
  /** Whether monsters from the room behind are about to be listed here. */
  private readonly following: MonstersFollowing;

  constructor(
    private config: StealthSettings,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly events: StealthEvents,
    private readonly now: () => number = () => Date.now()
  ) {
    const swung = (state: CharacterState, at: number): boolean =>
      events.signs?.monsterSwung(at, state) === true;
    this.following = new MonstersFollowing(swung, events.notice);
  }

  configure(config: StealthSettings, enabled: boolean): void {
    this.config = config;
    this.enabled = enabled;
  }

  reset(): void {
    this.askedAt = 0;
    this.askedArrival = null;
    this.saidCeiling = false;
    this.following.reset();
  }

  /** Whether an `sn` now is refused for the monsters following in from the last room (`MonstersFollowing`). */
  monstersFollowing(state: CharacterState): boolean {
    return this.following.expected(state, this.now());
  }

  /** Every state change: is the character standing seen in an empty room? */
  onCharacter(state: CharacterState): void {
    if (state.phase !== 'in-game') return;
    this.following.note(state, this.now());
    const { combat, movement } = this.config;
    const opener = combat.opener.trim();
    // The command table's own reading: `bs` is `BackStab`, and nothing else is.
    const backstabber = commandOf(opener) === 'BackStab';
    if (backstabber) this.sayCeiling(state);
    if (!this.enabled) return;
    /*
     * A fight breaks the shadows, so the first state after it needs them at
     * once: an ask sent just before the fight must not hold the floor against
     * the one the kill calls for (Brakkle, 2026-11-26).
     */
    if (fightIsRunning(state)) this.askedAt = 0;
    const moving = this.events.moving?.() === true;
    // The auto-combat switch governs the opener. While moving, it hides for
    // the next step whatever the switch says.
    const forOpener =
      combat.hideForOpener &&
      backstabber &&
      (this.events.combatOn() || moving) &&
      this.events.openerRefused?.() !== true;
    /*
     * Auto-Sneak on Move asks for the next move, whoever makes it: the
     * player's key, the walk, or the leader's, which walks a follower through
     * the same exit roll as its own (`Exits.cs:225`), so a follower has to be
     * sneaking before the leader steps (the user, 2026-11-02).
     */
    const forMove = movement.sneak;
    if (!forOpener && !forMove) return;
    if (state.stealth !== 'seen') return;
    if (this.events.escaping?.() === true) return;
    if (this.events.moveInFlight?.() === true) return;
    /*
     * The sheet's `Stealth:` figure is the roll for both commands
     * (`SneakCommand.cs`, `HideCommand.cs`); zero or below never passes (todo 104).
     * Said once, and an unread sheet never refuses.
     */
    if (noStealth(state.progress)) {
      if (!this.saidNoSkill) {
        this.saidNoSkill = true;
        const said = forOpener
          ? t('automation.stealth.noSkill')
          : t('automation.stealth.noSkillMove');
        this.events.notice?.(said, HIDE_SNEAK);
      }
      return;
    }
    /*
     * The server's own precondition, transcribed: both commands sit inside
     * `CurrentTarget == null && Room.Mobs.Count == 0`, so a monster here or a
     * fight running means a refusal, out of the budget the fight is fought
     * from. So does a monster printed walking in behind the room block.
     */
    if (cannotSneakHere(state) || this.monstersFollowing(state)) return;
    /*
     * Both commands clear `Resting` (`HideCommand.cs:20`, `SneakCommand.cs:28`)
     * — unless the class carries `ShadowHome`, which exempts it. Standing a
     * hurt character up to hide it is the wrong trade, so without the ability
     * this waits and the rest ending re-asks.
     *
     * With it, resting is not a reason to wait: the character stays seated and
     * gains the shadows, which is the whole of the hide-rest-backstab loop the
     * ability exists for (todo 17). Read from the realm's own class row, never
     * from a class name, and false on any realm but GreaterMUD's engine.
     */
    if (state.vitals.resting && this.events.restsHidden?.() !== true) return;
    // Both end a meditation whatever the class (`HideCommand.cs:24`, `SneakCommand.cs:32`).
    if (state.vitals.meditating) return;
    /*
     * A backstabber standing on its own hides, the better roll (`sayCeiling`),
     * and its own move asks for `sn` first (`moveSneaks.ts`). One following a
     * leader sneaks, since the leader's step can come at any moment.
     */
    const following = state.party.following !== null;
    const sneaks = moving || (forMove && (!forOpener || following));
    // A heavy Stealth loss in the pack and the tries spent: said by `SneakGiveUp`.
    if (sneaks && this.events.sneakGivenUp?.(state) === true) return;
    /*
     * The floor spaces retries within one room. A move that prints no
     * `Sneaking...` leaves the character seen in the new room, and the leader
     * can step again within a second, so that `sn` goes at once: floored,
     * Cretin following Festus sneaked every fourth or fifth room (2026-11-27).
     * A walk asks before each of its own steps (`sneakFirst`).
     */
    const newRoom = sneaks && !moving && this.askedArrival !== state.room.arrival;
    const now = this.now();
    if (!newRoom && now - this.askedAt < tuning().stealth.askEveryMs) return;
    this.askedAt = now;
    this.askedArrival = state.room.arrival;
    const { expiresMs } = tuning().stealth;
    if (sneaks) {
      // The walker's own key and band, so its `sn` before the step and this
      // one are one command.
      this.queue.enqueue({
        command: 'sn',
        priority: 'movement',
        coalesceKey: SNEAK_KEY,
        expiresAt: now + expiresMs,
        reason: forOpener
          ? t('automation.stealth.reasonSneak', { verb: opener })
          : t('automation.stealth.reasonSneakMove'),
        decision: HIDE_SNEAK
      });
      return;
    }
    // At the step's own band: below it, the lap's next step was always sent first.
    this.queue.enqueue({
      command: 'hide',
      priority: 'movement',
      coalesceKey: 'hide',
      expiresAt: now + expiresMs,
      reason: t('automation.stealth.reasonHide', { verb: opener }),
      decision: HIDE_SNEAK
    });
  }

  /**
   * Realm arithmetic the player cannot see: a move rolls Stealth clamped to
   * 100 (`Exits.cs:149`) and `sn` clamps to 95 (`SneakCommand.cs:63`), while
   * `hide` rolls the whole figure against 150 (`HideCommand.cs:46`). A
   * character past 100 gains nothing more from it walking and keeps gaining
   * standing still. Said once a session, to a backstabber only.
   */
  private sayCeiling(state: CharacterState): void {
    if (this.saidCeiling) return;
    const skill = state.progress.stealthSkill;
    if (skill === null || skill <= WALKING_STEALTH_CEILING) return;
    this.saidCeiling = true;
    this.events.notice?.(
      t('automation.stealth.ceiling', { skill, ceiling: WALKING_STEALTH_CEILING }),
      HIDE_SNEAK
    );
  }
}
