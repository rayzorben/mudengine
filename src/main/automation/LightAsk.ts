/**
 * Asking the party for a light (the user, 2026-12-04). With a party, a room
 * the server has not described for `tuning.light.expiresMs`, the time
 * `AutoLight`'s own `light` or cast is good for, has a member whose `@version`
 * named this client telepathed `@light`. One member at a time, the next after
 * `askPartyAgainMs`, each once per stay in the room. A telepath, since a say
 * breaks stealth (`Remotes.askForHeal`). Under `movement.provideLight` and
 * the master switch. Composed by `Remotes`, which sends for it.
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { isBlinding, partyMembers, withAParty, type CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { pastLighting } from '../../shared/light';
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

/** One stay in a room too dark to see in. */
interface Stay {
  /** The room's address, or null for one the client has not placed. */
  room: string | null;
  since: number;
  askedAt: number | null;
  /** Who has been asked, by `playerKey`. */
  asked: Set<string>;
  /** Whether the stay's one line about nobody left to ask has been said. */
  saidNobody: boolean;
}

export class LightAsk implements SessionModule {
  private stay: Stay | null = null;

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
      this.stay = null;
      return;
    }
    const now = this.now();
    const room = roomAddress(state.room);
    if (this.stay === null || this.stay.room !== room) {
      this.stay = { room, since: now, askedAt: null, asked: new Set(), saidNobody: false };
    }
    const stay = this.stay;
    const { expiresMs, askPartyAgainMs } = tuning().light;
    if (now - stay.since < expiresMs) return;
    if (stay.askedAt !== null && now - stay.askedAt < askPartyAgainMs) return;
    const ours = company(state).filter((who) => this.events.runsThisClient(who));
    const next = ours.find((who) => !stay.asked.has(playerKey(who)));
    if (next === undefined) {
      if (stay.saidNobody) return;
      stay.saidNobody = true;
      const said =
        ours.length === 0
          ? t('automation.light.askPartyNobody')
          : t('automation.light.askPartyAllAsked', { who: ours.join(', ') });
      this.events.notice?.(said, ASK_LIGHT);
      return;
    }
    if (!this.events.ask(next)) return;
    stay.asked.add(playerKey(next));
    stay.askedAt = now;
    this.events.notice?.(t('automation.light.askedParty', { who: next }), ASK_LIGHT);
  }

  reset(): void {
    this.stay = null;
  }

  /** With a party, in a room the server will not describe and a light could still read. */
  private inTheDark(state: CharacterState): boolean {
    if (!this.config.enabled || !this.config.movement.provideLight) return false;
    if (state.phase !== 'in-game' || !isBlinding(state.room.light) || !withAParty(state))
      return false;
    const level = state.room.lightLevel;
    return level === undefined || !pastLighting(level, tuning().light.ignoreDarkerThan);
  }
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
