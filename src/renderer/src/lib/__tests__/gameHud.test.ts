import { describe, expect, it } from 'vitest';

import {
  gamePieceWindowName,
  GAME_WINDOW_NAME,
  cardWindowName,
  isCardWindowName
} from '@shared/cardWindow';
import { placedBox, readConsoleSpots } from '../gameDock';
import {
  describeShift,
  HUD_PIECES,
  hudLabel,
  keptInView,
  NO_SHIFT,
  readHudPlaces,
  withPlace
} from '../gameHud';

describe("the game view's moved pieces", () => {
  it('reads what it stored and drops anything else', () => {
    const stored = {
      pack: { shift: { dx: 12.4, dy: -30 }, outside: { x: 1930, y: 40, w: 420, h: 600 } },
      player: { shift: { dx: 5, dy: 0 }, outside: 'nowhere' },
      nonsense: { shift: { dx: 1, dy: 1 }, outside: null },
      party: { shift: { dx: 'far', dy: 0 }, outside: null }
    };
    expect(readHudPlaces(JSON.parse(JSON.stringify(stored)))).toEqual({
      pack: { shift: { dx: 12, dy: -30 }, outside: { x: 1930, y: 40, w: 420, h: 600 } },
      player: { shift: { dx: 5, dy: 0 }, outside: null }
    });
    expect(readHudPlaces('[]')).toEqual({});
    expect(readHudPlaces(null)).toEqual({});
  });

  it('forgets a piece back in its place and in the view', () => {
    const moved = withPlace({}, 'zoom', { shift: { dx: -40, dy: 10 }, outside: null });
    expect(moved).toEqual({ zoom: { shift: { dx: -40, dy: 10 }, outside: null } });
    expect(withPlace(moved, 'zoom', { shift: NO_SHIFT, outside: null })).toEqual({});
    // Out in its own window at its place in the view: kept, so it opens there again.
    const out = { shift: NO_SHIFT, outside: { x: 0, y: 0, w: 300, h: 200 } };
    expect(withPlace(moved, 'zoom', out)).toEqual({ zoom: out });
  });

  it('keeps part of a piece in the window however far it is dragged', () => {
    // A 300 by 100 piece whose own place is at 20,30 in a 1000 by 800 window.
    const drawn = { left: 20, top: 30, width: 300, height: 100 };
    const room = { width: 1000, height: 800, keep: 48 };
    expect(keptInView(drawn, NO_SHIFT, { dx: 100, dy: 50 }, room)).toEqual({
      dx: 100,
      dy: 50
    });
    const far = keptInView(drawn, NO_SHIFT, { dx: 5000, dy: -5000 }, room);
    expect(20 + far.dx).toBe(1000 - room.keep);
    expect(30 + far.dy + 100).toBe(room.keep);
    // Drawn where an earlier drag left it: the limit is from its own place.
    const moved = { ...drawn, left: 220 };
    expect(keptInView(moved, { dx: 200, dy: 0 }, { dx: 5000, dy: 0 }, room).dx).toBe(far.dx);
  });

  it('says where a piece went in the activity log', () => {
    expect(describeShift({ dx: 12, dy: -4 })).toBe('moved +12,-4 px from its place');
    expect(describeShift(NO_SHIFT)).toBe('back in its place');
  });

  it('names every piece and opens each in a window the desktop lets open', () => {
    const names = HUD_PIECES.map(gamePieceWindowName);
    expect(new Set(names).size).toBe(HUD_PIECES.length);
    for (const piece of HUD_PIECES) {
      expect(hudLabel(piece)).not.toBe('');
      expect(isCardWindowName(gamePieceWindowName(piece))).toBe(true);
    }
    // No card's window and not the game view's own.
    expect(names).not.toContain(GAME_WINDOW_NAME);
    expect(names).not.toContain(cardWindowName('game-view', 'pack'));
  });
});

describe("the game view's console moved by hand", () => {
  const box = { left: 1500, top: 860, width: 400, height: 190 };

  it('stands where it was dragged, whole in the window', () => {
    expect(placedBox(box, null, 1920, 1080)).toEqual(box);
    expect(placedBox(box, { left: 100, top: 200 }, 1920, 1080)).toEqual({
      ...box,
      left: 100,
      top: 200
    });
    expect(placedBox(box, { left: 1900, top: -50 }, 1920, 1080)).toEqual({
      ...box,
      left: 1520,
      top: 0
    });
  });

  it('reads its stored spots and drops anything else', () => {
    expect(
      readConsoleSpots({ open: { left: 10.6, top: 20 }, shut: { left: 'x', top: 0 } })
    ).toEqual({ open: { left: 11, top: 20 }, shut: null });
    expect(readConsoleSpots(7)).toEqual({ open: null, shut: null });
  });
});
