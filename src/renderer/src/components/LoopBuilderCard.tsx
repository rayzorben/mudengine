/**
 * Building a loop or a route by clicking rooms on the map.
 *
 * A loop in this client is a list of places (`src/shared/loops.ts`), and
 * until this card the only ways to write one were a YAML file and the shipped
 * shelf. MegaMUD's own answer is a recorder — walk it once and every step is
 * written down — which is the shape that goes stale silently. This is the
 * other shape: click the rooms, the same planner a walk uses joins them, and
 * every room clicked is a numbered stop. The way is drawn whole so the reader
 * sees what will be walked; the list beside it (`LoopStopList`) says what
 * each stop and each leg is.
 *
 * Four decisions worth stating:
 *
 * - **A click is a pick, and the picks are the whole state.** A room already
 *   a stop opens its panel over the map (`LoopStopPanel`) rather than being
 *   picked again; a click on the start turns the shape switch to Loop, and
 *   the way home is drawn as its own lane (`pickRoom`, Ray, 2026-12-22: "click
 *   room room room and back to beginning"). Undo and redo step through the list of picks
 *   (`lib/history`), never through the plan, which is re-asked of main on
 *   every change — so the plan can never be older than the picks it was
 *   planned from, and `loopFor` refuses to save one that is.
 * - **The map follows the last pick.** Each pick recentres the picture on
 *   itself, because building a loop is walking it with the pointer, and the
 *   room you just chose is where the next one is chosen from. The finder
 *   moves the picture without picking anything: finding a room and choosing
 *   it are two acts, and a search that picked would send the loop somewhere
 *   on the strength of a name shared by thirteen rooms.
 * - **Up and down are a way of looking, not a pick.** The plane cannot show
 *   the level above, so the arrows on a room's corners take the eye there — the
 *   picture recentres on the room the stairs land in and nothing is picked —
 *   and clicking a room on that level is what routes to it, by whatever way
 *   the planner finds. Taking the way up as a pick was tried first and read
 *   as *nothing happened*: the map jumped a level and no line could be drawn
 *   for a step the plane cannot hold. A **teleport is a pick**, as the
 *   request stated — taking it adds the portal's room and the room it lands
 *   in, so the leg is that step and nothing else.
 * - **The picture is a window** (`MapView`, the one map every surface draws):
 *   the wheel zooms about the pointer between the density slider's two ends, a
 *   drag on the background pans, a pointer at rest on a room opens what the
 *   realm knows about it, and what is fetched is what the window can see. The
 *   builder opens at the densest end, as asked.
 *
 * The quick view is the builder's only because it is *every* map's (todo
 * 2026-09-14): a lair is what makes a room worth putting in a loop, and this
 * was the one map that would not say what was in one. The **same** panel, with
 * the same *Plan route* on it — what the builder decides is what a **click**
 * means, and nothing else. A panel identical everywhere but for its one
 * control is two panels.
 */
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import BentoCard, { type CardChrome } from './BentoCard';
import ClearField from './ClearField';
import Icon from './Icon';
import type { BuilderMarks, TeleportPress } from '../lib/mapPicture';
import MapView from './MapView';
import RoomMatches from './RoomMatches';
import { CountInput } from './SupplyControls';
import ToggleChip from './ToggleChip';
import { BuilderDrawer, LoopOpener } from './LoopBuilderParts';
import LoopStopList, { type StopEdits } from './LoopStopList';
import LoopStopPanel from './LoopStopPanel';
import { useKeptState } from '../hooks/useKeptState';
import { useListNavigation } from '../hooks/useListNavigation';
import { useRoomMarks } from '../hooks/useRoomMarks';
import { useRoomSearch } from '../hooks/useRoomSearch';
import {
  againAsNext,
  commandsLine,
  flagsOn,
  homeLeg,
  legRooms,
  LOOP_SHAPES,
  loopFor,
  onlyWayOut,
  openedPicks,
  pickRoom,
  plannedPicks,
  shapeOf,
  suggestedName,
  walksBack,
  withoutStop,
  type LoopShape
} from '../lib/builder';
import { isHtmlElement, viewOf } from '../lib/dom';
import { keepFocus } from '../lib/focus';
import type { Kept } from '../lib/sessionMemory';
import {
  begin,
  canRedo,
  canUndo,
  historyIntent,
  record,
  redo,
  targetOf,
  undo,
  type History
} from '../lib/history';
import { t } from '../lib/i18n';
import { tuning } from '../lib/tuning';
import type { CharacterState } from '@shared/character';
import type { FoundRoom } from '@shared/destinations';
import { LOOP_LIMITS } from '@shared/drafts';
import type { Find } from '@shared/finds';
import {
  MEGAMUD_FILE_LIMIT,
  MEGAMUD_FILES_MAX,
  type Loop,
  type LoopScope,
  type MegamudPath,
  type MegamudRefusal,
  type ScopedLoop,
  type StopTimings
} from '@shared/loops';
import type { StashConfig } from '@shared/packConfig';
import { EMPTY_MAP, type LocalMap, type MapAway, type MapLoader } from '@shared/map';
import { errorMessage } from '@shared/values';
import {
  describeBlock,
  EMPTY_LOOP_DRAFT,
  roomId,
  type LoopDraft,
  type RoomId,
  type WorldRoom
} from '@shared/world';

/*
 * The YAML view, loaded the first time it is shown: CodeMirror and the YAML
 * reader are most of a megabyte that a player who never opens it never needs.
 */
const LoopYamlEditor = lazy(() => import('./LoopYamlEditor'));

/**
 * Where a built loop may be filed: the character, its realm, or everybody.
 *
 * All three, unlike the Loops modal, which withholds `global` because a shelf
 * loop tried once should not be filed onto every character in passing. A
 * route somebody drew by hand is the opposite case — a deliberate act with a
 * name typed into it — and the request asked for the three outright.
 */
export type BuilderDestination = LoopScope;

/**
 * A loop handed to the builder ready-drawn — the Hunting card's *Create loop*
 * (todo 00, 2026-09-13): the stops as picks, drawn as a loop, and the
 * name offered. `stamp` tells one request from the next, so the same rooms
 * asked for twice are drawn twice; the picks then belong to the card, and
 * every edit, undo and save is the builder's own.
 */
export interface BuilderSeed {
  picks: RoomId[];
  name: string;
  stamp: number;
}

/**
 * The half-built loop, kept per character while its tab is away (todo
 * 20261102-2220-02): the picks with their undo, the name, the chips and the
 * waits. `seedStamp` is the seed last taken, so a card drawn again for the
 * same character does not take the same seed a second time.
 */
export interface BuilderWork {
  history: History<RoomId[]>;
  /** Whether the lap rings round to the first stop or comes back the way it went. */
  shape: LoopShape;
  typedName: string | null;
  destination: BuilderDestination;
  /*
   * Whether routes this character plans afterwards *follow* what is saved:
   * every step along it priced at a fraction of an ordinary one, so the
   * planner takes this way wherever it can instead of the shortest. On by
   * default, because that is what saving a way somebody drew is for, and a
   * toggle rather than a rule, because a standing change to how a character
   * navigates is the player's to make and to see: the chip says it beside
   * the save, in those words — *prefer its corridors* was the first wording,
   * and the person it was written for could not say what it did.
   */
  prefer: boolean;
  /** Seconds to wait at each waypoint, by room; a stop's `linger`. */
  lingers: Readonly<Record<RoomId, number>>;
  /** Seconds each waypoint's room takes to fill again, by room; a stop's `every`. */
  regens: Readonly<Record<RoomId, number>>;
  /** The waypoint the lap stays at until a regen is due; a stop's `stay`. */
  stay: RoomId | null;
  /** Each waypoint's other stop options, by room, as the file stated them. */
  options: StopTimings['options'];
  /** What the loop file states beside its stops, kept through a save. */
  beside: StopTimings['beside'];
  seedStamp: number | null;
  /** The palette's import request last taken, so one stamp opens the chooser once. */
  importStamp: number | null;
}

const NOTHING_BUILT: BuilderWork = {
  history: begin([]),
  shape: 'loop',
  typedName: null,
  destination: 'profile',
  prefer: true,
  lingers: {},
  regens: {},
  stay: null,
  options: {},
  beside: {},
  seedStamp: null,
  importStamp: null
};

export interface LoopBuilderCardProps extends CardChrome {
  character: CharacterState;
  /** The character's own name, for the destination chip. */
  characterName: string;
  /** The realm it plays on, for the other chip; empty when unknown, and the chip is then not drawn. */
  realmName: string;
  search(query: string): Promise<FoundRoom[]>;
  loadMap: MapLoader;
  /**
   * The rooms this realm's find log names, marked with a dot — the Map card's
   * own prop, taken in the same shape and drawn for the reason it is drawn
   * there: where searching has turned something up is a fact about the realm,
   * not about the surface it is drawn on.
   */
  finds: readonly Find[];
  /**
   * A pointer came to rest on a room, or left it. Passed straight through to
   * the picture, exactly as the Map card passes it, and it is the Map card's
   * own handler — one panel, drawn the same wherever a map is.
   */
  onPeek: ((room: RoomId, at: SVGGElement, settled: boolean) => void) | null;
  onPeekEnd: (() => void) | null;
  /** Opens the route panel at a picked room. */
  goToRoom?: ((room: string) => void) | null;
  /** The picks, planned by main against this character's realm. */
  draft(rooms: RoomId[]): Promise<LoopDraft>;
  /** Files the loop. Resolves to why it could not, or null. */
  save(loop: Loop, destination: BuilderDestination): Promise<string | null>;
  /** MegaMUD path files, read against this character's realm into picks. */
  importPaths(files: ReadonlyArray<{ name: string; text: string }>): Promise<MegamudPath[]>;
  /** The palette's import request, stamped; null when none was made. */
  importAsked?: number | null;
  /** Every loop this character can open: its own, its realm's, everybody's. */
  editableLoops(): Promise<ScopedLoop[]>;
  /** One of those read against this character's realm into picks. */
  openLoop(loop: Loop): Promise<MegamudPath>;
  /** This character's items to stash, for the drawer. */
  stash: StashConfig;
  saveStash(stash: StashConfig): Promise<string | null>;
  /** A loop to open on, drawn; null opens empty. */
  seed?: BuilderSeed | null;
  /** A change no call to main carries (the shape, a stop's options), for the activity log. */
  note(change: string): void;
  /** This character's half-built loop. */
  kept: Kept<BuilderWork>;
}

function LoopBuilderCard({
  character,
  characterName,
  realmName,
  finds,
  onPeek,
  onPeekEnd,
  goToRoom,
  search,
  loadMap,
  draft,
  save,
  importPaths,
  importAsked = null,
  editableLoops,
  openLoop,
  stash,
  saveStash,
  seed = null,
  note,
  kept,
  ...chrome
}: LoopBuilderCardProps) {
  const rooms = useRoomMarks(finds, character.corpses);
  const [work, setWork] = useKeptState(kept, NOTHING_BUILT);
  const { history, typedName, destination, prefer, lingers, regens, stay, options, beside } = work;
  const lap = work.shape;
  const edit = useCallback(
    <K extends keyof BuilderWork>(key: K, change: (was: BuilderWork[K]) => BuilderWork[K]) =>
      setWork((was) => ({ ...was, [key]: change(was[key]) })),
    [setWork]
  );
  const picks = history.present;
  // On the last pick of a loop kept from before the tab was away, else on the character.
  const [centre, setCentre] = useState<RoomId | null>(() => history.present.at(-1) ?? null);
  /* The densest end of the Map card's slider, which is where the builder opens. */
  const [zoom, setZoom] = useState(() => tuning().mapRoomPixelsDense);
  const [map, setMap] = useState<LocalMap>(EMPTY_MAP);
  const [plan, setPlan] = useState<LoopDraft>(EMPTY_LOOP_DRAFT);
  const [planFailed, setPlanFailed] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<{ text: string; failed: boolean } | null>(null);
  const finder = useRef<HTMLInputElement>(null);
  const chooser = useRef<HTMLInputElement>(null);

  const { map: area, number } = character.room;
  const here = area === null || number === null ? null : roomId(area, number);

  /*
   * The picture opens on the character, and only opens there: once the
   * reader has taken it somewhere the character walking must not drag it
   * back, or a loop being built three maps away would snap home on every
   * step of a lap.
   */
  useEffect(() => {
    if (centre === null && here !== null) setCentre(here);
  }, [centre, here]);

  /*
   * A seed replaces the picks and the name outright and moves the picture to
   * its first room — as one history step, so a second thought can take the
   * whole loop back the way it takes any other edit back. Taken once: the
   * same seed reaching a card drawn again leaves the picks made since.
   */
  const seedTaken = work.seedStamp;
  useEffect(() => {
    if (seed === null || seed.stamp === seedTaken) return;
    setWork((was) => ({
      ...was,
      history: begin([...seed.picks]),
      shape: 'loop',
      typedName: seed.name,
      seedStamp: seed.stamp
    }));
    const first = seed.picks[0];
    if (first !== undefined) setCentre(first);
    setStatus(null);
  }, [seed, seedTaken, setWork]);

  /*
   * The palette's *Import MegaMUD paths* opens the file chooser, once per
   * request: the stamp is kept with the work, so a card drawn again for the
   * same request does not ask a second time.
   */
  const importTaken = work.importStamp;
  useEffect(() => {
    if (importAsked === null || importAsked === importTaken) return;
    setWork((was) => ({ ...was, importStamp: importAsked }));
    chooser.current?.click();
  }, [importAsked, importTaken, setWork]);

  /*
   * The plan follows the picks and the switch, and a late answer is dropped:
   * two clicks in quick succession are two asks, and the first answer
   * arriving second would draw the shorter way under the longer list.
   */
  useEffect(() => {
    let live = true;
    setPlanFailed(null);
    void draft(plannedPicks(picks, lap))
      .then((next) => {
        if (live) setPlan(next);
      })
      .catch((error) => {
        if (!live) return;
        setPlan(EMPTY_LOOP_DRAFT);
        setPlanFailed(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [draft, picks, lap]);

  /* The finder, debounced like the route panel's and searching the same index. */
  const { matches } = useRoomSearch(search, query);

  /** Moves the picture to a found room. It picks nothing — see the header. */
  const centreOn = useCallback(
    (room: WorldRoom): void => {
      setCentre(roomId(room.map, room.room));
      setQuery('');
      chrome.returnFocus?.();
    },
    [chrome]
  );

  const list = useListNavigation<FoundRoom>({
    items: matches,
    onChoose: centreOn,
    onCancel: () => {
      setQuery('');
      chrome.returnFocus?.();
    }
  });

  // The stop selected in the list and ringed on the map, and the leg whose row is hovered.
  const [selected, setSelected] = useState<RoomId | null>(null);
  const [lit, setLit] = useState<number | null>(null);

  // The stop whose panel is open over the map, from a click on its pin.
  const [panel, setPanel] = useState<RoomId | null>(null);

  /**
   * Commits a new list of picks, moving the picture to the last of them and
   * opening that stop in the list, so its options are in front of the reader.
   */
  const commit = useCallback(
    (next: RoomId[]): void => {
      edit('history', (current) => record(current, next, samePicks));
      const last = next[next.length - 1];
      if (last !== undefined) setCentre(last);
      setSelected(last ?? null);
      setPanel(null);
      setStatus(null);
    },
    [edit]
  );

  /** The shape switch, recorded in the activity log when it moves. */
  const reshape = useCallback(
    (next: LoopShape): void => {
      if (next === lap) return;
      note(`shape=${next}`);
      edit('shape', () => next);
    },
    [edit, lap, note]
  );

  /** Stop 1 clicked again, or the panel's press: the lap goes round, and the foot says so. */
  const closeLoop = useCallback((): void => {
    reshape('loop');
    setStatus({ text: t('cards.builder.closedLoop'), failed: false });
  }, [reshape]);

  /*
   * The ceiling a loop payload has, refused here where the click is, with the
   * number — rather than on the far side of the bridge, where all main can
   * say is that the list was not one.
   */
  const full = useCallback((): boolean => {
    if (picks.length < LOOP_LIMITS.stops) return false;
    setStatus({ text: t('cards.builder.tooManyPicks', { max: LOOP_LIMITS.stops }), failed: true });
    return true;
  }, [picks]);

  /*
   * A room not a stop is the next one; the start closes the loop and says so;
   * any stop opens its panel over the map. Only the first edits the picks.
   */
  const choose = useCallback(
    (mapNumber: number, room: number): void => {
      const id = roomId(mapNumber, room);
      const click = pickRoom(picks, id);
      switch (click.kind) {
        case 'add':
          if (!full()) commit(click.picks);
          return;
        case 'close':
          closeLoop();
          break;
        case 'select':
          break;
        default: {
          const unreachable: never = click;
          return unreachable;
        }
      }
      setSelected(id);
      setPanel(id);
    },
    [closeLoop, commit, full, picks]
  );

  /*
   * Up or down takes the eye there and picks nothing (the header says why),
   * and says so under the foot, so the level changing under the pointer is
   * not read as the picture breaking. The builder passes its own `onLook`:
   * its centre is its own state, and a pick afterwards recentres from there.
   */
  const look = useCallback((away: MapAway): void => {
    setCentre(away.to);
    setStatus({
      text:
        away.kind === 'down'
          ? t('cards.builder.lookingDown', { roomName: away.name })
          : t('cards.builder.lookingUp', { roomName: away.name }),
      failed: false
    });
  }, []);

  /*
   * A teleport is a pick: the room it leaves from is picked first if it is
   * not the last pick already, even when it is an earlier stop, so the leg
   * planned is exactly that step. Otherwise the planner would route to the
   * landing room from wherever the last pick was, by whatever way it liked.
   */
  const teleport = useMemo<TeleportPress>(
    () => ({
      means: 'pick',
      take: (away: MapAway, from: RoomId): void => {
        if (full()) return;
        const viaFrom = picks[picks.length - 1] === from ? picks : [...picks, from];
        const click = pickRoom(viaFrom, away.to);
        commit(click.kind === 'add' ? click.picks : viaFrom);
      }
    }),
    [commit, full, picks]
  );

  /*
   * Back to the start with nothing else picked, as one step of history: the
   * whole way can be taken back by a second thought, and a start-over that
   * undo could not reach would be the one edit on the card that is final.
   */
  const startOver = useCallback((): void => {
    const start = picks[0];
    if (start === undefined || picks.length < 2) return;
    commit([start]);
  }, [commit, picks]);

  const stepBack = useCallback((): void => {
    edit('history', (current) => {
      const next = undo(current);
      const last = next.present[next.present.length - 1];
      if (last !== undefined) setCentre(last);
      return next;
    });
    setPanel(null);
    setStatus(null);
  }, [edit]);
  const stepForward = useCallback((): void => {
    edit('history', (current) => {
      const next = redo(current);
      const last = next.present[next.present.length - 1];
      if (last !== undefined) setCentre(last);
      return next;
    });
    setPanel(null);
    setStatus(null);
  }, [edit]);

  /*
   * The chords, while the card is on screen. In capture like `useHotkeys`,
   * so they work with the caret in the console — where they would otherwise
   * be a control character for the realm, which is why they are claimed only
   * while a builder is open. `historyIntent` declines inside a text field,
   * where the chord is the field's own undo; the console's hidden textarea is
   * not one of those, and is told apart the way `useHotkeys` tells it.
   */
  const stepping = canUndo(history) || canRedo(history);
  useEffect(() => {
    // A builder with nothing to step through takes nothing from the game: a
    // card docked on the rail for the evening must not hold the chord for it.
    if (!stepping) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target;
      const inConsole = isHtmlElement(target) && target.closest('.terminal-cell') !== null;
      const intent = historyIntent(event, inConsole ? null : targetOf(target));
      if (intent === null) return;
      event.preventDefault();
      event.stopPropagation();
      if (intent === 'undo') stepBack();
      else stepForward();
    };
    // The client's window, where the console is, and the card's own when it stands in one.
    const views = new Set<Window>([window, viewOf(finder.current ?? chooser.current)]);
    for (const view of views) view.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      for (const view of views) view.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [stepBack, stepForward, stepping]);

  const shape = shapeOf(picks, lap);
  /* One element for as long as the reason holds, so the view's memo holds too. */
  const empty = useMemo(
    () => (
      <div className="empty">
        {centre === null ? t('cards.map.emptyNoLocation') : t('cards.map.emptyNoWorldData')}
      </div>
    ),
    [centre]
  );
  const legs = useMemo(() => legRooms(plan), [plan]);
  const home = homeLeg(plan, picks, lap);
  const flagged = useMemo(
    () => new Map(picks.map((id) => [id, flagsOn(options[id])] as const)),
    [picks, options]
  );
  const marks = useMemo<BuilderMarks>(
    () => ({ stops: picks, selected, legs, lit, home, flagged }),
    [picks, selected, legs, lit, home, flagged]
  );

  const offered = suggestedName(
    plan,
    picks,
    lap,
    (from, to) => t('cards.builder.routeName', { from, to }),
    (place) => t('cards.builder.loopName', { place })
  );
  const name = typedName ?? offered;
  // Kept while nothing it reads moves, so the YAML view is not rewritten on every render.
  const loop = useMemo(
    () => loopFor(plan, picks, lap, name, prefer, { lingers, regens, stay, options, beside }),
    [plan, picks, lap, name, prefer, lingers, regens, stay, options, beside]
  );
  const blocked = plan.legs.find((leg) => leg.route.blocked);

  /**
   * A saved loop opened to change: drawn as a single import is, with every
   * option its file states, and the save chip set to where it came from so
   * saving puts it back there under its name.
   */
  const openSaved = (entry: ScopedLoop): void => {
    void openLoop(entry.loop).then(
      (read) => {
        if (!read.ok) {
          setStatus({
            text: t('cards.builder.open.refused', {
              name: entry.loop.name,
              reason: refusalText(read.reason)
            }),
            failed: true
          });
          return;
        }
        setTyped(null);
        setWork((was) => ({
          ...was,
          // A step of the history, so a half-drawn loop is one undo away.
          ...openedStep(was, read),
          typedName: entry.loop.name,
          destination: entry.scope,
          lingers: {},
          regens: {},
          stay: null,
          options: {},
          beside: {},
          ...(read.timing ?? {})
        }));
        const first = read.picks[0];
        if (first !== undefined) setCentre(first);
        setStatus({
          text: t('cards.builder.open.opened', { name: entry.loop.name }),
          failed: false
        });
      },
      (error: unknown) => setStatus({ text: errorMessage(error), failed: true })
    );
  };
  /**
   * The YAML view's loop, drawn: read against the realm as an opened loop is,
   * and recorded as one step of the history, so undo takes a typed change
   * back as it takes back a click.
   */
  const [typed, setTyped] = useState<string | null>(null);
  // Bumped by New, so a read of the text from before it never draws the old stops back.
  const news = useRef(0);
  const drawTyped = useCallback(
    (wanted: Loop): void => {
      const asked = news.current;
      void openLoop(wanted).then(
        (read) => {
          if (asked !== news.current) return;
          if (!read.ok) {
            setTyped(t('cards.builder.yaml.refused', { reason: refusalText(read.reason) }));
            return;
          }
          setTyped(null);
          setWork((was) => ({
            ...was,
            ...openedStep(was, read),
            typedName: wanted.name,
            lingers: {},
            regens: {},
            stay: null,
            options: {},
            beside: {},
            ...(read.timing ?? {})
          }));
        },
        (error: unknown) => {
          if (asked === news.current) setTyped(errorMessage(error));
        }
      );
    },
    [openLoop, setWork]
  );
  const [view, setView] = useState<'builder' | 'yaml'>('builder');
  /*
   * A new loop: nothing picked, no name, saved for the character, and the YAML
   * view open empty for a loop file to be pasted (Ray, 2026-12-18: adding
   * Soul's boss loop meant opening another loop and typing over it). The
   * picks are one history step, so undo brings the last picks back; the
   * editor is drawn again under a new key, since it only follows a loop
   * that has stops.
   */
  const [fresh, setFresh] = useState(0);
  const startNew = useCallback((): void => {
    news.current += 1;
    setWork((was) => ({
      ...NOTHING_BUILT,
      history: record(was.history, [], samePicks),
      seedStamp: was.seedStamp,
      importStamp: was.importStamp
    }));
    setTyped(null);
    setStatus(null);
    setView('yaml');
    setFresh((count) => count + 1);
  }, [setWork]);
  const [faults, setFaults] = useState(0);
  const countFaults = useCallback((errors: number) => setFaults(errors), []);
  // The stops as the plan names them; a room the plan has not named yet goes by its number.
  const stops = useMemo(
    () =>
      picks.map((id, at) =>
        plan.waypoints[at]?.id === id ? plan.waypoints[at]! : { id, name: id }
      ),
    [picks, plan.waypoints]
  );
  const stopNames = useMemo(() => stops.map((stop) => `${stop.name} ${stop.id}`), [stops]);
  const panelStop = panel === null ? undefined : stops.find((stop) => stop.id === panel);
  const start = picks[0];
  const onlyWay = start === undefined ? null : onlyWayOut(map.cells, start);
  const stepsOut = useMemo(() => plan.legs.map((leg) => leg.route.steps), [plan.legs]);
  const back = useMemo(() => walksBack(legs), [legs]);
  const stopEdits = useMemo<StopEdits>(
    () => ({
      select: (room) => {
        setSelected(room);
        setPanel(null);
        if (room !== null) setCentre(room);
      },
      light: setLit,
      remove: (index) => commit(withoutStop(picks, index)),
      linger: (room, seconds) => edit('lingers', (held) => ({ ...held, [room]: seconds })),
      regen: (room, seconds) => edit('regens', (held) => ({ ...held, [room]: seconds })),
      stay: (room) => edit('stay', (current) => (current === room ? null : room)),
      options: (room, next) => {
        // The commands' text is a typed line and stays out of the record; that they changed does not.
        const typed = commandsLine(options[room]) !== commandsLine(next);
        note(
          `stop ${room} options=${flagsOn(next).join(',') || 'none'}${typed ? ' commands=changed' : ''}`
        );
        edit('options', (held) => ({ ...held, [room]: next }));
      }
    }),
    [commit, edit, note, options, picks]
  );
  const stashNames = useMemo(() => stash.items.map((row) => row.name), [stash.items]);
  const centreRoom = map.cells.find((cell) => cell.id === centre);
  const drawerHere =
    centreRoom === undefined || picks.includes(centreRoom.id)
      ? null
      : `${centreRoom.name} ${centreRoom.id}`;

  /**
   * MegaMUD path files, read here and replanned by main on this character's
   * realm. One file is drawn on the map to be checked, as a seed is; several
   * are filed outright where the chips say, since nobody reviews thirty paths
   * one by one.
   */
  const importFiles = (chosen: File[]): void => {
    if (chosen.length === 0) return;
    if (chosen.length > MEGAMUD_FILES_MAX) {
      setStatus({
        text: t('cards.builder.importTooMany', { max: MEGAMUD_FILES_MAX }),
        failed: true
      });
      return;
    }
    if (chosen.some((entry) => entry.size > MEGAMUD_FILE_LIMIT)) {
      setStatus({ text: t('cards.builder.importTooBig'), failed: true });
      return;
    }
    void (async () => {
      try {
        const files = await Promise.all(
          chosen.map(async (entry) => ({ name: entry.name, text: await entry.text() }))
        );
        const results = await importPaths(files);
        const read = results.filter(
          (entry): entry is Extract<MegamudPath, { ok: true }> => entry.ok
        );
        const refused = results.filter(
          (entry): entry is Extract<MegamudPath, { ok: false }> => !entry.ok
        );
        // Literal calls, which is what the i18n coverage test reads.
        const refusedText = refused
          .map((entry) => `${entry.file}: ${refusalText(entry.reason)}`)
          .join(' ');
        if (read.length === 0) {
          setStatus({
            text: `${t('cards.builder.importNone')} ${refusedText}`.trim(),
            failed: true
          });
          return;
        }
        const only = read[0];
        if (read.length === 1 && only !== undefined) {
          const opened = openedPicks(only.picks, only.closed);
          setWork((was) => ({
            ...was,
            history: begin(opened.picks),
            shape: opened.shape,
            typedName: only.name,
            // A loop file brings its stops' waits, regens and stay; a path file leaves what was typed.
            ...(only.timing ?? {})
          }));
          const first = only.picks[0];
          if (first !== undefined) setCentre(first);
          setStatus({
            text: `${t('cards.builder.imported', { name: only.name })} ${refusedText}`.trim(),
            failed: refused.length > 0
          });
          return;
        }
        let filed = 0;
        const failures: string[] = [];
        for (const entry of read) {
          const { picks: stops, shape: ring } = openedPicks(entry.picks, entry.closed);
          const planned = await draft(plannedPicks(stops, ring));
          const built = loopFor(planned, stops, ring, entry.name, prefer, entry.timing);
          if (built === null) {
            failures.push(`${entry.file}: ${t('cards.builder.importRefused.blocked')}`);
            continue;
          }
          const saved = await save(built, destination);
          if (saved === null) filed += 1;
          else failures.push(`${entry.file}: ${saved}`);
        }
        setStatus({
          text: [
            t('cards.builder.importedMany', { count: filed }),
            ...failures,
            ...(refusedText.length > 0 ? [refusedText] : [])
          ].join(' '),
          failed: failures.length > 0 || refused.length > 0
        });
      } catch (error) {
        setStatus({ text: errorMessage(error), failed: true });
      }
    })();
  };

  const file = (): void => {
    if (loop === null) return;
    const where =
      destination === 'server'
        ? t('cards.builder.destinationRealm', { name: realmName })
        : destination === 'global'
          ? t('cards.builder.destinationGlobal')
          : t('cards.builder.destinationCharacter', { name: characterName });
    void save(loop, destination)
      .then((refused) => {
        setStatus(
          refused === null
            ? { text: t('cards.builder.saved', { name: loop.name, where }), failed: false }
            : { text: refused, failed: true }
        );
      })
      .catch((error) => setStatus({ text: errorMessage(error), failed: true }));
  };

  const badge =
    map.cells.length === 0 ? null : (
      <span className="chip off">
        {t('cards.map.badgeRoomCount', { roomCount: map.cells.length })}
      </span>
    );

  return (
    <BentoCard
      {...chrome}
      badge={badge}
      className="loop-builder-card"
      copyText={() =>
        [t('cards.builder.title'), ...stopNames.map((stop, index) => `${index + 1}. ${stop}`)].join(
          '\n'
        )
      }
      paned
      title={t('cards.builder.title')}
    >
      <div className="builder-tools">
        <ClearField label={t('cards.builder.findAria')} onClear={() => setQuery('')} query={query}>
          <input
            aria-label={t('cards.builder.findAria')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={list.onKeyDown}
            placeholder={t('cards.builder.findPlaceholder')}
            ref={finder}
            spellCheck={false}
            value={query}
          />
        </ClearField>
        <button
          aria-label={t('cards.builder.centreHereAria', { name: characterName })}
          className="quiet builder-key"
          disabled={here === null}
          onClick={() => {
            if (here !== null) setCentre(here);
          }}
          onMouseDown={keepFocus}
          title={t('cards.builder.centreHereAria', { name: characterName })}
          type="button"
        >
          <Icon name="crosshair" />
        </button>
        <button
          aria-label={t('cards.builder.undo')}
          className="quiet builder-key"
          disabled={!canUndo(history)}
          onClick={stepBack}
          onMouseDown={keepFocus}
          title={t('cards.builder.undo')}
          type="button"
        >
          <Icon name="undo" />
        </button>
        <button
          aria-label={t('cards.builder.redo')}
          className="quiet builder-key"
          disabled={!canRedo(history)}
          onClick={stepForward}
          onMouseDown={keepFocus}
          title={t('cards.builder.redo')}
          type="button"
        >
          <Icon name="redo" />
        </button>
        <button
          aria-label={t('cards.builder.startOver')}
          className="quiet builder-key"
          disabled={picks.length < 2}
          onClick={startOver}
          onMouseDown={keepFocus}
          title={t('cards.builder.startOver')}
          type="button"
        >
          <Icon name="reset" />
        </button>
        <div aria-label={t('cards.builder.shapeLabel')} className="builder-view" role="group">
          {LOOP_SHAPES.map((each) => (
            <button
              aria-pressed={lap === each}
              className="chip toggle"
              data-on={lap === each ? 'true' : 'false'}
              data-shape={each}
              key={each}
              onClick={() => reshape(each)}
              onMouseDown={keepFocus}
              title={shapeTitle(each)}
              type="button"
            >
              {shapeLabel(each)}
            </button>
          ))}
        </div>
        <div aria-label={t('cards.builder.yaml.viewLabel')} className="builder-view" role="group">
          <button
            aria-pressed={view === 'builder'}
            className="chip toggle"
            data-on={view === 'builder' ? 'true' : 'false'}
            onClick={() => setView('builder')}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('cards.builder.yaml.stops')}
          </button>
          <button
            aria-pressed={view === 'yaml'}
            className="chip toggle"
            data-on={view === 'yaml' ? 'true' : 'false'}
            onClick={() => setView('yaml')}
            onMouseDown={keepFocus}
            title={t('cards.builder.yaml.title')}
            type="button"
          >
            {faults > 0
              ? t('cards.builder.yaml.faults', { count: faults })
              : t('cards.builder.yaml.yaml')}
          </button>
        </div>
        <button
          className="quiet builder-new"
          onClick={startNew}
          onMouseDown={keepFocus}
          title={t('cards.builder.newLoopTitle')}
          type="button"
        >
          <Icon name="plus" />
          {t('cards.builder.newLoop')}
        </button>
        <LoopOpener list={editableLoops} onOpen={openSaved} />
        <button
          className="quiet builder-import"
          onClick={() => chooser.current?.click()}
          onMouseDown={keepFocus}
          title={t('cards.builder.importTitle')}
          type="button"
        >
          <Icon name="upload" />
          {t('cards.builder.import')}
        </button>
        <input
          accept=".mp,.yaml,.yml"
          aria-label={t('cards.builder.import')}
          hidden
          multiple
          onChange={(event) => {
            importFiles([...(event.target.files ?? [])]);
            // The same file chosen twice is two imports.
            event.target.value = '';
          }}
          ref={chooser}
          type="file"
        />
      </div>

      {matches.length > 0 && (
        <RoomMatches
          className="route-matches builder-matches"
          list={list}
          matches={matches}
          onChoose={centreOn}
        />
      )}

      {/* The stops or the YAML on the left, the map on the right (Ray, 2026-12-22). */}
      <div className="builder-body">
        <div className="builder-side">
          {view === 'yaml' ? (
            <div className="builder-yaml">
              <Suspense fallback={<div className="quiet">{t('cards.builder.yaml.loading')}</div>}>
                <LoopYamlEditor
                  focusOnOpen={fresh > 0}
                  items={stashNames}
                  key={fresh}
                  loop={loop}
                  onCounts={countFaults}
                  onLoop={drawTyped}
                  refused={typed}
                  rooms={stopNames}
                />
              </Suspense>
            </div>
          ) : (
            <>
              <div className="scroller builder-list">
                {shape === 'empty' ? (
                  <div className="empty">{t('cards.builder.emptyHint')}</div>
                ) : (
                  <LoopStopList
                    back={back}
                    edits={stopEdits}
                    goToRoom={goToRoom}
                    home={home}
                    legs={stepsOut}
                    onlyWay={onlyWay}
                    selected={selected}
                    shape={lap}
                    stops={stops}
                    timing={{ lingers, regens, stay, options }}
                  />
                )}
                {shape === 'start' && (
                  <div className="quiet builder-hint">{t('cards.builder.startHint')}</div>
                )}
                {blocked !== undefined && (
                  <div className="route-refused">
                    {t('cards.builder.blocked', {
                      reason:
                        (blocked.route.blocks ?? []).length > 0
                          ? blocked.route.blocks!.map(describeBlock).join('; ')
                          : (blocked.route.reason ?? t('cards.route.noRouteFallback'))
                    })}
                  </div>
                )}
                {planFailed !== null && <div className="route-refused">{planFailed}</div>}
              </div>

              {Object.values(regens).some((seconds) => seconds > 0) && (
                <label className="builder-linger" title={t('cards.builder.arriveAfterTitle')}>
                  <span className="quiet">{t('cards.builder.arriveAfter')}</span>
                  <CountInput
                    className="number"
                    label={t('cards.builder.arriveAfterAria')}
                    onCommit={(seconds) =>
                      edit('beside', (held) => {
                        const { arriveAfter: _was, ...rest } = held;
                        return seconds > 0 ? { ...rest, arriveAfter: seconds } : rest;
                      })
                    }
                    value={beside.arriveAfter ?? 0}
                  />
                </label>
              )}
              {(beside.byRefill === true ||
                Object.values(regens).some((seconds) => seconds > 0)) && (
                <button
                  aria-pressed={beside.byRefill === true}
                  className="chip toggle"
                  data-level="ok"
                  data-on={beside.byRefill === true ? 'true' : 'false'}
                  onClick={() =>
                    edit('beside', (held) => {
                      const { byRefill: was, ...rest } = held;
                      return was === true ? rest : { ...rest, byRefill: true };
                    })
                  }
                  onMouseDown={keepFocus}
                  title={t('cards.builder.byRefillTitle')}
                  type="button"
                >
                  {t('cards.builder.byRefill')}
                </button>
              )}
              <label className="builder-linger" title={t('cards.builder.passBelowTitle')}>
                <span className="quiet">{t('cards.builder.passBelow')}</span>
                <CountInput
                  className="number"
                  label={t('cards.builder.passBelowAria')}
                  onCommit={(perHour) =>
                    edit('beside', (held) => {
                      const { passBelow: _was, ...rest } = held;
                      return perHour > 0 ? { ...rest, passBelow: perHour } : rest;
                    })
                  }
                  value={beside.passBelow ?? 0}
                />
              </label>
              {Object.values(regens).some((seconds) => seconds > 0) && (
                <ToggleChip
                  checked={beside.runToBosses === true}
                  label={t('cards.builder.runToBosses')}
                  name="runToBosses"
                  onChange={(run) =>
                    edit('beside', (held) => {
                      const { runToBosses: _was, ...rest } = held;
                      return run ? { ...rest, runToBosses: true } : rest;
                    })
                  }
                  title={t('cards.builder.runToBossesTitle')}
                />
              )}
              <BuilderDrawer
                avoid={beside.avoid ?? []}
                here={drawerHere}
                onAvoid={(next) =>
                  edit('beside', (held) => {
                    const { avoid: _was, ...rest } = held;
                    return next.length > 0 ? { ...rest, avoid: next } : rest;
                  })
                }
                through={beside.passThrough ?? []}
                onThrough={(next) =>
                  edit('beside', (held) => {
                    const { passThrough: _was, ...rest } = held;
                    return next.length > 0 ? { ...rest, passThrough: next } : rest;
                  })
                }
                saveStash={saveStash}
                stash={stash}
              />
            </>
          )}
        </div>

        {/* The picture: the shared window, with the builder's own marks and
          controls on it, and its own legend under it. `onChoose` is what makes
          a click here a pick rather than the settle every other map's click
          is — see `MapPlanProps.onChoose`. */}
        <div className="builder-map">
          <MapView
            centre={centre}
            empty={empty}
            focus="centre"
            walker={null}
            load={loadMap}
            marks={marks}
            name="builder"
            onLook={look}
            onTeleport={teleport}
            onChoose={choose}
            onLoaded={setMap}
            onPeek={onPeek ?? undefined}
            onPeekEnd={onPeekEnd ?? undefined}
            onZoom={setZoom}
            rooms={rooms}
            you={here}
            zoom={zoom}
          />
          {panelStop !== undefined && (
            <LoopStopPanel
              closed={lap === 'loop'}
              mayRepeat={againAsNext(picks, panelStop.id) !== null}
              name={panelStop.name}
              onCloseLoop={closeLoop}
              onDismiss={() => setPanel(null)}
              onOptions={(next) => stopEdits.options(panelStop.id, next)}
              onRemove={() => stopEdits.remove(picks.indexOf(panelStop.id))}
              onRepeat={() => {
                const next = againAsNext(picks, panelStop.id);
                if (next !== null && !full()) commit(next);
              }}
              options={options[panelStop.id]}
              place={picks.indexOf(panelStop.id) + 1}
              room={panelStop.id}
            />
          )}
        </div>
      </div>

      <div className="builder-foot">
        <input
          aria-label={t('cards.builder.nameAria')}
          onChange={(event) => {
            const typed = event.target.value;
            edit('typedName', () => typed);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              chrome.returnFocus?.();
            }
            if (event.key === 'Enter' && loop !== null) {
              event.preventDefault();
              file();
            }
          }}
          placeholder={t('cards.builder.namePlaceholder')}
          spellCheck={false}
          value={name}
        />
        <div
          aria-label={t('cards.builder.destinationLabel')}
          className="builder-destination"
          role="group"
        >
          <button
            aria-pressed={destination === 'profile'}
            className="chip toggle"
            data-level="ok"
            data-on={destination === 'profile' ? 'true' : 'false'}
            onClick={() => edit('destination', () => 'profile')}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('cards.builder.destinationCharacter', { name: characterName })}
          </button>
          {realmName.length > 0 && (
            <button
              aria-pressed={destination === 'server'}
              className="chip toggle"
              data-level="ok"
              data-on={destination === 'server' ? 'true' : 'false'}
              onClick={() => edit('destination', () => 'server')}
              onMouseDown={keepFocus}
              type="button"
            >
              {t('cards.builder.destinationRealm', { name: realmName })}
            </button>
          )}
          <button
            aria-pressed={destination === 'global'}
            className="chip toggle"
            data-level="ok"
            data-on={destination === 'global' ? 'true' : 'false'}
            onClick={() => edit('destination', () => 'global')}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('cards.builder.destinationGlobal')}
          </button>
        </div>
        <button
          aria-pressed={prefer}
          className="chip toggle"
          data-level="ok"
          data-on={prefer ? 'true' : 'false'}
          onClick={() => edit('prefer', (current) => !current)}
          onMouseDown={keepFocus}
          title={t('cards.builder.preferTitle')}
          type="button"
        >
          {t('cards.builder.preferToggle')}
        </button>
        {/* One filled control: the save. Its word is the shape's — a way that
            ends where it began is a loop, anything else is a route. */}
        <button
          className="primary"
          data-shape={shape}
          disabled={loop === null}
          onClick={file}
          onMouseDown={keepFocus}
          type="button"
        >
          {shape === 'loop' ? t('cards.builder.saveLoop') : t('cards.builder.saveRoute')}
        </button>
        {/* What the save means, in one line, because a route and a loop are
            filed into the same directory and only the file says which. */}
        {loop !== null && status === null && (
          <div className="builder-status">
            {shape === 'loop' ? t('cards.builder.loopHint') : t('cards.builder.routeHint')}{' '}
            {prefer ? t('cards.builder.preferHint') : t('cards.builder.plainHint')}
          </div>
        )}
        {status !== null && (
          <div className={status.failed ? 'route-refused builder-status' : 'builder-status'}>
            {status.text}
          </div>
        )}
      </div>
    </BentoCard>
  );
}

/** Why a file or a loop could not be drawn, in the words an import says it. Literal calls, for the i18n coverage test. */
function refusalText(reason: MegamudRefusal): string {
  switch (reason) {
    case 'header':
      return t('cards.builder.importRefused.header');
    case 'start':
      return t('cards.builder.importRefused.start');
    case 'steps':
      return t('cards.builder.importRefused.steps');
    case 'tiny':
      return t('cards.builder.importRefused.tiny');
  }
}

const samePicks = (a: readonly RoomId[], b: readonly RoomId[]): boolean =>
  a.length === b.length && a.every((id, at) => id === b[at]);

/** A loop read from a file or the YAML view, as one step of the history with the switch it states. */
function openedStep(
  was: BuilderWork,
  read: { picks: readonly RoomId[]; closed: boolean }
): Pick<BuilderWork, 'history' | 'shape'> {
  const { picks, shape } = openedPicks(read.picks, read.closed);
  return { history: record(was.history, picks, samePicks), shape };
}

/** The shape switch's words. Literal calls, for the i18n coverage test. */
function shapeLabel(shape: LoopShape): string {
  switch (shape) {
    case 'loop':
      return t('cards.builder.shapeLoop');
    case 'bounce':
      return t('cards.builder.shapeBounce');
    default: {
      const unreachable: never = shape;
      return unreachable;
    }
  }
}

function shapeTitle(shape: LoopShape): string {
  switch (shape) {
    case 'loop':
      return t('cards.builder.shapeLoopTitle');
    case 'bounce':
      return t('cards.builder.shapeBounceTitle');
    default: {
      const unreachable: never = shape;
      return unreachable;
    }
  }
}

export default memo(LoopBuilderCard);
