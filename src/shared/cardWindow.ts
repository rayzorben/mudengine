/**
 * The name a card's own window is opened under. The renderer opens a blank
 * window by this name and draws the card in it; the desktop host lets a
 * window open only when its name says it is one of these.
 */
import type { SessionId } from './ipc';

const CARD_WINDOW_PREFIX = 'mudengine-card:';

/** One name per character and card, so asking again finds the window that is open. */
export function cardWindowName(session: SessionId, card: string): string {
  return `${CARD_WINDOW_PREFIX}${session}:${card}`;
}

export function isCardWindowName(name: string): boolean {
  return name.startsWith(CARD_WINDOW_PREFIX);
}
