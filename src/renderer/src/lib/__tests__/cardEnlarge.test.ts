import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  describeEnlarged,
  enlargeCard,
  enlargedCard,
  reduceCard,
  sameCard,
  watchEnlarged
} from '../cardEnlarge';
import type { SessionId } from '@shared/ipc';

const festus = 'festus' as SessionId;
const yang = 'yang' as SessionId;

describe('the enlarged card', () => {
  const cardSettings = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('window', { mudengine: { cardSettings } });
  });

  afterEach(() => {
    reduceCard();
    cardSettings.mockClear();
    vi.unstubAllGlobals();
  });

  it('is none until a card is enlarged', () => {
    expect(enlargedCard()).toBeNull();
    expect(sameCard(enlargedCard(), { session: festus, id: 'map' })).toBe(false);
  });

  it('is the card enlarged, for its own character only', () => {
    enlargeCard({ session: festus, id: 'map' });
    expect(enlargedCard()).toEqual({ session: festus, id: 'map' });
    expect(sameCard(enlargedCard(), { session: festus, id: 'map' })).toBe(true);
    expect(sameCard(enlargedCard(), { session: yang, id: 'map' })).toBe(false);
    expect(sameCard(enlargedCard(), { session: festus, id: 'room' })).toBe(false);
  });

  it('records the card before it tells anyone', () => {
    const order: string[] = [];
    cardSettings.mockImplementation(() => order.push('recorded'));
    const stop = watchEnlarged(() => order.push('told'));
    enlargeCard({ session: festus, id: 'map' });
    stop();
    expect(cardSettings).toHaveBeenCalledWith(festus, 'map', describeEnlarged(true));
    expect(order).toEqual(['recorded', 'told']);
  });

  it('writes nothing for the card already enlarged', () => {
    enlargeCard({ session: festus, id: 'map' });
    cardSettings.mockClear();
    const told = vi.fn();
    const stop = watchEnlarged(told);
    enlargeCard({ session: festus, id: 'map' });
    stop();
    expect(cardSettings).not.toHaveBeenCalled();
    expect(told).not.toHaveBeenCalled();
  });

  it('puts the last one back when another is enlarged', () => {
    enlargeCard({ session: festus, id: 'map' });
    cardSettings.mockClear();
    enlargeCard({ session: yang, id: 'room' });
    expect(cardSettings.mock.calls).toEqual([
      [festus, 'map', describeEnlarged(false)],
      [yang, 'room', describeEnlarged(true)]
    ]);
    expect(enlargedCard()).toEqual({ session: yang, id: 'room' });
  });

  it('is put back by Escape, whichever card it is', () => {
    enlargeCard({ session: festus, id: 'map' });
    reduceCard();
    expect(enlargedCard()).toBeNull();
    expect(cardSettings).toHaveBeenLastCalledWith(festus, 'map', describeEnlarged(false));
  });

  // A card leaving the screen asks for itself; the positive control is that
  // the same ask for the enlarged card does put it back.
  it('is not put back by another card leaving the screen', () => {
    enlargeCard({ session: festus, id: 'map' });
    reduceCard({ session: festus, id: 'room' });
    reduceCard({ session: yang, id: 'map' });
    expect(enlargedCard()).toEqual({ session: festus, id: 'map' });
    reduceCard({ session: festus, id: 'map' });
    expect(enlargedCard()).toBeNull();
  });

  it('stops telling a watcher that left', () => {
    const told = vi.fn();
    watchEnlarged(told)();
    enlargeCard({ session: festus, id: 'map' });
    expect(told).not.toHaveBeenCalled();
    expect(enlargedCard()).not.toBeNull();
  });
});
