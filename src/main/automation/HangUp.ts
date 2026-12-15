import { t } from '../app/i18n';
import type { Block } from '../../shared/blocks';
import {
  anythingHere,
  fightIsRunning,
  standingOf,
  type CharacterState,
  type FightSigns,
  type RoomOccupant
} from '../../shared/character';
import { occupantAttacksOnSight } from '../../shared/mobRules';
import { keptByParts } from '../../shared/keptByParts';
import { mobKey } from '../../shared/world';
import type { SessionModule } from './Module';

/**
 * Whether pulling the plug would be charged, and why.
 *
 * The classic MegaMUD panic button is "hang up when health is low", and on this
 * server family a charged hangup can kill. It costs `PVPHangHPHit` percent of
 * *maximum* HP (`DeathManager.KilledByType.DisconnectPenalty` when that kills),
 * else random items (`Player.Disconnects`, `Player.cs:2975-3024`), and only
 * where the realm allows PvP. See docs/greatermud/combat.md.
 *
 * `ClearToHangWithoutPenalty` (`Player.cs:2905-2968`) charges for PvP alone, behind
 * `PenalizeHangInPlayerCombat` (`true`, `GMUDServer.cs:121`):
 *
 * | Condition | Visible? |
 * |---|---|
 * | Your target is a player, or a player here has you as target (not in a protected room or a Colliseum) | yes, once the roster says who is a player; a Colliseum, no |
 * | A player attacked you in the last 5 minutes, in any room | yes, same |
 * | You attacked a player in the last 5 minutes | yes, same |
 *
 * Its monster case is behind `PenalizeHangInMobCombat`, `false` at
 * `GMUDServer.cs:120` and assigned nowhere, so a monster never makes a hangup
 * charged (todo 131, reversing 2026-08-29). This is a reading of the server
 * source, not a capture; Paradigm is a fork, and the day the wire shows a
 * hangup charged with no player near, the wire wins. Whether staying is
 * dangerous is a separate question (`threatened`, `monsterNear`).
 */
/** The facts `assess` words, and `clean` only counts. */
interface HangUpFindings {
  /**
   * Who this character is fighting, or who is fighting it, here now, where
   * that may be a player: `sure` for a listed player, false for a name the
   * room does not list as a monster (unknown is never the reassuring answer).
   */
  pvpNow: { name: string; sure: boolean } | null;
  pvp: { name: string | null; minutes: number; clearInMs: number } | null;
}

export interface HangUpAssessment {
  /** True when no reason to expect a penalty was found. Never "safe". */
  clean: boolean;
  /** Each reason, in the words a person would use. */
  reasons: string[];
  /** Milliseconds until the PvP window lapses, or null if nothing is waiting. */
  clearInMs: number | null;
}

/**
 * The PvP window, from `ClearToHangWithoutPenalty`: five minutes since the last
 * blow either way.
 *
 * The number is the server's, so it is named rather than tuned. It is the part
 * of this nothing on screen shows — combat has ended, the room is empty, and a
 * hangup is still penalised.
 */
export const PVP_WINDOW_MS = 5 * 60 * 1000;

/** The same window in whole minutes, as a notice says it. */
export const PVP_WINDOW_MINUTES = Math.ceil(PVP_WINDOW_MS / 60_000);

/**
 * How recently a monster must have swung for it to count as still fighting
 * the character: a hang-up beside it, a naked one, a rest or a blessing.
 *
 * `ShouldMobAttackTarget` is server-side state a client cannot read, so this
 * approximates it from the last blow. Deliberately generous: a rest or a
 * blessing held a few seconds too long costs less than one sent into a fight.
 */
export const MOB_ENGAGED_MS = 12 * 1000;

export interface HangUpEvents {
  /**
   * Something that is not a known monster opened on, or landed a blow on,
   * *this* character: the moment the five-minute window starts from the
   * victim's side. Deliberately not fired when this character is the
   * aggressor: the reaction this feeds is "tell the gang I am being
   * attacked", and a character's own attack is not that. `listed` is true
   * for a player the roster, the party or the room's listing names, false for
   * a name nothing has placed, which counts because unknown is the unsafe
   * answer (todo 20261103-0930-01). Fired once per evidencing line; whoever
   * reacts rate-limits.
   */
  pvpBlow?(attacker: string, at: number, listed: boolean): void;
}

export class HangUpWatch implements SessionModule {
  /** Last time a player hit this character, or this character hit a player. */
  private lastPvpAt: number | null = null;
  /** Last time a mob hit or swung at this character. */
  private lastMobBlowAt: number | null = null;
  /** When each monster the room lists last hit or swung at this character, by `mobKey`. */
  private readonly swings = new Map<string, number>();
  /** The last such blow from something the room did not list: it may be anything here. */
  private unplacedBlowAt: number | null = null;
  /** Last time something not a player took health off this character with a damage line. */
  private lastMobHitAt: number | null = null;
  /** Who, for the reason line. */
  private lastPvpWith: string | null = null;

  constructor(private readonly events: HangUpEvents = {}) {}

  /** A new connection is a new character-in-the-realm; nothing carries over. */
  reset(): void {
    this.lastPvpAt = null;
    this.forgetBlows();
    this.lastPvpWith = null;
  }

  /** No monster's blow is remembered: a new connection, or the temple a death moved the character to. */
  private forgetBlows(): void {
    this.lastMobBlowAt = null;
    this.lastMobHitAt = null;
    this.swings.clear();
    this.unplacedBlowAt = null;
  }

  /**
   * A monster's blow, kept against the monster the room lists for it. The
   * tracker has already put a vouched attacker in the room (`blowOnMe`), so a
   * name the room does not hold is one nothing placed.
   */
  private swung(block: Block, state: CharacterState, attacker = block.groups['attacker']): void {
    this.lastMobBlowAt = block.at;
    for (const [name, at] of this.swings) if (!within(at, block.at)) this.swings.delete(name);
    const key = attacker === undefined ? null : mobKey(attacker);
    if (key !== null && state.room.occupants.some((who) => isMonsterNamed(who, key))) {
      this.swings.set(key, block.at);
    } else {
      this.unplacedBlowAt = block.at;
    }
  }

  /**
   * Reads one block for evidence, against the state it left: a blow puts a
   * named or vouched attacker in the room, classified by the roster and the
   * realm's monster table (`FightTracker.blowOnMe`); a name guessed by grammar
   * that nothing knows stays out of the room and so reads as unknown.
   *
   * Whether the attacker is a *player* is the whole difference between "a
   * monster hit me" and "the five-minute PvP window just started". A monster
   * the room lists is a monster; a player the roster, party or listing names
   * is a player; anything else is unknown and counts as a player, since a
   * player missing from the `who` list is the case that matters (todo
   * 20261103-0930-01). A line the realm composes with no name in it (`Acid
   * burns you`) names no attacker at all (`Classifier.namesNobody`).
   */
  observe(block: Block, state: CharacterState): void {
    switch (block.type) {
      // `The <mob> ... you` — the article is what distinguishes a monster's
      // blow from a player's in this server's phrasing.
      case 'mob-hits':
        this.swung(block, state);
        this.hitBy(state, block.at);
        return;
      case 'mob-misses':
        this.swung(block, state);
        return;

      // The monster that landed the killing blow is not in the temple the death
      // moves the character to. A player's window stays: the server charges it.
      case 'user-dies':
        this.forgetBlows();
        return;

      /*
       * `<Name> moves to attack you!` — the round *before* the first blow.
       * The window opens on the attack, not on the damage: the server's own
       * test is who is targeting whom.
       */
      case 'player-attacks':
      case 'user-hits': {
        const attacker = block.groups['attacker'];
        const target = block.groups['target'];
        // Somebody hit *this* character. Anything but a known monster starts the
        // window; an unknown one may be a monster too, so it threatens as one.
        if (target !== undefined && /^you$/i.test(target)) {
          const kind = attacker === undefined ? 'mob' : kindOf(state, attacker);
          if (attacker !== undefined && kind !== 'mob') {
            this.lastPvpAt = block.at;
            this.lastPvpWith = attacker;
            this.events.pvpBlow?.(attacker, block.at, kind === 'player');
          }
          if (kind === 'player') return;
          this.swung(block, state, attacker);
          this.hitBy(state, block.at);
          return;
        }
        // This character hit somebody. Hitting a player starts it too — the
        // server penalises the aggressor exactly as it penalises the victim.
        // Only `You` is this character: the catch-all blow frame also reads a
        // monster's blow on a party member, `The tall salamander skewers
        // Brakkle for 6 damage!`, and that opened the window and refused
        // Rayzor's hang-up at 30% health (2026-11-12).
        if (
          attacker !== undefined &&
          /^you$/i.test(attacker) &&
          target !== undefined &&
          kindOf(state, target) === 'player'
        ) {
          this.lastPvpAt = block.at;
          this.lastPvpWith = target ?? null;
        }
        return;
      }

      default:
        return;
    }
  }

  /**
   * What would charge a hangup, unworded.
   *
   * One set of tests for both readers below: the guard field asks on every
   * status line and needs a boolean, the settings path asks on a click and
   * needs the sentences. Wording the reasons per line for a boolean was 4%
   * of the parse path (2026-09-11).
   */
  private findings(state: CharacterState, now: number): HangUpFindings {
    let pvp: HangUpFindings['pvp'] = null;
    if (this.lastPvpAt !== null) {
      const since = now - this.lastPvpAt;
      if (since < PVP_WINDOW_MS) {
        pvp = {
          name: this.lastPvpWith,
          minutes: Math.ceil((PVP_WINDOW_MS - since) / 60000),
          clearInMs: PVP_WINDOW_MS - since
        };
      }
    }
    return { pvpNow: playerFighting(state), pvp };
  }

  /**
   * Whether anything here could be what low health is a reason to hang up on
   * (todo 01): a fight running, a monster's blow inside `MOB_ENGAGED_MS`, or
   * something standing in the room that is not a player. In an empty room
   * nothing can hit the character, so a hang-up there only loses the session.
   * A passive monster counts, as a shopkeeper would. On a reconnect the room
   * arrives with the first look, and a monster walking in puts it here on the
   * next line. A capitalised stranger the client cannot place counts: it may
   * be a named monster.
   */
  monsterNear(state: CharacterState, now: number): boolean {
    return (
      this.monsterSwung(now) ||
      fightIsRunning(state) ||
      state.room.occupants.some((who) => who.kind !== 'player')
    );
  }

  /**
   * Whether something here would attack the character: a fight, a monster's
   * recent blow, a monster that attacks on sight or that the realm data
   * cannot place (unknown is never the reassuring answer), or a hangup the
   * realm would charge for. What a naked character's hang-up asks: whether
   * staying is dangerous, which a monster decides though it charges nothing.
   */
  threatened(state: CharacterState, now: number): boolean {
    if (state.inCombat || this.monsterSwung(now) || !this.clean(state, now)) return true;
    const standing = standingOf(state);
    return state.room.occupants.some(
      (who) => who.kind === 'mob' && occupantAttacksOnSight(who, standing) !== false
    );
  }

  /**
   * A line with a damage number on this character from anything not a player
   * (`The <mob> <hits> you for N damage!`, `Acid sears you for 1 damage!`),
   * with a monster here or a fight running as it landed, inside
   * `MOB_ENGAGED_MS`, wherever that monster is now. A miss is not one: the
   * realm's room message (`The river bashes you up against some rocks!`) reads
   * as a miss, and a room spell's `Fire burns you for 8 damage!` comes with no
   * monster here.
   */
  monsterHit(now: number): boolean {
    return within(this.lastMobHitAt, now);
  }

  /** A monster hit or swung at this character inside `MOB_ENGAGED_MS`. */
  monsterSwung(now: number): boolean {
    return within(this.lastMobBlowAt, now);
  }

  /**
   * Whether a monster that hit or swung at this character inside
   * `MOB_ENGAGED_MS` is still in the room: what `FightSigns.monsterSwung`
   * asks. A blow from something the room did not list counts while anything
   * here is not a player. Any monster here used to count, and Yang's `rest`
   * went out 12s after every kill beside a kobold slave that never swung
   * (OCI, 2026-11-27).
   */
  swungHere(state: CharacterState, now: number): boolean {
    if (within(this.unplacedBlowAt, now) && anythingHere(state)) return true;
    return state.room.occupants.some(
      (who) => who.kind !== 'player' && within(this.swings.get(mobKey(who.name)) ?? null, now)
    );
  }

  /** A damage line on this character from no player: a monster's only with one here or a fight on. */
  private hitBy(state: CharacterState, at: number): void {
    if (anythingHere(state) || fightIsRunning(state)) this.lastMobHitAt = at;
  }

  /** Whether no reason to expect a charge was found. Never "safe". */
  clean(state: CharacterState, now: number): boolean {
    const found = this.findings(state, now);
    return found.pvpNow === null && found.pvp === null;
  }

  /** Every reason found that a hangup would be charged, in words, or none. */
  assess(state: CharacterState, now: number): HangUpAssessment {
    const found = this.findings(state, now);
    const reasons: string[] = [];
    if (found.pvpNow !== null) {
      reasons.push(
        found.pvpNow.sure
          ? t('automation.hangUp.reasonPvpNow', { name: found.pvpNow.name })
          : t('automation.hangUp.reasonPvpUnplaced', { name: found.pvpNow.name })
      );
    }
    if (found.pvp !== null) {
      reasons.push(
        found.pvp.name !== null
          ? t('automation.hangUp.reasonPvpNamed', {
              name: found.pvp.name,
              minutes: found.pvp.minutes
            })
          : t('automation.hangUp.reasonPvpUnnamed', { minutes: found.pvp.minutes })
      );
    }
    return { clean: reasons.length === 0, reasons, clearInMs: found.pvp?.clearInMs ?? null };
  }
}

/** The fight signs a session hands its modules: this watch's swings and auto-combat's quarry. */
export function fightSigns(
  watch: Pick<HangUpWatch, 'swungHere'>,
  quarry: FightSigns['quarry']
): FightSigns {
  return { monsterSwung: (now, state) => watch.swungHere(state, now), quarry };
}

/** Whether a blow at `at` is inside `MOB_ENGAGED_MS` of `now`. */
function within(at: number | null, now: number): boolean {
  return at !== null && now - at < MOB_ENGAGED_MS;
}

/** Whether this is something in the room that is not a player and answers to `key` (`mobKey`). */
function isMonsterNamed(who: RoomOccupant, key: string): boolean {
  return who.kind !== 'player' && mobKey(who.name) === key;
}

/**
 * What a name in a blow is, as the client knows it: a player where the roster,
 * the party or the room's listing says so, a monster where the listing does
 * (the realm's table placed it), else unknown.
 */
function kindOf(state: CharacterState, name: string): RoomOccupant['kind'] {
  const key = mobKey(name);
  const named = (entry: { name: string }): boolean => mobKey(entry.name) === key;
  if (rosterKeys(state.online).has(key) || state.party.members.some(named)) return 'player';
  return state.room.occupants.find(named)?.kind ?? 'unknown';
}

/**
 * The roster's names as `mobKey` spells them, kept by the roster: every name
 * in the fight was compared with every player in the realm on each update,
 * 6% of what a line cost in a fight (Festus's 96 minutes, 2026-12-14). One
 * roster for each character the client runs.
 */
const rosterKeys = keptByParts(
  16,
  (online: CharacterState['online']): ReadonlySet<string> =>
    new Set(online.map((entry) => mobKey(entry.name)))
);

/**
 * Who in the fight may be a player, by the name the fight holds, or null: a
 * player first, else a name the room does not list as a monster (an
 * `unknown` occupant, or one not listed at all). The server does not charge
 * for it in a protected room (`Room.safe`); a Colliseum is not in the realm
 * data, so it counts.
 */
function playerFighting(state: CharacterState): HangUpFindings['pvpNow'] {
  if (state.room.safe === true) return null;
  const fighting = [state.combat.target, ...state.combat.attackers].filter(
    (name): name is string => name !== null
  );
  const player = fighting.find((name) => kindOf(state, name) === 'player');
  if (player !== undefined) return { name: player, sure: true };
  const doubt = fighting.find((name) => kindOf(state, name) !== 'mob');
  return doubt === undefined ? null : { name: doubt, sure: false };
}

/**
 * Occupants of the room who are known to be players.
 *
 * Known, not guessed — but the knowing now happens where the room is parsed
 * rather than here. `RoomOccupant.kind` is settled by the realm roster, by the
 * annotations the listing hangs off a player's name (`*`, `(Hidden)`) and by
 * the realm's monster table, in that order; a capitalised stranger nothing has
 * placed stays `unknown` and is **not** counted. So this still under-reports
 * rather than crying wolf, and it no longer misses somebody the server itself
 * marked as attackable.
 */
export function playersHere(state: CharacterState): string[] {
  return state.room.occupants.filter((who) => who.kind === 'player').map((who) => who.name);
}
