/**
 * Always Update for a party follower (Ray, 2026-12-09): while any character
 * on this client follows a leader, a downloaded build waits for that leader's
 * `@update` instead of being chosen for the next start, and the leader's
 * `@update` chooses it and restarts the client now, unless another character
 * here follows a different leader, whose word it waits for. Each character reports
 * whom it follows through its own `PartyUpdate` (`for`). Composed by
 * `updates.ts`. `mudengine-automation` › parts/remotes.md.
 */
import type { PartyUpdate, PartyUpdateRefusal } from '../../shared/partyUpdate';
import { playerKey } from '../../shared/players';
import type { UpdatesConfig } from '../../shared/updateConfig';
import type { Updater } from './Updater';

export interface PartyUpdatesDeps {
  /** Null where this host does not update itself. Read at the call: it is built after this. */
  updater(): Pick<Updater, 'state' | 'choose' | 'restartNow' | 'reconsider'> | null;
  settings(): UpdatesConfig;
  /** Into the update log and every open character's activity record. */
  record(text: string): void;
}

export class PartyUpdates {
  /** The leader each character follows, by session id. */
  private readonly leaders = new Map<string, string>();

  constructor(private readonly deps: PartyUpdatesDeps) {}

  /** Whether any character follows a leader, so Always Update waits for `@update`. */
  held(): boolean {
    return this.leaders.size > 0;
  }

  /** The port one character's remotes use. */
  for(id: string): PartyUpdate {
    return {
      following: (leader) => this.following(id, leader),
      waiting: () => this.waiting(),
      updateNow: (from) => this.updateNow(from)
    };
  }

  private following(id: string, leader: string | null): void {
    const was = this.held();
    if (leader === null) this.leaders.delete(id);
    else this.leaders.set(id, leader);
    if (was !== this.held()) this.deps.updater()?.reconsider();
  }

  private waiting(): string | null {
    const offered = this.deps.updater()?.state().offered ?? null;
    if (!this.deps.settings().always || offered === null || offered.needsInstaller) return null;
    return `${offered.version} ${offered.commit.slice(0, 8)}`;
  }

  private updateNow(from: string): PartyUpdateRefusal | null {
    const updater = this.deps.updater();
    if (updater === null) {
      this.deps.record(`refused: @update from ${from}, and this client does not update itself`);
      return { why: 'not-updating' };
    }
    if (!this.deps.settings().always) {
      this.deps.record(`refused: @update from ${from}, and updates.always is off`);
      return { why: 'always-off' };
    }
    const build = this.waiting();
    if (build === null) {
      this.deps.record(`refused: @update from ${from}, and no downloaded build waits`);
      return { why: 'nothing-waiting' };
    }
    // A restart hangs up every character: one following somebody else waits for their word.
    const byKey = new Map([...this.leaders.values()].map((leader) => [playerKey(leader), leader]));
    byKey.delete(playerKey(from));
    const others = [...byKey.values()];
    if (others.length > 0) {
      this.deps.record(
        `refused: @update from ${from}, and other characters follow ${others.join(', ')}`
      );
      return { why: 'other-leaders', leaders: others };
    }
    this.deps.record(`@update from ${from}: build ${build} is used and the client restarts`);
    updater.choose(true);
    updater.restartNow();
    return null;
  }
}
