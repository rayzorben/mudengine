import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type RefObject
} from 'react';

import Icon, { type IconName } from './Icon';
import PopupMenu from './PopupMenu';
import { watchSize } from '../lib/dom';
import { faceIndex, keptPick } from '../lib/faces';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { writeClipboard } from '../lib/clipboard';
import CardSettingsPopup from './CardSettings';
import { floatAlphas } from '../hooks/useCardLayout';
import type { CardId, CardSettings } from '../lib/cards';
import { THEMES, type Appearance, type ThemeId } from '@shared/themes';
import { uiFontTokens } from '../lib/fonts';
import { readable, useCopyMenu } from '../hooks/useCopyMenu';
import { CardSizeContext, useMeasuredCardSize } from '../hooks/useCardSize';
import { useReducedOnLeave } from '../hooks/useCardEnlarge';

/**
 * One face of a card.
 *
 * Every face names itself in the heading, and the **first face is ordinarily
 * the card itself** — so it is given the card's own title as its label, and a
 * card called Room whose first tab is also called Room says the word once.
 * Every face after it adds a crumb — `ROOM  FOUND` — a heading that happens to
 * be navigable rather than a strip of chrome underneath one.
 *
 * The label used to be *ignored* at index 0, which enforced that convention and
 * then made the one card it does not fit impossible to write: Navigation is
 * `ROUTE` and `LOOP`, two named activities of which neither is the card, and
 * `NAVIGATION  LOOP` would have named the card on one pill and an activity on
 * the other — two vocabularies in one heading. So the label is drawn wherever
 * it sits and the convention is stated here instead: pass the card's title for
 * face 0 unless the faces are genuinely both something else.
 */
/**
 * One toggle in a card's heading. See `BentoCardProps.filters`. Pressing it
 * always turns it on or off: no toggle waits on another (user, 2026-11-03).
 */
export interface CardFilter {
  id: string;
  label: string;
  on: boolean;
  toggle(): void;
}

export interface CardTab {
  id: string;
  /** The crumb. For face 0 this is ordinarily the card's own title. */
  label: string;
  content: ReactNode;
  /**
   * This face owns its own scroll region, as `BentoCardProps.paned` does for a
   * card that has one face.
   *
   * A face is not the card, so the card cannot answer this for it: the Room
   * card's own face is a readout that scrolls as a whole, and its Shop face is
   * a table whose find field has to stay put while the stock moves under it.
   * Declaring it on the card would give the readout a scroll region it has no
   * `.scroller` for, which is a face that cannot be scrolled at all.
   */
  paned?: boolean;
  /**
   * What *this face* puts on the clipboard, where the card's own answer would
   * be the wrong one.
   *
   * A card states what somebody would want to send about it, and once it has
   * faces that is a per-face question: the Room card's answer is the room's
   * name and exits, and copying that while the Shop face is on screen would put
   * something the reader cannot see on the clipboard. Optional, because most
   * faces are happy with the card's answer or with the text they show.
   */
  copyText?(): string;
  /**
   * What *this face* can do, drawn in the action column while it is on screen.
   *
   * The column is the card's, and most of what a card offers is the card's too
   * — but a search belongs to the listing being searched, and the Self card has
   * a pack on one face and a stat sheet on another. Offering the pack's find
   * glyph over the sheet would be a control that can only ever do nothing.
   * Drawn after the card's own, in the order the faces declare them.
   */
  actions?: CardAction[];
}

/**
 * Something a card can do, drawn as a glyph in its action column.
 *
 * A label as well as a glyph, always: the label is the tooltip and the
 * accessible name, and it is what the overflow menu shows when the column is
 * too short to draw the glyph.
 */
export interface CardAction {
  id: string;
  label: string;
  /**
   * One or two words, shown beside the key when the action column opens
   * (Ray, 2026-12-14): a player who does not know the glyph reads this, and
   * `label` stays the tooltip.
   */
  name: string;
  icon: IconName;
  /**
   * @param anchor The control that ran it, for an action that opens something
   *   beside itself. Every other action ignores it — but a popup measured from
   *   its own anchor is the only kind this client draws, and an action that had
   *   to reach into the DOM for the button it was just pressed on would be a
   *   second way of answering a question the event already answers.
   */
  run(anchor: HTMLElement): void;
  /** Costs something, and says so with the tone — forgetting a record, not copying one. */
  danger?: boolean;
  /**
   * A switch, and whether it is on: a find row out, a picture held on a room
   * the player picked. Drawn as `aria-pressed`, so a mode the card is in is
   * visible on the glyph that put it there and not only in what it hides.
   */
  pressed?: boolean;
  /**
   * What kind of control it is, which picks its key's hue in the action
   * column (`data-tone`). None is the quiet grey; `danger` is red on its own.
   */
  tone?: CardTone;
}

/** The kinds of control a key's hue tells apart (`.card-side` in the stylesheet). */
export type CardTone = 'close' | 'settings' | 'find' | 'size' | 'pin' | 'place';

/** A control in the heading, drawn as a glyph with no name beside it. */
export type HeadingAction = Omit<CardAction, 'name'>;

export interface BentoCardProps {
  title: string;
  /** Optional right-aligned status chip. */
  badge?: ReactNode;
  /** Let the body scroll internally rather than growing the grid cell. */
  scroll?: boolean;
  /**
   * The card manages its own scroll region rather than scrolling as a whole.
   *
   * For a card with something that must stay put — Talk's filters and reply
   * box, Alerts' filters. The body becomes a flex column and the child marked
   * `.scroller` is the only part that moves. Filters and a reply box that
   * scroll away are reached for exactly when they cannot be.
   */
  paned?: boolean;
  /** Handle on the scroll container, for cards that pin themselves to the end. */
  bodyRef?: RefObject<HTMLDivElement>;
  className?: string;
  /**
   * More than one face for the same subject.
   *
   * For a card that has a *second thing to say* about what it already shows —
   * what the character found leaving this room, beside the room itself. Not
   * for unrelated content: a tab that hides something a player needs is worse
   * than a second card, and the rail can hold cards.
   *
   * The first tab is the one a card opens on, so it must be the answer; the
   * rest are the working.
   */
  tabs?: CardTab[];
  /**
   * A group of toggles in the heading instead of a trail of faces.
   *
   * The difference from `tabs` is what the controls *mean*, not where they
   * are drawn. A face is one of several answers and exactly one is showing; a
   * filter narrows one answer and any number may be on. The Talk card is the
   * case: its channels were faces, so watching gossip *and* the gang meant
   * watching everything, and the reader could not say *these two and not the
   * rest* — which is the whole question a channel list is asked (todo 06).
   *
   * Drawn in the crumbs' own slot and with their look, because a card's
   * heading is where its controls live either way; told apart by state rather
   * than by shape — `aria-pressed` and a group, not `aria-selected` and a
   * tablist — and by the on state being loud, since with several on at once
   * *which of these are on* is the only question the row answers.
   *
   * A card gives one or the other. With filters the title is not drawn: the
   * first filter is the card's own name.
   */
  filters?: CardFilter[];
  /**
   * Which face is showing, for a card that decides that for itself.
   *
   * Ordinarily a card does not: the player picks a face and it stays picked
   * while that face is offered, which is what the internal state below is.
   * The Self, Vitals and Stats cards pass it to remember their face per
   * character.
   *
   * By tab **id**, never by index: a card's face list changes shape (the Room
   * card's `Shop` appears with the room), and an index would silently point at
   * a different face when it did. Absent, the card keeps its own state, which
   * is what every other card wants.
   */
  active?: string;
  onActive?(id: string): void;
  /**
   * Lets the player put this card away.
   *
   * Only for cards that are a *choice*: the rail is one player's instrument and
   * what belongs on it differs per character. A card with no `onClose` is one
   * the client insists on.
   */
  onClose?(): void;
  /**
   * What this card puts on the clipboard, when the copy glyph is pressed.
   *
   * Each card knows what of itself somebody would want to send to another
   * person, and in what shape: a room as its name and exits, a pack as one
   * item per line. A card that says nothing gets what it shows, read off the
   * face on screen — which is the same text the right-click menu's *Copy
   * card* has always offered, so the two never disagree.
   */
  copyText?(): string;
  /**
   * False to leave the copy glyph out of the action column, for a card whose
   * contents are a picture with nothing worth pasting. The right-click menu's
   * copies stay.
   */
  copyable?: boolean;
  /** Anything else the card can do, after close and copy. */
  actions?: CardAction[];
  /**
   * Controls drawn in the heading, after the badge, for a card whose heading
   * names a state the card changes: the Navigation card's play or stop sits
   * beside the chip saying `running` or `stopped` (todo 05). They never fold,
   * and a rolled card keeps them, since the heading is all a rolled card is.
   */
  headingActions?: HeadingAction[];
  /**
   * Which card this is, for the layout to address it by.
   *
   * Published as `data-card` because the drag machine hit-tests the rail by
   * measuring the boxes actually laid out in it. Reading the DOM is the honest
   * answer to "where would this land": a parallel model of the rail's geometry
   * would be a second thing to keep in step with the first.
   */
  cardId?: string;
  /** Makes the heading a drag handle. Cards without one cannot be rearranged. */
  onGrab?(event: PointerEvent<HTMLElement>): void;
  /** True while this card is the one being dragged, so it can say so. */
  dragging?: boolean;
  /**
   * Hand the keyboard back to the game.
   *
   * A card takes no typed input, so nothing on one moves the caret — except the
   * copy menu, which is navigated by the arrow keys and therefore has to give
   * it back on the way out.
   */
  returnFocus?: () => void;
  /**
   * Set when the card is floating over the console rather than sitting on the
   * rail: how solid it is, and how to change it.
   */
  /**
   * Whether this floating card stays in view whichever character is shown,
   * and the control that says so. Only a float can be pinned: a rail is per
   * character by design, and a pinned float is the deliberate exception.
   */
  pinned?: boolean;
  onPin?(next: boolean): void;
  /**
   * Whether this card stands in a window of its own, outside the client's
   * window, and the control that sends it there and brings it back.
   */
  outside?: boolean;
  onWindow?(next: boolean): void;
  /**
   * Put this floating card on the rail. A float stays a float wherever
   * it is dragged (user, 2026-12-08), so this is how it reaches the rail.
   */
  onDock?(): void;
  /**
   * Lift this card off the rail where it stands, at its size. The console's
   * card has it (user, 2026-12-08): a card is floated by dropping it on the
   * console, which the console itself cannot be dropped on.
   */
  onFloat?(): void;
  /**
   * Whether this card is drawn large over the window, and the control that
   * does it and puts it back. The card keeps its place in the layout, so it
   * comes back to the box it left.
   */
  enlarged?: boolean;
  onEnlarge?(next: boolean): void;
  /**
   * Drawn as its heading alone — the name, the badge, and the controls beside
   * them — with the body put away, and the control that says which way it goes.
   *
   * **The toggle is in the heading and not in the action column**, which is the
   * one control on a card that is not. The column is measured against the
   * card's own box, and a rolled card's box *is* one heading — so the toggle
   * put there would be the first thing to fold behind the kebab on exactly the
   * cards it is the only way out of. The heading is what a rolled card is, so
   * the control that unrolls it is drawn at full size in the part that remains.
   *
   * Everything else in the column folds on a rolled card, which is the fold
   * doing its job rather than the failure it was written for: there is
   * genuinely no room, and the kebab spells each folded control out with its
   * label, which at that size reads better than six unlabelled glyphs.
   */
  rolled?: boolean;
  onRoll?(next: boolean): void;
  /**
   * What this card is set to for this character, and how to change it.
   *
   * Part of the rail's concern rather than the card's, like closing and
   * floating: it is stored beside the arrangement, keyed by the same session
   * id, and every card threads it through without reading it.
   *
   * The client's appearance and theme travel with it because a pick is
   * remembered per appearance the client is in, and the "follow the client"
   * swatch has to preview the thing it would follow.
   * They are per window rather than per card, and are carried here rather than
   * through a context because this is the one surface that wants them.
   */
  settings?: {
    /** Which card this is, for the option list and its defaults. */
    id: CardId;
    value: CardSettings;
    appearance: Appearance;
    clientTheme: ThemeId;
    onChange(change: Partial<CardSettings>): void;
  };
  translucency?: {
    /** 0–1. One slider, two alphas — see `floatAlphas`. */
    solidity: number;
    onChange(solidity: number): void;
  };
  children?: ReactNode;
}

/**
 * The parts of a card that belong to the *rail*, not to what the card says.
 *
 * Closing, dragging, floating and translucency are all one concern — where this
 * card lives — and every card handles them identically. Naming the bundle once
 * means a card component threads it through opaquely instead of listing five
 * props it never reads, and a sixth added later reaches every card at once.
 */
export type CardChrome = Pick<
  BentoCardProps,
  | 'onClose'
  | 'cardId'
  | 'onGrab'
  | 'dragging'
  | 'translucency'
  | 'returnFocus'
  | 'pinned'
  | 'onPin'
  | 'outside'
  | 'onWindow'
  | 'onDock'
  | 'onFloat'
  | 'enlarged'
  | 'onEnlarge'
  | 'rolled'
  | 'onRoll'
  | 'settings'
>;

/**
 * The one card shell every bento cell uses.
 *
 * Deliberately over-built for the four cards that existed when it was written:
 * everything since — Vitals, Room, Map, Walk, Automation — arrived into this
 * same grammar rather than inventing its own frame.
 *
 * **The right edge is the card's action column.** Close at the top, copy under
 * it, then whatever the card itself can do, and a kebab when there are more
 * than fit — one place, the same place on every card, so a control is learned
 * once. Before this the close sat in the header and copy was only on the
 * right-click menu, which is an affordance you have to know about.
 */
export default function BentoCard({
  title,
  badge,
  scroll,
  paned,
  bodyRef,
  className,
  tabs,
  filters,
  active,
  onActive,
  onClose,
  copyText,
  copyable = true,
  pinned,
  onPin,
  outside,
  onWindow,
  onDock,
  onFloat,
  enlarged,
  onEnlarge,
  rolled,
  onRoll,
  settings,
  actions,
  headingActions,
  cardId,
  onGrab,
  dragging,
  translucency,
  returnFocus,
  children
}: BentoCardProps) {
  const [picked, setPicked] = useState<string | null>(null);
  /*
   * The controlled id wins where it is given and names a face this card still
   * has; otherwise the player's pick, by id (`faceIndex`). A pick whose face
   * has gone is dropped during the render, so that face coming back later
   * does not take the card over.
   */
  const ids = tabs?.map((tab) => tab.id) ?? [];
  if (keptPick(ids, picked) !== picked) setPicked(null);
  const at = faceIndex(ids, active, picked);
  const show = (index: number): void => {
    const id = tabs?.[index]?.id;
    if (id === undefined) return;
    setPicked(id);
    onActive?.(id);
  };
  const shown = tabs && tabs.length > 0 ? tabs[at]!.content : children;
  const body = useRef<HTMLDivElement | null>(null);

  /*
   * Right-click to copy, on every card at once.
   *
   * Here rather than per card because every card is one of these: what a player
   * wants to send somebody is a room name, a route, a party member's health or
   * an alert, and adding it card by card would mean the next card built is the
   * one without it.
   */
  const copy = useCopyMenu();
  /*
   * Every entry hands the caret back, not only the ways *out* of the menu.
   *
   * `onDismiss` below covers Escape, Tab and a click away; an entry closes the
   * menu itself, through `useCopyMenu`'s own `dismiss`, and never came through
   * here — so choosing Copy left the caret on a button that then unmounted, and
   * the next thing typed at the game went nowhere. The hook has no business
   * knowing about focus, so the wrapping is here, where the card already knows.
   */
  const copyItems = copy.menu
    ? copy.items(copy.menu).map((item) => ({
        ...item,
        run: () => {
          item.run();
          returnFocus?.();
        }
      }))
    : [];

  /*
   * The copy glyph: what the card chose to say, else what it shows.
   *
   * A heading on the front, so a paste says what it is — a bare `98/400` is a
   * number with nothing to say what it was. The face on screen, not the ones
   * switched off; `readable` reads `innerText`, which honours that.
   */
  const face = tabs && tabs.length > 0 ? tabs[at] : undefined;
  const copyCard = useCallback(() => {
    // The shown face first, then the card, then what is on screen -- so a card
    // with faces cannot copy one of them while displaying another.
    const text = face?.copyText?.() ?? copyText?.() ?? readable(body.current);
    if (text.trim().length === 0) return;
    void writeClipboard(`${title}\n${text}`);
  }, [face, copyText, title]);

  /*
   * What this card is set to, opened from the gear.
   *
   * Held here rather than in a card, because it is every card at once: the
   * column, the copy menu and the kebab are all already `BentoCard`'s, and a
   * gear added card by card would mean the next card built is the one without
   * it.
   */
  const [tuner, setTuner] = useState<HTMLElement | null>(null);

  // Enlarged, the card's close, its button and the dimmed window all put it back.
  const reduce = enlarged && onEnlarge ? () => onEnlarge(false) : null;
  useReducedOnLeave(enlarged === true, onEnlarge);

  /**
   * Close, the gear, the pin — then everything else, the card's own last.
   *
   * The three at the top are the ones that are *about the card* and are on
   * every card that can do them, so they are learned once and never move.
   * Copy sits below them because it is the one thing in this column that acts
   * on the card's **contents** rather than on the card, which puts it on the
   * same side of the line as whatever the card itself offers.
   */
  const column: CardAction[] = [
    // On an enlarged card the close puts the card back in its place.
    ...(reduce
      ? [
          {
            id: 'close',
            label: t('cards.chrome.closeEnlarged'),
            name: t('cards.chrome.name.close'),
            icon: 'close' as const,
            tone: 'close' as const,
            run: reduce
          }
        ]
      : onClose
        ? [
            {
              id: 'close',
              label: t('cards.chrome.close'),
              name: t('cards.chrome.name.close'),
              icon: 'close' as const,
              tone: 'close' as const,
              run: onClose
            }
          ]
        : []),
    /*
     * Directly under the close, on every card, so it is learned once — and
     * ahead of copy, which is the one thing in this column that acts on the
     * card's *contents* rather than on the card. The glyph is the cog, because
     * a cog has meant settings on every phone and desktop for fifteen years
     * and an icon is only worth drawing if it is read before the label is.
     */
    ...(settings
      ? [
          {
            id: 'settings',
            label: t('cards.chrome.settings'),
            name: t('cards.chrome.name.settings'),
            icon: 'settings' as const,
            tone: 'settings' as const,
            // Toggled, like the kebab: the gear is the way out of the panel as
            // well as the way in, and `Popup` deliberately does not count a
            // press on its own anchor as a click-away.
            run: (anchor: HTMLElement) => setTuner((open) => (open ? null : anchor))
          }
        ]
      : []),
    // Under the gear on a float, since a dragged float never docks.
    ...(onDock
      ? [
          {
            id: 'dock',
            label: t('cards.chrome.dock'),
            name: t('cards.chrome.name.dock'),
            icon: 'dock' as const,
            tone: 'place' as const,
            run: onDock
          }
        ]
      : []),
    ...(onFloat
      ? [
          {
            id: 'float',
            label: t('cards.chrome.float'),
            name: t('cards.chrome.name.float'),
            icon: 'popout' as const,
            tone: 'place' as const,
            run: onFloat
          }
        ]
      : []),
    // Under the gear, so it is drawn on all but the shortest card.
    ...(onEnlarge
      ? [
          {
            id: 'enlarge',
            label: enlarged ? t('cards.chrome.reduce') : t('cards.chrome.enlarge'),
            name: enlarged ? t('cards.chrome.name.reduce') : t('cards.chrome.name.enlarge'),
            tone: 'size' as const,
            // The glyph states which way the press goes, as the pin's does.
            icon: enlarged ? ('reduce' as const) : ('enlarge' as const),
            run: () => onEnlarge(!enlarged)
          }
        ]
      : []),
    ...(onPin
      ? [
          {
            id: 'pin',
            label: pinned ? t('cards.chrome.unpin') : t('cards.chrome.pin'),
            name: pinned ? t('cards.chrome.name.unpin') : t('cards.chrome.name.pin'),
            tone: 'pin' as const,
            // The glyph states which way the press goes, as the label does.
            icon: pinned ? ('unpin' as const) : ('pin' as const),
            run: () => onPin(!pinned)
          }
        ]
      : []),
    ...(onWindow
      ? [
          {
            id: 'window',
            label: outside ? t('cards.chrome.backInside') : t('cards.chrome.ownWindow'),
            name: outside ? t('cards.chrome.name.backInside') : t('cards.chrome.name.ownWindow'),
            tone: 'place' as const,
            // The glyph states which way the press goes, as the pin's does.
            icon: outside ? ('popin' as const) : ('popout' as const),
            run: () => onWindow(!outside)
          }
        ]
      : []),
    ...(copyable
      ? [
          {
            id: 'copy',
            label: t('cards.chrome.copy'),
            name: t('cards.chrome.name.copy'),
            icon: 'copy' as const,
            run: copyCard
          }
        ]
      : []),
    ...(actions ?? []),
    // And the shown face's own, last: the card's offer is about the card and
    // outranks one about whichever face happens to be up.
    ...(tabs?.[at]?.actions ?? [])
  ];
  /*
   * How many glyphs fit down the card's right edge — **measured**, never a
   * count.
   *
   * It was a count (`tuning.cardActions`, five), and on a card with room for
   * nine it hid four behind a kebab anyway: the Combat Stats card put *Pin*
   * and *Reset* in a menu with two thirds of its edge empty beside them. A
   * folded control is one that is not there at the moment it is reached for,
   * so folding is worth doing only when the alternative is drawing off the
   * bottom of the card.
   *
   * No pixel constant enters this, which is the standing rule for anything in
   * the layout path: a card is resizable, floatable, and `App.tsx` overwrites
   * the typography tokens at runtime from the options file, so a height
   * decided at build time is wrong for somebody. The button's height and the
   * column's gap come from the laid-out elements, and the room comes from the
   * card — with the same inset left at the bottom as the column already has
   * at the top, which is read off the two boxes rather than named.
   */
  const frame = useRef<HTMLElement | null>(null);
  const side = useRef<HTMLDivElement | null>(null);
  // Unmeasured, the card draws the design it ships with.
  const size = useMeasuredCardSize(frame, rolled === true);
  const [fits, setFits] = useState<number | null>(null);

  const measure = useCallback(() => {
    const column = side.current;
    const card = frame.current;
    if (!column || !card) return;
    const button = column.querySelector<HTMLElement>('.card-action');
    if (!button) return;
    const step = button.getBoundingClientRect().height;
    if (step <= 0) return;
    const gap = Number.parseFloat(getComputedStyle(column).rowGap) || 0;
    const box = card.getBoundingClientRect();
    // The strip runs the card's height; the keys start an inset below its top.
    const inset = button.getBoundingClientRect().top - box.top;
    const room = box.height - inset * 2;
    /*
     * Nothing to measure is not "no room": a card that is put away, on another
     * character's rail or simply not laid out yet reports zero, and folding
     * everything on that would hide a whole column for a card nobody can see
     * anyway — and leave it hidden if the observer never fires. Left as it was,
     * which is all of them.
     */
    if (room <= 0) return;
    // The last glyph needs no gap after it, so the gap is added to both sides
    // of the division rather than subtracted from the room.
    setFits(Math.max(1, Math.floor((room + gap) / (step + gap))));
  }, []);

  /*
   * Re-measured whenever the card changes size — dragged bigger as a float,
   * the rail's splitter moved, the window resized — and whenever the number of
   * actions changes, because a card may gain or lose one. `ResizeObserver` on
   * the card and not on the column: the column is absolutely positioned, so
   * its own size follows what this decides and watching it would be a loop.
   */
  useLayoutEffect(() => {
    measure();
    const card = frame.current;
    if (!card) return;
    return watchSize([card], measure);
  }, [measure, column.length]);

  /*
   * Unmeasured — the first paint, and a test environment with no layout — draws
   * them all. A fold decided one frame later is one frame of keys drawn past
   * the card's foot, which its own `overflow` clips; erring the other way
   * would hide controls on every card that was never measured.
   */
  const visible = fits ?? column.length;
  const folded = column.length > visible;
  /*
   * **Close is always drawn**, even where the arithmetic says one glyph fits
   * and the kebab would take that slot. A card can be dragged to a tenth of
   * the workspace (`MIN_FLOAT.h`), and on a short enough window that is a
   * column of one — which would have put *every* control, close included,
   * behind a menu. "Close at the top, on every card, learned once" outranks
   * overflowing by a single 18px glyph on a card already too small to read,
   * and the old fixed count kept close unconditional for exactly this reason.
   */
  const room = Math.max(1, visible - 1);
  const drawn = folded ? column.slice(0, room) : column;
  const rest = folded ? column.slice(room) : [];
  /*
   * **The kebab is a glyph and takes a slot like any other**, so a column with
   * room for one draws close and nothing else. It used to be drawn regardless,
   * which on the docked toolbar — one band tall, so exactly one slot — put a
   * second kebab under the close and clipped it in half against the card's own
   * `overflow: hidden`. A kebab clipped in half is a control that is not
   * there, which is the failure the rolled card's two-glyph floor was written
   * to avoid; this is the same failure on a card that is not rolled and cannot
   * be given a floor, because a toolbar with empty space under it is not a
   * taller toolbar.
   *
   * What is folded stays reachable: with no room to draw the kebab, the rest
   * of the column goes onto the card's own right-click menu, which is on every
   * card already. `folded` still means *some control is not in the column* —
   * it is what the menu reads — and `showMore` is only about whether there is
   * a glyph to open it with.
   */
  const showMore = folded && visible > 1;
  const [more, setMore] = useState<HTMLElement | null>(null);

  /*
   * The right-click menu's rows, with the column's own first where there is no
   * kebab to reach them through. A card's menu otherwise offers only copy, and
   * on a card this short *Copy card* is already one of the rows that folded —
   * so the two lists are one list, the controls above the copies, in the order
   * the column itself would have drawn them.
   */
  const menuItems =
    copy.menu === null
      ? []
      : [
          ...(showMore
            ? []
            : rest.map((action) => ({
                label: action.label,
                icon: action.icon,
                danger: action.danger,
                run: () => {
                  copy.dismiss();
                  /*
                   * Anchored on the card itself, since there is no glyph the
                   * row came from: a panel an action opens is measured from its
                   * anchor, and the card is the thing this one is about.
                   *
                   * Read **in the callback**, never during the render that
                   * built it: nothing measures the DOM during a render, and a
                   * ref read there is the same class of mistake wearing a
                   * cheaper hat. By the time a row is pressed the card is
                   * mounted by definition — the menu is anchored to it.
                   */
                  const card = frame.current;
                  if (card) action.run(card);
                  returnFocus?.();
                }
              }))),
          ...copyItems
        ];

  const setBody = useCallback(
    (node: HTMLDivElement | null) => {
      body.current = node;
      if (bodyRef) (bodyRef as { current: HTMLDivElement | null }).current = node;
    },
    [bodyRef]
  );

  /*
   * A palette for this card alone, written as the theme's own tokens on this
   * element — the same tokens `useTheme` writes on the root, one surface in.
   * Everything inside reads them by inheritance, so nothing had to be taught
   * about card themes: a chip is still `--accent`, a seam still `--ink-line`.
   *
   * `data-card-theme` is what lets `tokens.css` re-derive the handful of tokens
   * that are *composed* from these — `--glass-fill`, `--text-lo`, the map's
   * greys. A custom property's `var()` is substituted where the property is
   * declared, not where it is used, so those carry the **root's** `--ink-card`
   * into every card that merely inherits them. The attribute is the hook; the
   * recipe stays in one declaration in `tokens.css`, shared by both selectors.
   */
  const worn = settings?.value.theme?.[settings.appearance];
  const palette: CSSProperties = {};
  if (worn !== undefined) {
    for (const [token, value] of Object.entries(THEMES[worn].chrome)) {
      (palette as Record<string, string>)[`--${token}`] = value;
    }
    // The checkboxes and scrollbars inside follow the palette
    // the card wears, so a light card on a dark rail gets light ones.
    palette.colorScheme = THEMES[worn].appearance;
  }
  const crossed = worn !== undefined && THEMES[worn].appearance !== settings?.appearance;

  /*
   * A font for this card alone, written as the same tokens `App` writes on the
   * root from `ui.font`. `data-card-font` lets `tokens.css` re-derive the sizes
   * and the sans stack composed from them, for the reason the palette's
   * attribute gives above. Data columns stay on `--font-mono`.
   */
  const font = uiFontTokens(settings?.value.fontFamily, settings?.value.fontSize);
  const ownFont = Object.keys(font).length > 0;

  return (
    <>
      <section
        className={`surface card${className ? ` ${className}` : ''}`}
        data-card={cardId}
        data-card-enlarged={enlarged ? 'true' : undefined}
        data-card-size={size ?? undefined}
        ref={frame}
        data-card-theme={worn}
        data-card-crossed={crossed ? 'true' : undefined}
        data-card-font={ownFont ? 'true' : undefined}
        data-dragging={dragging ? 'true' : undefined}
        // The face shown, by id, so a harness reads it without its English.
        data-face={tabs?.[at]?.id}
        data-rolled={rolled ? 'true' : undefined}
        onContextMenu={copy.onContextMenu}
        /*
         * Two alphas, from one slider, never a single `opacity` on the section.
         *
         * An `opacity` here would fade the readout by exactly as much as the
         * background, and a card you can see through is useful where a *number*
         * you can see through is not. The fill and the text move together and the
         * text stays ahead of it wherever the console shows through at all, so
         * the figures on top of it stay legible; at the top of the slider the
         * two meet and the card is solid, which is the player's to ask for.
         */
        style={{
          ...palette,
          ...font,
          ...(translucency
            ? ({
                '--card-alpha': `${Math.round(floatAlphas(translucency.solidity).fill * 100)}%`,
                '--card-text-alpha': floatAlphas(translucency.solidity).text
              } as CSSProperties)
            : {})
        }}
      >
        <header
          data-grab={onGrab ? 'true' : undefined}
          onPointerDown={onGrab}
          title={onGrab ? t('cards.header.dragHint') : undefined}
        >
          {/*
          The one standing mark that says a card can be moved.

          Always drawn, never only on hover: an affordance you have to find by
          hovering is one most people never find, and the whole rail being
          rearrangeable is worth nothing if nobody knows it. Same grip on every
          draggable card, in the same place, so it is learned once.
        */}
          {onGrab && <span aria-hidden="true" className="card-grip" />}
          {/*
          The heading is the navigation. One face means a plain title; more
          means a trail of pills — `ROOM  FOUND` — because a separate strip of
          tabs under a heading that already names the first of them says the
          same word twice, and spends a row of vertical space doing it. Each
          pill carries its own affordance, so nothing between them has to.

          **A lone face still names itself**, which is where its `label` is
          drawn when it is not simply the card's title again. Every card whose
          first face *is* the card passes the title there and reads exactly as
          before; the Navigation card's one face does not — it is `ROUTE`,
          `LOOP` or the card, depending on what the character is doing, and a
          heading reading `NAVIGATION` over it would leave the card's one
          question unanswered. Plain text, because a crumb with nothing beside
          it reads as a tab that does nothing when pressed.
        */}
          <h2>
            {filters && filters.length > 0 ? (
              <span className="crumbs" role="group">
                {filters.map((filter) => (
                  <button
                    aria-pressed={filter.on}
                    className="crumb"
                    data-active={filter.on ? 'true' : 'false'}
                    data-filter={filter.id}
                    key={filter.id}
                    onClick={filter.toggle}
                    // A card is read, never typed into: narrowing it must not
                    // take the caret out of the terminal.
                    onMouseDown={keepFocus}
                    type="button"
                  >
                    {filter.label}
                  </button>
                ))}
              </span>
            ) : tabs && tabs.length > 1 ? (
              <span className="crumbs" role="tablist">
                {tabs.map((tab, index) => (
                  <button
                    aria-selected={index === at}
                    className="crumb"
                    data-active={index === at ? 'true' : 'false'}
                    data-tab={tab.id}
                    key={tab.id}
                    onClick={() => show(index)}
                    // A card is read, never typed into: switching its face must
                    // not take the caret out of the terminal.
                    onMouseDown={keepFocus}
                    role="tab"
                    type="button"
                  >
                    {tab.label}
                  </button>
                ))}
              </span>
            ) : tabs && tabs.length === 1 ? (
              tabs[0]!.label
            ) : (
              title
            )}
          </h2>
          {badge && <span className="badge">{badge}</span>}
          {headingActions && headingActions.length > 0 && (
            <span
              aria-label={t('cards.chrome.headingLabel', { cardTitle: title })}
              className="card-heading-actions"
              role="toolbar"
            >
              {headingActions.map((action) => (
                <ActionButton action={action} className="card-heading-action" key={action.id}>
                  <Icon name={action.icon} />
                </ActionButton>
              ))}
            </span>
          )}
          {/*
          Only on a floating card, because it is only there that it means
          anything: a card on the rail has the slate behind it, not the console.
          In the header rather than behind a kebab — one control does not earn a
          menu, and a menu is another surface that could take the caret.
        */}
          {translucency && (
            <input
              aria-label={t('cards.translucency.sliderLabel')}
              className="card-alpha"
              max={100}
              min={0}
              // The slider is dragged, so the header must not treat that as
              // dragging the card.
              onPointerDown={(event) => event.stopPropagation()}
              onChange={(event) => translucency.onChange(Number(event.target.value) / 100)}
              title={t('cards.translucency.sliderStatus', {
                fillPercent: Math.round(floatAlphas(translucency.solidity).fill * 100),
                textPercent: Math.round(floatAlphas(translucency.solidity).text * 100)
              })}
              type="range"
              value={Math.round(translucency.solidity * 100)}
            />
          )}
          {/*
          Roll the card up to this heading, or back down to the whole card.

          Last in the heading, nearest the action column, which is where
          Material puts an expansion panel's chevron and therefore where the
          eye already looks for one. Always drawn and quiet until the card is
          pointed at — the card grip's rule: an affordance you have to find by
          hovering is one most people never find, and a rail nobody knows can
          be rolled flat is worth nothing.

          The glyph states which way the press goes, as the pin's does: a
          rolled card offers the way down, an open one the way up.
        */}
          {onRoll && (
            <button
              aria-expanded={rolled !== true}
              aria-label={rolled === true ? t('cards.chrome.rollDown') : t('cards.chrome.rollUp')}
              className="card-roll"
              // A stable hook for the harness, like the action column's glyphs:
              // matching on an English label would stop finding this the moment
              // somebody reworded it.
              data-action="roll"
              onClick={() => onRoll(rolled !== true)}
              // A card is read, never typed into. The heading is also the drag
              // handle, and `useCardDrag.begin` already refuses a press whose
              // target is a control inside it — the close glyph and the face
              // crumbs live by the same rule.
              onMouseDown={keepFocus}
              title={rolled === true ? t('cards.chrome.rollDown') : t('cards.chrome.rollUp')}
              type="button"
            >
              <Icon name={rolled === true ? 'chevronDown' : 'chevronUp'} />
            </button>
          )}
        </header>

        <div
          className={`body${scroll ? ' scroll' : ''}${paned || face?.paned === true ? ' paned' : ''}`}
          ref={setBody}
        >
          <CardSizeContext.Provider value={size ?? 'medium'}>{shown}</CardSizeContext.Provider>
        </div>

        {/*
        The action column, drawn always and opened with each control's name
        while pointed at (`.card-side` in the stylesheet says why).
      */}
        <div
          className="card-side"
          ref={side}
          role="toolbar"
          aria-label={t('cards.chrome.toolbarLabel', { cardTitle: title })}
        >
          {/* `card-close` keeps its class so the smoke run and the styles that know it still find it. */}
          {drawn.map((action) => (
            <ActionButton
              action={action}
              className={`card-action${action.id === 'close' ? ' card-close' : ''}`}
              key={action.id}
            >
              <SideFace icon={action.icon} name={action.name} />
            </ActionButton>
          ))}
          {showMore && (
            <button
              aria-expanded={more !== null}
              aria-haspopup="menu"
              aria-label={t('cards.chrome.more')}
              className="card-action"
              // A stable hook for the harness, like every other button in this
              // column: `npm run smoke` asserts that nothing folds while it
              // fits, and matching that on the English word `More` would stop
              // finding folds the moment somebody reworded the label.
              data-action="more"
              // Read before the updater, which may run after dispatch has
              // nulled `currentTarget` (see `CardPicker`).
              onClick={(event) => {
                const button = event.currentTarget;
                setMore((open) => (open ? null : button));
              }}
              onMouseDown={keepFocus}
              title={t('cards.chrome.more')}
              type="button"
            >
              <SideFace icon="more" name={t('cards.chrome.name.more')} />
            </button>
          )}
        </div>

        {more !== null && (
          <PopupMenu
            at={more}
            items={rest.map((action) => ({
              label: action.label,
              icon: action.icon,
              danger: action.danger,
              run: () => {
                setMore(null);
                // The kebab is what a folded action was reached through, so it is
                // what anything the action opens hangs off.
                action.run(more);
                returnFocus?.();
              }
            }))}
            onDismiss={() => {
              setMore(null);
              returnFocus?.();
            }}
          />
        )}

        {tuner !== null && settings && (
          <CardSettingsPopup
            appearance={settings.appearance}
            at={tuner}
            cardId={settings.id}
            cardTitle={title}
            clientTheme={settings.clientTheme}
            onChange={settings.onChange}
            onDismiss={() => {
              setTuner(null);
              returnFocus?.();
            }}
            value={settings.value}
          />
        )}

        {copy.menu !== null && menuItems.length > 0 && (
          <PopupMenu
            at={copy.menu}
            items={menuItems}
            /*
             * A menu is navigated, so it takes the caret — and hands it straight
             * back, like every other surface that does (docs/ui-design.md §3.6).
             * A card is otherwise never typed into, and a caret left on one of
             * these buttons would swallow the next thing said to the game.
             */
            onDismiss={() => {
              copy.dismiss();
              returnFocus?.();
            }}
          />
        )}
      </section>
      {/* Under an enlarged card: it dims the window, and a press on it puts the card back. */}
      {reduce && (
        <div aria-hidden="true" className="card-scrim" onClick={reduce} onMouseDown={keepFocus} />
      )}
    </>
  );
}

/**
 * A control's name, hidden until the action column opens, then its tinted
 * key. The name comes first so the key keeps its place at the right edge as
 * the column widens to the left. The kebab wears it too.
 */
function SideFace({ name, icon }: { name: string; icon: IconName }) {
  return (
    <>
      <span className="card-action-name">{name}</span>
      <span className="card-key">
        <Icon name={icon} />
      </span>
    </>
  );
}

/** One action as a button, in the action column or the heading. */
function ActionButton({
  action,
  className,
  children
}: {
  action: HeadingAction;
  className: string;
  children: ReactNode;
}) {
  return (
    <button
      aria-label={action.label}
      aria-pressed={action.pressed}
      className={className}
      data-action={action.id}
      data-danger={action.danger ? 'true' : undefined}
      data-tone={action.tone}
      onClick={(event) => action.run(event.currentTarget)}
      // Chrome is read, not typed into.
      onMouseDown={keepFocus}
      title={action.label}
      type="button"
    >
      {children}
    </button>
  );
}
