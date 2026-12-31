/**
 * Asking the party for a light (the user, 2026-12-04). With a party, rooms
 * the server has not described for `tuning.light.expiresMs`, the time
 * `AutoLight`'s own `light` or cast is good for, have a member whose
 * `@version` named this client telepathed `@light`. The time runs across the
 * dark rooms a leader walks the character through (2026-12-11). One member at
 * a time, the next after `askPartyAgainMs`, each once until the character is
 * in another room. Nobody while a carried light would be lit, for one more
 * `expiresMs` in which it can be, and no member
 * whose own `@light` was heard in these rooms (2026-12-30). A telepath, since
 * a say breaks stealth. Under `movement.provideLight` and the master switch.
 * Composed by `Remotes`. `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { isBlinding, partyMembers, withAParty, type CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { carriedLights, lightChoiceAt, pastLighting } from '../../shared/light';
import { playerKey } from '../../shared/players';
import { roomAddress } from '../../shared/world';
import type { SessionModule } from './Module';

export interface LightAskEvents {
  /** `@light` to `who`; whether the queue took it. */
  ask(who: string): boolean;
  /** Whether `who` said with `@version` that they run this client. */
  runsThisClient(who: string): boolean;
  notice?: NoticeSink;
}

export const ASK_LIGHT: DecisionKind = 'party-ask-light';

/** One stretch of rooms too dark to see in, ended by a room the server describes. */
interface Stretch {
  since: number;
  askedAt: number | null;
  /** Who has been asked this round, by `playerKey`. */
  asked: Set<string>;
  /** The address of the room the round began in, or null for one the client has not placed. */
  askedFrom: string | null;
  /** Whether the round's one line about nobody left to ask has been said. */
  saidNobody: boolean;
  /** Members whose own `@light` was heard in these rooms, by `playerKey`: in the dark with no light. */
  inTheDarkToo: Set<string>;
  /** The carried light waited for, since when, and whether the wait was given up; said once each. */
  own: { item: string; since: number; gaveUp: boolean } | null;
}

export class LightAsk implements SessionModule {
  private stretch: Stretch | null = null;

  constructor(
    private config: AutomationConfig,
    private readonly events: LightAskEvents,
    private readonly now: () => number = () => Date.now()
  ) {}

  configure(config: AutomationConfig): void {
    this.config = config;
  }

  onCharacter(state: CharacterState): void {
    if (!this.inTheDark(state)) {
      this.stretch = null;
      return;
    }
    const now = this.now();
    const room = roomAddress(state.room);
    /*
     * The time runs from the first dark room, not from each one: Yang followed
     * Rayzor through sixteen dark rooms of the tomb in 25 s, about a second
     * in each, and a wait begun again in every room never ended.
     */
    this.stretch ??= {
      since: now,
      askedAt: null,
      asked: new Set(),
      askedFrom: room,
      saidNobody: false,
      inTheDarkToo: new Set(),
      own: null
    };
    const stretch = this.stretch;
    const { expiresMs, askPartyAgainMs } = tuning().light;
    if (now - stretch.since < expiresMs) return;
    if (stretch.askedAt !== null && now - stretch.askedAt < askPartyAgainMs) return;
    if (this.carriesItsOwn(state, stretch)) return;
    const running = company(state).filter((who) => this.events.runsThisClient(who));
    const ours = running.filter((who) => !stretch.inTheDarkToo.has(playerKey(who)));
    const everybodyAsked =
      ours.length > 0 && ours.every((who) => stretch.asked.has(playerKey(who)));
    // Still dark in another room: what the members carry or can cast may have changed, so the round begins again.
    if (everybodyAsked && stretch.askedFrom !== room) {
      stretch.asked.clear();
      stretch.saidNobody = false;
    }
    if (stretch.asked.size === 0) stretch.askedFrom = room;
    const next = ours.find((who) => !stretch.asked.has(playerKey(who)));
    if (next === undefined) {
      if (stretch.saidNobody) return;
      stretch.saidNobody = true;
      this.events.notice?.(nobodyLeft(running, ours), ASK_LIGHT);
      return;
    }
    if (!this.events.ask(next)) return;
    stretch.asked.add(playerKey(next));
    stretch.askedAt = now;
    this.events.notice?.(t('automation.light.askedParty', { who: next }), ASK_LIGHT);
  }

  /**
   * `@light` heard from a member while this character is in the dark as well:
   * a client asks only with no light of its own, so the member is not asked
   * back until a room is described. Yin and Yang asked each other in every
   * dark room, 463 times in five days, and no light was ever given (Paradigm,
   * 2026-12-27 to -31).
   */
  memberAsked(who: string): void {
    this.stretch?.inTheDarkToo.add(playerKey(who));
  }

  reset(): void {
    this.stretch = null;
  }

  /**
   * Whether a light this character carries would be lit for the room, so the
   * party is not asked: Yang asked Rayzor 346 times with 23 to 40 light balls
   * in its inventory (MajorBBS, 2026-12-24 to -31). Said once for each light
   * in the dark rooms, since `AutoLight` has had `expiresMs` to light it by now.
   */
  private carriesItsOwn(state: CharacterState, stretch: Stretch): boolean {
    const choice = lightChoiceAt(
      state.room.lightLevel,
      state.sight?.vision ?? 0,
      carriedLights(state.inventory.items),
      this.config.movement.lightDimRooms
    );
    if (choice.kind !== 'ready') return false;
    const item = choice.light.name;
    const now = this.now();
    if (stretch.own?.item !== item) {
      stretch.own = { item, since: now, gaveUp: false };
      this.events.notice?.(t('automation.light.askPartyOwnLight', { item }), ASK_LIGHT);
    }
    /*
     * `AutoLight` lights once a room, and not at all after the game refuses a
     * `light` until an inventory is read. A light that has had its time again
     * and left the rooms dark is not coming: the party is asked after all.
     */
    if (now - stretch.own.since < tuning().light.expiresMs) return true;
    if (!stretch.own.gaveUp) {
      stretch.own.gaveUp = true;
      this.events.notice?.(t('automation.light.askPartyOwnUnlit', { item }), ASK_LIGHT);
    }
    return false;
  }

  /** With a party, in a room the server will not describe and a light could still read. */
  private inTheDark(state: CharacterState): boolean {
    if (!this.config.enabled || !this.config.movement.provideLight) return false;
    if (state.phase !== 'in-game' || !isBlinding(state.room.light) || !withAParty(state))
      return false;
    // A member's light lets nobody blind see (globe of darkness, #16).
    if (state.afflictions.blind === 'yes') return false;
    const level = state.room.lightLevel;
    return level === undefined || !pastLighting(level, tuning().light.ignoreDarkerThan);
  }
}

/** The one line for nobody left to ask: `running` this client, `ours` those of them not in the dark too. */
function nobodyLeft(running: readonly string[], ours: readonly string[]): string {
  if (running.length === 0) return t('automation.light.askPartyNobody');
  if (ours.length === 0) {
    return t('automation.light.askPartyDarkToo', { who: running.join(', ') });
  }
  return t('automation.light.askPartyAllAsked', { who: ours.join(', ') });
}

/**
 * The leader this character follows and everybody joined, each once. The
 * leader is named apart because `You are now following` puts nobody on the
 * party list; a `par` listing does.
 */
function company(state: CharacterState): string[] {
  const leader = state.party.following;
  const members = partyMembers(state);
  if (leader === null || members.some((who) => playerKey(who) === playerKey(leader))) {
    return members;
  }
  return [leader, ...members];
}
