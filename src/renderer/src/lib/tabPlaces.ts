/**
 * Where a character's tab is drawn from, for the keys on it (`TabPlaceKeys`)
 * and the main window's away tabs (`AwayTabs`): a tab of its own, a console
 * beside another one in this window, or a window of its own.
 *
 * Read from `ProfileSummary.ownWindow`, which main sets from the workspace,
 * and the window's own panes. See `mudengine-session` › *Ownership is not
 * attachment*.
 */
import type { ProfileSummary, SessionId, SessionSummary } from '@shared/ipc';

export type TabPlace = 'tab' | 'beside' | 'ownWindow';

/** Where `id` is: its own window first, then a pane beside another, else a plain tab. */
export function placeOf(
  id: SessionId,
  panes: readonly SessionId[],
  profiles: readonly ProfileSummary[]
): TabPlace {
  if (profiles.some((profile) => profile.id === id && profile.ownWindow)) return 'ownWindow';
  return panes.length > 1 && panes.includes(id) ? 'beside' : 'tab';
}

/**
 * The characters in a window of their own, as the main window lists them.
 *
 * Only the main window lists them, and the main window is the one holding a
 * tab that is not in a window of its own: popping out refuses a window's last
 * character, so a pop-out holds only characters in their own window.
 */
export function awayFrom(
  sessions: readonly SessionSummary[],
  profiles: readonly ProfileSummary[]
): ProfileSummary[] {
  const own = new Set(profiles.filter((profile) => profile.ownWindow).map((each) => each.id));
  const main = sessions.some((session) => !own.has(session.id));
  if (!main) return [];
  const here = new Set(sessions.map((session) => session.id));
  return profiles.filter((profile) => profile.ownWindow && !here.has(profile.id));
}
