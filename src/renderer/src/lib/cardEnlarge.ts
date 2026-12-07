/**
 * Which card is drawn large over the window, if any. One at a time for the
 * whole window, whichever character it belongs to, and never stored: a launch
 * starts with none. The card stays where the layout has it, so putting it
 * back changes nothing the layout keeps. See `mudengine-ui` ›
 * `parts/cards.md`, *A card can be drawn large over the window*.
 */
import type { CardId } from './cards';
import type { SessionId } from '@shared/ipc';

export interface EnlargedCard {
  session: SessionId;
  id: CardId;
}

let enlarged: EnlargedCard | null = null;
const watchers = new Set<() => void>();

/** Whether two readings name the same card of the same character, or neither names one. */
export function sameCard(one: EnlargedCard | null, other: EnlargedCard | null): boolean {
  return one?.session === other?.session && one?.id === other?.id;
}

/** Recorded before it is drawn, as every change to a card is. */
function put(next: EnlargedCard | null): void {
  if (sameCard(enlarged, next)) return;
  if (enlarged)
    window.mudengine.cardSettings(enlarged.session, enlarged.id, describeEnlarged(false));
  if (next) window.mudengine.cardSettings(next.session, next.id, describeEnlarged(true));
  enlarged = next;
  for (const watcher of [...watchers]) watcher();
}

/** What the activity log says of a card drawn large, and of one put back. */
export function describeEnlarged(on: boolean): string {
  return on ? 'enlarged: over the window' : 'enlarged: back in its place';
}

export function enlargedCard(): EnlargedCard | null {
  return enlarged;
}

export function watchEnlarged(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}

/** Draw a card large. The one that was large goes back to its place. */
export function enlargeCard(card: EnlargedCard): void {
  put(card);
}

/**
 * Put the enlarged card back in its place. Given a card, only when that is
 * the one enlarged, so a card leaving the screen does not put another back.
 */
export function reduceCard(card?: EnlargedCard): void {
  if (card && !sameCard(enlarged, card)) return;
  put(null);
}
