/**
 * The chrome every card wears — close, the header grip, the corner grip,
 * roll, pin, solidity and its settings — cached per card so its identity holds
 * across renders, and the handles a put-away card's row carries.
 *
 * Out of `App` (todo 733). The closures read the layout and the gestures
 * through refs, so a cached handle never acts on a stale layout. See
 * `mudengine-ui` › *The window redraws what changed*.
 */
import { useCallback, useRef } from 'react';

import type { CardChrome } from '../components/BentoCard';
import type { CardDrag } from './useCardDrag';
import { useEnlargedCard, useReducedOnSwitch } from './useCardEnlarge';
import { floatSizeOf } from './useCardLayout';
import { enlargeCard, reduceCard, sameCard } from '../lib/cardEnlarge';
import { centredOnThisWindow, windowSizeFor } from '../lib/cardWindow';
import {
  isConsoleCard,
  isFixedCard,
  type CardId,
  type CardLayoutApi,
  type CardSettings,
  type FloatState
} from '../lib/cards';
import type { Theme } from '@shared/themes';

/** What a pinned float's chrome reads and writes of its own character's layout. */
type PinnedLayout = Pick<
  CardLayoutApi,
  | 'hide'
  | 'settingsOf'
  | 'setSettings'
  | 'setSolidity'
  | 'pin'
  | 'isRolled'
  | 'roll'
  | 'floatOf'
  | 'popOut'
  | 'bringIn'
  | 'session'
>;

/**
 * The control that draws a card large over the window and puts it back
 * (`lib/cardEnlarge.ts`). The character is read at the press, since a cached
 * chrome outlives a change of the shown character.
 */
function enlargeControl(
  layout: () => Pick<CardLayoutApi, 'session'>,
  id: CardId,
  enlarged: boolean
): Pick<CardChrome, 'enlarged' | 'onEnlarge'> {
  return {
    enlarged,
    onEnlarge: (next: boolean) => {
      const card = { session: layout().session, id };
      if (next) enlargeCard(card);
      else reduceCard(card);
    }
  };
}

/**
 * The control that sends a card to a window of its own and brings it back.
 * Sent out by the button it opens over the client's window, at the size it
 * is drawn at; dragged out, it opens where it was let go (`useCardDrag`).
 */
function windowControl(
  layout: () => Pick<CardLayoutApi, 'floatOf' | 'popOut' | 'bringIn'>,
  id: CardId,
  outside: boolean
): Pick<CardChrome, 'outside' | 'onWindow'> {
  return {
    outside,
    onWindow: (next: boolean) => {
      const cards = layout();
      if (!next) {
        cards.bringIn(id);
        return;
      }
      cards.popOut(
        id,
        centredOnThisWindow(windowSizeFor(id, cards.floatOf(id) ?? floatSizeOf(id)))
      );
    }
  };
}

export interface CardChromes {
  chromeFor(id: CardId): CardChrome;
  pinnedChrome(id: CardId, layout: PinnedLayout, floating: FloatState): CardChrome;
  /** A put-away card's row taken hold of: dragged onto the console or the rail. */
  grabCard(id: CardId, event: React.PointerEvent<HTMLElement>): void;
  /** A put-away card brought out over the console. */
  floatCard(id: CardId): void;
}

export function useCardChrome(
  cards: PinnedLayout & Pick<CardLayoutApi, 'laneOf' | 'lift' | 'raise' | 'dockOnRail'>,
  drag: Pick<CardDrag, 'state' | 'begin'>,
  returnFocus: () => void,
  theme: Theme
): CardChromes {
  /*
   * Read through refs by the cached chrome below, which is built once and
   * must not go stale: a closure that captured `cards` or
   * `drag` by value would act on the layout as it stood when the card was
   * first drawn. The render-time assignment is the pattern `TerminalView`'s
   * handlers already use.
   */
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const enlarged = useEnlargedCard();
  useReducedOnSwitch(cards.session);
  // A put-away card's row is a handle too (see `CardPicker`); through the
  // ref so the picker's props hold still between drags.
  const grabCard = useCallback(
    (id: CardId, event: React.PointerEvent<HTMLElement>) =>
      dragRef.current.begin(id, event, { fromControl: true }),
    []
  );
  /**
   * A put-away card brought out over the console rather than onto the rail —
   * the second control on every row of the picker's list.
   *
   * Centred on the workspace, from the card's own shipped float size, so no pixel
   * or fraction constant is invented for the position. Two cards floated in a
   * row land on each other; the second is `raise`d above the first, which is
   * both visible and what a person who just asked for it expects to see.
   * Cascading them would need a step nothing measures.
   */
  const floatCard = useCallback((id: CardId) => {
    const size = floatSizeOf(id);
    cardsRef.current.lift(id, { x: (1 - size.w) / 2, y: (1 - size.h) / 2 });
    cardsRef.current.raise(id);
  }, []);

  /**
   * A rail card lifted into a float over the box it stands in, at its size:
   * the console card's Float, since a card floats by being dropped on the
   * console and the console cannot be dropped on itself. Recorded first.
   */
  const liftInPlace = useCallback((id: CardId) => {
    const card = document.querySelector(`.rail .card[data-card="${id}"]`)?.getBoundingClientRect();
    const box = document.querySelector('.workspace')?.getBoundingClientRect();
    if (!card || !box || box.width === 0 || box.height === 0) return;
    window.mudengine.cardSettings(cardsRef.current.session, id, 'floated: where it stood');
    cardsRef.current.lift(
      id,
      { x: (card.left - box.left) / box.width, y: (card.top - box.top) / box.height },
      { w: card.width / box.width, h: card.height / box.height }
    );
    cardsRef.current.raise(id);
  }, []);

  /**
   * The chrome for a card, cached so its identity is stable across renders.
   *
   * Every card is memoised, and memoisation is only as good as the props: a
   * fresh `onClose` per render re-rendered every card per state flush, which
   * is the very cost the flush exists to avoid. The closures read the layout
   * and the drag machine through refs, so a cached handle never acts on a
   * stale layout; the object is rebuilt only when something a card *draws*
   * changes — dragging, floating, solidity, pinned — or when `returnFocus`
   * itself moves, the one captured value the refs do not cover: a cache that
   * kept the old one would hand the caret back through a stale closure for
   * the life of the window, with nothing failing.
   */
  const chromeCache = useRef(
    new Map<
      CardId,
      { key: string; focus: () => void; settings: CardSettings; chrome: CardChrome }
    >()
  );
  const chromeFor = useCallback(
    (id: CardId): CardChrome => {
      const floating = cardsRef.current.floatOf(id);
      const dragging = dragRef.current.state?.id === id && dragRef.current.state.live;
      // Which lane is part of the key, because a card docked from a strip
      // onto the rail gains the grip. Its size is not: the rail's grid draws
      // the box, and the card fills it.
      const lane = cardsRef.current.laneOf(id);
      // Part of the key for the reason the height is: the glyph in the heading
      // states which way the press goes, and a chrome cached across a roll
      // would go on offering the way the card has just come.
      // A card in a window of its own is the whole card: the window is sized, not rolled.
      const outside = floating?.outside !== undefined;
      // An enlarged card is the whole card too, and is put back before it is
      // moved, rolled, pinned or sent to a window.
      const large = !outside && sameCard(enlarged, { session: cardsRef.current.session, id });
      const rolled = !outside && !large && cardsRef.current.isRolled(id);
      const key = floating
        ? `float:${floating.solidity}:${floating.pinned === true}:${dragging}:${theme.id}:${rolled}:${outside}:${large}`
        : `rail:${dragging}:${theme.id}:${lane ?? ''}:${rolled}:${large}`;
      /*
       * Compared by identity rather than folded into the string key. The store
       * hands back the very object it holds — the shared empty one for a card
       * nothing has been set on — and replaces it only for the card that
       * changed, so identity is exact. Spelling each field into the key would
       * be a list to keep in step with `CardSettings`, and the symptom of
       * forgetting one is a card that ignores a setting until something else
       * happens to invalidate its chrome.
       */
      const settings = cardsRef.current.settingsOf(id);
      const cached = chromeCache.current.get(id);
      if (
        cached &&
        cached.key === key &&
        cached.focus === returnFocus &&
        cached.settings === settings
      )
        return cached.chrome;
      // A fixed card stays docked above the console (`FIXED_ABOVE`). The
      // layout refuses a close, drag or roll for it, so none is drawn.
      const movable = !isFixedCard(id);
      // The console's card is moved and floated, never closed, rolled,
      // enlarged or sent to a window: the terminal is drawn over it.
      const terminal = isConsoleCard(id);
      const chrome: CardChrome = {
        cardId: id,
        ...(terminal
          ? {
              onGrab: (event: React.PointerEvent<HTMLElement>) => dragRef.current.begin(id, event),
              ...(floating ? {} : { onFloat: () => liftInPlace(id) })
            }
          : movable
            ? {
                onClose: () => cardsRef.current.hide(id),
                ...(large ? {} : windowControl(() => cardsRef.current, id, outside)),
                // A window of its own is sized by its frame.
                ...(outside ? {} : enlargeControl(() => cardsRef.current, id, large)),
                // Its own window is moved by that window's title bar.
                ...(outside || large
                  ? {}
                  : {
                      onGrab: (event: React.PointerEvent<HTMLElement>) =>
                        dragRef.current.begin(id, event)
                    })
              }
            : {}),
        dragging,
        // Every card's copy menu takes the caret and gives it back here.
        returnFocus,
        /*
         * Rolled up to its heading, and the way back down. On every card and
         * in every placement: a card is rolled where it stands, so nothing
         * here depends on which lane it is in or on whether it floats.
         */
        rolled,
        ...(movable && !terminal && !outside && !large
          ? { onRoll: (next: boolean) => cardsRef.current.roll(id, next) }
          : {}),
        settings: {
          id,
          value: settings,
          appearance: theme.appearance,
          clientTheme: theme.id,
          onChange: (change) => cardsRef.current.setSettings(id, change)
        },
        // Solidity and the pin are about a card over the console: a window of
        // its own shows nothing through, and stays whichever character is shown.
        // Enlarged, it is drawn solid.
        // The console floats solid and unpinned: it is the shown character's own.
        ...(terminal && floating
          ? { onDock: () => cardsRef.current.dockOnRail(id) }
          : floating && !outside && !large
            ? {
                translucency: {
                  solidity: floating.solidity,
                  onChange: (solidity: number) => cardsRef.current.setSolidity(id, solidity)
                },
                pinned: floating.pinned === true,
                onPin: (next: boolean) => cardsRef.current.pin(id, next),
                // A float stays a float when dragged (user, 2026-12-08); this puts it on the rail.
                ...(movable ? { onDock: () => cardsRef.current.dockOnRail(id) } : {})
              }
            : {})
      };
      chromeCache.current.set(id, { key, focus: returnFocus, settings, chrome });
      return chrome;
    },
    // The theme is a real dependency and not only part of the key: the palette
    // picker offers the half of the registry that matches what the client is
    // wearing, so a card whose chrome was built under the old one would go on
    // offering dark palettes to a light client.
    [returnFocus, theme, enlarged, liftInPlace]
  );

  /**
   * The chrome for a pinned float belonging to a character that is not
   * shown: that character's own settings, solidity, pin and roll, read and
   * written through that character's own layout. No header drag — the drag
   * machine belongs to the shown character's rail.
   */
  const pinnedChrome = useCallback(
    (id: CardId, layout: PinnedLayout, floating: FloatState): CardChrome => {
      const settings: CardChrome['settings'] = {
        id,
        value: layout.settingsOf(id),
        appearance: theme.appearance,
        clientTheme: theme.id,
        onChange: (change) => layout.setSettings(id, change)
      };
      // In a window of its own: no solidity, pin or roll, as for the shown character's.
      if (floating.outside !== undefined) {
        return {
          cardId: id,
          onClose: () => layout.hide(id),
          returnFocus,
          settings,
          ...windowControl(() => layout, id, true)
        };
      }
      // Enlarged: solid, and put back before it is rolled, unpinned or sent out.
      if (sameCard(enlarged, { session: layout.session, id })) {
        return {
          cardId: id,
          onClose: () => layout.hide(id),
          returnFocus,
          settings,
          ...enlargeControl(() => layout, id, true)
        };
      }
      return {
        cardId: id,
        onClose: () => layout.hide(id),
        returnFocus,
        // That character's own settings, read and written through that
        // character's own layout — a pinned float belongs to somebody else,
        // and the rest of this object is addressed the same way.
        settings,
        translucency: {
          solidity: floating.solidity,
          onChange: (solidity: number) => layout.setSolidity(id, solidity)
        },
        pinned: true,
        onPin: (next: boolean) => layout.pin(id, next),
        // Read and written through that character's own layout, like the
        // settings above: a pinned float belongs to somebody else.
        rolled: layout.isRolled(id),
        onRoll: (next: boolean) => layout.roll(id, next),
        ...windowControl(() => layout, id, false),
        ...enlargeControl(() => layout, id, false)
      };
    },
    [returnFocus, theme, enlarged]
  );

  return { chromeFor, pinnedChrome, grabCard, floatCard };
}
