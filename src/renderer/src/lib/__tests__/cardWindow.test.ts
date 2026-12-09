import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  describeOutside,
  leftTheWindow,
  MIN_CARD_WINDOW,
  openCardWindow,
  readScreenBox,
  screenBox,
  windowFeatures
} from '../cardWindow';
import { cardWindowName, GAME_WINDOW_NAME, isCardWindowName } from '@shared/cardWindow';

describe("where a card's own window stands", () => {
  it('is whole px, and never smaller than a heading and a row', () => {
    expect(screenBox({ x: 2100.4, y: -79.6, w: 12, h: 30.2 })).toEqual({
      x: 2100,
      y: -80,
      w: MIN_CARD_WINDOW.w,
      h: MIN_CARD_WINDOW.h
    });
  });

  // A monitor left of or above the main one has negative coordinates.
  it('keeps a place left of or above the main monitor', () => {
    expect(screenBox({ x: -1900, y: -300, w: 640, h: 400 })).toEqual({
      x: -1900,
      y: -300,
      w: 640,
      h: 400
    });
  });

  it('is read back from what was stored', () => {
    expect(readScreenBox({ x: 10, y: 20, w: 640, h: 400 })).toEqual({
      x: 10,
      y: 20,
      w: 640,
      h: 400
    });
  });

  it.each([null, 'box', 7, {}, { x: 1, y: 2, w: 3 }, { x: '1', y: 2, w: 300, h: 300 }])(
    'reads %j as no window',
    (value) => {
      expect(readScreenBox(value)).toBeNull();
    }
  );

  it('reads a box with a figure that is not a number as no window', () => {
    expect(readScreenBox({ x: Number.NaN, y: 2, w: 300, h: 300 })).toBeNull();
    expect(readScreenBox({ x: 1, y: Number.POSITIVE_INFINITY, w: 300, h: 300 })).toBeNull();
  });

  it('asks the browser for a window at that place and size', () => {
    expect(windowFeatures({ x: -1900, y: 40, w: 640, h: 400 })).toBe(
      'popup=yes,left=-1900,top=40,width=640,height=400'
    );
  });
});

describe('a card let go past the edge of the window', () => {
  const viewport = { width: 1536, height: 918 };

  it.each([
    [-1, 400],
    [1536, 400],
    [700, -20],
    [700, 918],
    [3000, 2000]
  ])('is outside at %i,%i', (x, y) => {
    expect(leftTheWindow(x, y, viewport)).toBe(true);
  });

  it.each([
    [0, 0],
    [1535, 917],
    [700, 400]
  ])('is still inside at %i,%i', (x, y) => {
    expect(leftTheWindow(x, y, viewport)).toBe(false);
  });
});

describe('what the activity log says of it', () => {
  it('says where the window opened, and that it closed', () => {
    expect(describeOutside({ x: 2100, y: 80, w: 640, h: 400 })).toBe(
      'own window: 640x400 at 2100,80'
    );
    expect(describeOutside('closed')).toBe('own window: closed');
  });

  it('says a window the browser refused apart from one the player closed', () => {
    expect(describeOutside('refused')).not.toBe(describeOutside('closed'));
    expect(describeOutside('refused')).toContain('refused');
    expect(describeOutside('refused', 'classic view')).toBe(
      'own window: the browser refused it, classic view'
    );
  });
});

/*
 * The window itself, against a stand-in for the browser: the suite has no DOM.
 * Each case opens under a name of its own, since the windows this window has
 * open are kept for the life of the module.
 */
describe("opening, taking again and closing a card's own window", () => {
  interface FakeView {
    closed: boolean;
    screenX: number;
    screenY: number;
    innerWidth: number;
    innerHeight: number;
    drawn: Array<{ className: string }>;
    fire(type: string): void;
    close(): void;
  }

  function fakeView(): FakeView & Record<string, unknown> {
    const listeners = new Map<string, Set<() => void>>();
    const drawn: Array<{ className: string }> = [];
    const view = {
      closed: false,
      screenX: 100,
      screenY: 50,
      innerWidth: 640,
      innerHeight: 400,
      drawn,
      addEventListener: (type: string, heard: () => void) => {
        listeners.set(type, (listeners.get(type) ?? new Set()).add(heard));
      },
      removeEventListener: (type: string, heard: () => void) => {
        listeners.get(type)?.delete(heard);
      },
      fire: (type: string) => {
        for (const heard of [...(listeners.get(type) ?? [])]) heard();
      },
      close: () => {
        view.closed = true;
      },
      document: {
        head: { replaceChildren: () => undefined, querySelectorAll: () => [] },
        body: {
          replaceChildren: () => undefined,
          appendChild: (node: { className: string }) => drawn.push(node)
        },
        documentElement: { attributes: [] },
        createElement: () => {
          const node = { className: '', remove: () => drawn.splice(drawn.indexOf(node), 1) };
          return node;
        }
      }
    };
    return view;
  }

  /** This window, with `open` answering each view in turn, or null once they run out. */
  function browser(views: FakeView[]): { opened: string[][]; main: FakeView } {
    const opened: string[][] = [];
    const main = fakeView();
    vi.stubGlobal('window', {
      ...main,
      setTimeout: (run: () => void) => setTimeout(run, 0),
      open: (url: string, name: string, features: string) => {
        opened.push([url, name, features]);
        return views.shift() ?? null;
      }
    });
    vi.stubGlobal('document', main['document']);
    vi.stubGlobal(
      'MutationObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      }
    );
    return { opened, main };
  }

  const box = { x: 2100, y: 80, w: 640, h: 400 };
  const quiet = { moved: () => undefined, closed: () => undefined };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks for a blank window by name at the box, and draws into it', () => {
    const view = fakeView();
    const { opened } = browser([view]);
    const handle = openCardWindow('card:asks', box, quiet);
    expect(opened).toEqual([['', 'card:asks', windowFeatures(box)]]);
    expect(handle?.root.className).toContain('card-window');
    expect(view.drawn).toHaveLength(1);
  });

  it('answers null when the browser refuses the window', () => {
    browser([]);
    expect(openCardWindow('card:refused', box, quiet)).toBeNull();
  });

  // A change of the shown character: one place gives the card up, another takes it.
  it('keeps the window open when it is given up and taken again before the next task', () => {
    const view = fakeView();
    const { opened } = browser([view]);
    openCardWindow('card:retaken', box, quiet)?.release();
    const again = openCardWindow('card:retaken', box, quiet);
    vi.runAllTimers();
    expect(view.closed).toBe(false);
    expect(opened).toHaveLength(1);
    expect(view.drawn).toEqual([again?.root]);
  });

  it('closes the window at the next task when nothing takes it again', () => {
    const view = fakeView();
    browser([view]);
    openCardWindow('card:given-up', box, quiet)?.release();
    expect(view.closed).toBe(false);
    vi.runAllTimers();
    expect(view.closed).toBe(true);
  });

  it('says so when the player closes the window, and only then', () => {
    const view = fakeView();
    browser([view]);
    let closed = 0;
    const handle = openCardWindow('card:closed', box, { ...quiet, closed: () => (closed += 1) });
    view.fire('pagehide');
    expect(closed).toBe(1);
    // Given up after that, there is no window left to close or to speak for.
    handle?.release();
    vi.runAllTimers();
    view.fire('pagehide');
    expect(closed).toBe(1);
  });

  it('closes every card window with this window, and keeps each in the arrangement', () => {
    const view = fakeView();
    const { main } = browser([view]);
    let closed = 0;
    openCardWindow('card:unloading', box, { ...quiet, closed: () => (closed += 1) });
    main.fire('pagehide');
    expect(view.closed).toBe(true);
    view.fire('pagehide');
    expect(closed).toBe(0);
  });

  it('reads the box back when the window is sized or takes the keyboard', () => {
    const view = fakeView();
    browser([view]);
    const moves: unknown[] = [];
    openCardWindow('card:moved', box, { ...quiet, moved: (at) => moves.push(at) });
    view.fire('focus');
    expect(moves).toEqual([]);
    view.screenX = -1800;
    view.innerHeight = 500;
    view.fire('blur');
    view.fire('resize');
    expect(moves).toEqual([{ x: -1800, y: 50, w: 640, h: 500 }]);
  });
});

describe("a card window's name", () => {
  it('is one per character and card, and known as a card window', () => {
    const name = cardWindowName('festus', 'map');
    expect(name).not.toBe(cardWindowName('festus', 'talk'));
    expect(name).not.toBe(cardWindowName('soul', 'map'));
    expect(isCardWindowName(name)).toBe(true);
  });

  it('lets the game view open its own window, under a name no card can have', () => {
    expect(isCardWindowName(GAME_WINDOW_NAME)).toBe(true);
    expect(GAME_WINDOW_NAME).not.toBe(cardWindowName('game-view', ''));
    expect(GAME_WINDOW_NAME).not.toBe(cardWindowName('', 'game-view'));
  });

  it('is not the name of anything else a page might open', () => {
    expect(isCardWindowName('')).toBe(false);
    expect(isCardWindowName('_blank')).toBe(false);
  });
});
