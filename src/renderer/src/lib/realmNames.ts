/**
 * Which realms' names the window has asked for, so each is asked once.
 *
 * A realm's list is about 120 KB and every character on the realm reads the
 * same one. Asked per character on every roster push, seven characters made
 * 35 requests in a new window's first seconds (`logs/web.log`, 2026-12-06).
 * See `mudengine-ui` › *A launch restores the shown console first*.
 */
import type { SessionId, SessionSummary } from '@shared/ipc';

/** What says which realm a character is on. */
export type OnRealm = Pick<SessionSummary, 'id' | 'server' | 'remote'>;

/**
 * The realm a character's names belong to. A character another player shares
 * is on that player's client's realm, which the roster does not say is the
 * one of the same name here, so it keeps a list of its own.
 */
export function realmKey(entry: OnRealm): string {
  return entry.remote === null ? `realm:${entry.server}` : `session:${entry.id}`;
}

/** One realm to ask for, and the character to ask it through. */
export interface NamesAsk {
  key: string;
  session: SessionId;
}

export class RealmNameAsks {
  private readonly asked = new Set<string>();
  /** Realms whose ask failed, each asked again when the roster next moves. */
  private readonly refused = new Set<string>();

  /**
   * The realms to ask for now, each marked asked: one per realm not asked
   * yet, through its first character that has attached. A realm none of whose
   * characters has attached waits, so the list never goes ahead of the shown
   * console's attach.
   */
  due(sessions: readonly OnRealm[], attached: (session: SessionId) => boolean): NamesAsk[] {
    const asks: NamesAsk[] = [];
    for (const entry of sessions) {
      const key = realmKey(entry);
      if (this.asked.has(key) || !attached(entry.id)) continue;
      this.asked.add(key);
      asks.push({ key, session: entry.id });
    }
    return asks;
  }

  /**
   * The ask was not answered. The realm is asked for again once the roster
   * moves and no sooner: the views move on every status line, and an ask
   * that keeps failing would be made again on each.
   */
  failed(key: string): void {
    this.refused.add(key);
  }

  /** The roster was pushed anew: a realm whose ask failed may be asked for again. */
  rosterMoved(): void {
    for (const key of this.refused) this.asked.delete(key);
    this.refused.clear();
  }
}
