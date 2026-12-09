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

/**
 * The game view's own window, one per client window. It follows the shown
 * character as the game view does, so its name has no character in it, and
 * no card's name can be it: a card's always has a colon after the prefix.
 */
export const GAME_WINDOW_NAME = `${CARD_WINDOW_PREFIX}game-view`;

/**
 * A piece of the game view's HUD in a window of its own, one per piece and
 * client window. No colon follows the prefix's part, so no card's name can be it.
 */
export function gamePieceWindowName(piece: string): string {
  return `${GAME_WINDOW_NAME}/${piece}`;
}

export function isCardWindowName(name: string): boolean {
  return name.startsWith(CARD_WINDOW_PREFIX);
}
