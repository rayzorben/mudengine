/**
 * Always Update for a party follower (Ray, 2026-12-09). The character tells
 * the client whom it follows, so a downloaded build waits for that leader
 * (`PartyUpdate.following`). While one waits it telepaths a leader whose
 * `@version` named this client `@update-available <build>` at once, and again
 * at the first state past `tuning.remotes.updateAvailableEveryMs`, under the
 * master switch. The leader's `@update` uses the build and restarts the
 * client; from anybody else it is said and nothing happens. Composed by
 * `Remotes`, which sends for it. `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { follows, type CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import type { PartyUpdate, PartyUpdateRefusal } from '../../shared/partyUpdate';
import { playerKey } from '../../shared/players';
import type { SessionModule } from './Module';

export interface LeaderUpdateWaitEvents {
  /** The client's update as this party sees it; null before the updater is built. */
  partyUpdate(): PartyUpdate | null;
  /** `@update-available <build>` to the leader; whether the queue took it. */
  tell(leader: string, build: string): boolean;
  /** Whether `who` said with `@version` that they run this client: MegaMUD cannot read it. */
  runsThisClient(who: string): boolean;
  notice?: NoticeSink;
}

export const PARTY_UPDATE: DecisionKind = 'party-update';

export class LeaderUpdateWait implements SessionModule {
  /** The leader last handed to the port, or undefined when nothing has been handed yet. */
  private reported: string | null | undefined = undefined;
  /** The last `@update-available`: to whom, about which build, and when. */
  private told: { leader: string; build: string; at: number } | null = null;
  /** The leader said once to have no client that reads `@update-available`, by `playerKey`. */
  private untold: string | null = null;

  constructor(
    private config: AutomationConfig,
    private readonly events: LeaderUpdateWaitEvents,
    private readonly now: () => number = () => Date.now()
  ) {}

  configure(config: AutomationConfig): void {
    this.config = config;
  }

  onCharacter(state: CharacterState): void {
    const leader = state.party.following;
    this.report(leader);
    if (leader === null) {
      this.told = null;
      return;
    }
    const build = this.events.partyUpdate()?.waiting() ?? null;
    if (build === null || !this.config.enabled || !this.config.remotes.enabled) return;
    if (!this.events.runsThisClient(leader)) {
      if (this.untold === playerKey(leader)) return;
      this.untold = playerKey(leader);
      this.events.notice?.(t('automation.remotes.updateAvailableUntold', { leader }), PARTY_UPDATE);
      return;
    }
    const now = this.now();
    const told = this.told;
    const again = tuning().remotes.updateAvailableEveryMs;
    const same = told !== null && playerKey(told.leader) === playerKey(leader);
    if (same && told.build === build && now - told.at < again) return;
    if (!this.events.tell(leader, build)) return;
    this.told = { leader, build, at: now };
    this.events.notice?.(
      t('automation.remotes.updateAvailableTold', { leader, build }),
      PARTY_UPDATE
    );
  }

  /** `@update` from `from`, past the grant: the build is used only on the followed leader's word. */
  leaderSaid(from: string, state: CharacterState): void {
    if (!follows(state, from)) {
      this.events.notice?.(t('automation.remotes.updateNotLeader', { from }), PARTY_UPDATE);
      return;
    }
    const port = this.events.partyUpdate();
    const refusal = port === null ? NOT_UPDATING : port.updateNow(from);
    // Null: the client is restarting, and the update log and activity record say so.
    if (refusal !== null) this.events.notice?.(refusalSaid(refusal, from), PARTY_UPDATE);
  }

  reset(): void {
    this.report(null);
    this.told = null;
    this.untold = null;
  }

  dispose(): void {
    this.report(null);
  }

  /** Hands the port a changed leader; a port not built yet is handed it at the next state. */
  private report(leader: string | null): void {
    if (this.reported === leader) return;
    const port = this.events.partyUpdate();
    if (port === null) return;
    port.following(leader);
    this.reported = leader;
  }
}

const NOT_UPDATING: PartyUpdateRefusal = { why: 'not-updating' };

function refusalSaid(refusal: PartyUpdateRefusal, from: string): string {
  switch (refusal.why) {
    case 'not-updating':
      return t('automation.remotes.updateRefusedNotUpdating', { from });
    case 'always-off':
      return t('automation.remotes.updateRefusedAlwaysOff', { from });
    case 'nothing-waiting':
      return t('automation.remotes.updateRefusedNothingWaiting', { from });
    case 'other-leaders':
      return t('automation.remotes.updateRefusedOtherLeaders', {
        from,
        leaders: refusal.leaders.join(', ')
      });
    default: {
      const never: never = refusal;
      return never;
    }
  }
}
