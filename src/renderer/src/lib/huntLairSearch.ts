/**
 * The Hunting card's search of every lair worth it for the best gear: main
 * runs it (`huntSearchAll`) and says how far it has got, and this holds how
 * it stands. Main has no ask that cancels a search and runs only the newest
 * search of a pool, so stopping one asks for an empty pool.
 */
import type { SearchState } from './huntPlanState';
import type { HuntFound, HuntMembers, HuntScope } from '@shared/huntPlan';
import type { IpcApi, SessionId } from '@shared/ipc';
import { errorMessage } from '@shared/values';

export type LairSearchApi = Pick<IpcApi, 'huntSearchAll' | 'onHuntSearch'>;

export class LairSearch {
  private gen = 0;
  private running: HuntMembers | null = null;
  private unlisten: (() => void) | null = null;

  /** @param changed Called each time the search's state moves. */
  constructor(
    private readonly api: LairSearchApi,
    private readonly session: SessionId,
    private readonly changed: (state: SearchState) => void
  ) {}

  /**
   * Searches `pool` and answers the finds, best first. Null where it found
   * nothing, failed, or was stopped or replaced, each of which is said
   * through `changed`; the caller says `found` once it has kept the finds.
   */
  async run(
    members: HuntMembers,
    pool: readonly string[],
    scope: HuntScope
  ): Promise<readonly HuntFound[] | null> {
    this.letGo();
    const gen = ++this.gen;
    this.running = members;
    this.changed({ state: 'running', done: 0, of: pool.length, lair: null });
    this.unlisten = this.api.onHuntSearch(({ session, payload }) => {
      if (session === this.session && gen === this.gen) {
        this.changed({ state: 'running', ...payload });
      }
    });
    let finals: readonly HuntFound[] | null = null;
    let failed = false;
    try {
      finals = await this.api.huntSearchAll(this.session, { members, pool, ...scope });
    } catch (error) {
      failed = true;
      console.error(`[hunt] the search of every lair: ${errorMessage(error)}`);
    }
    // Stopped, or replaced by a later search, which says how it stands itself.
    if (gen !== this.gen) return null;
    this.letGo();
    if (finals === null) {
      // Null with nothing thrown is main dropping it for another window's search.
      this.changed({ state: failed ? 'failed' : 'stopped' });
      return null;
    }
    if (finals.length === 0) {
      this.changed({ state: 'nothing' });
      return null;
    }
    return finals;
  }

  /** Stops the search under way, where there is one; `quiet` leaves the state to the caller. */
  stop(quiet = false): void {
    const members = this.running;
    if (members === null) return;
    this.gen += 1;
    this.letGo();
    if (!quiet) this.changed({ state: 'stopped' });
    void this.api
      .huntSearchAll(this.session, { members, pool: [], excluded: [], noLimited: false })
      .catch((error: unknown) =>
        console.error(`[hunt] stopping the search: ${errorMessage(error)}`)
      );
  }

  private letGo(): void {
    this.running = null;
    this.unlisten?.();
    this.unlisten = null;
  }
}
