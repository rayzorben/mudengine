/**
 * Building a loop or a route by clicking rooms on the map.
 *
 * A loop in this client is a list of places (`src/shared/loops.ts`), and
 * until this card the only ways to write one were a YAML file and the shipped
 * shelf. MegaMUD's own answer is a recorder — walk it once and every step is
 * written down — which is the shape that goes stale silently. This is the
 * other shape: click the rooms, the same planner a walk uses joins them, and
 * what is saved is the fewest waypoints whose routes reproduce the way. The
 * way is drawn whole so the reader sees what will be walked; the list below
 * says which rooms are the waypoints and what each leg needs.
 *
 * Four decisions worth stating:
 *
 * - **A click is a pick, and the picks are the whole state.** Undo and redo
 *   step through the list of picks (`lib/history`), never through the plan,
 *   which is re-asked of main on every change — so the plan can never be
 *   older than the picks it was planned from, and `loopFor` refuses to save
 *   one that is.
 * - **The map follows the last pick.** Each pick recentres the picture on
 *   itself, because building a loop is walking it with the pointer, and the
 *   room you just chose is where the next one is chosen from. The finder
 *   moves the picture without picking anything: finding a room and choosing
 *   it are two acts, and a search that picked would send the loop somewhere
 *   on the strength of a name shared by thirteen rooms.
 * - **Up and down are a way of looking, not a pick.** The plane cannot show
 *   the level above, so the chevrons beside a room take the eye there — the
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
import { RoomName } from './EntityName';
import Icon from './Icon';
import type { BuilderMarks, TeleportPress } from '../lib/mapPicture';
import MapView from './MapView';
import RoomMatches from './RoomMatches';
import { CountInput } from './SupplyControls';
import ToggleChip from './ToggleChip';
import { BuilderDrawer, LoopOpener, StopFlagChips } from './LoopBuilderParts';
import { useKeptState } from '../hooks/useKeptState';
import { useListNavigation } from '../hooks/useListNavigation';
import { useRoomMarks } from '../hooks/useRoomMarks';
import { useRoomSearch } from '../hooks/useRoomSearch';
import {
  mayStay,
  loopFor,
  notableSteps,
  pickRoom,
  shapeOf,
  stopParts,
  suggestedName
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
  LINGER_MAX_SECONDS,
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
  type RouteStep,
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
 * (todo 00, 2026-09-13): the stops as picks, closed on the first, and the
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
  kept,
  ...chrome
}: LoopBuilderCardProps) {
  const rooms = useRoomMarks(finds, character.corpses);
  const [work, setWork] = useKeptState(kept, NOTHING_BUILT);
  const { history, typedName, destination, prefer, lingers, regens, stay, options, beside } = work;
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
   * The plan follows the picks, and a late answer is dropped: two clicks in
   * quick succession are two asks, and the first answer arriving second
   * would draw the shorter way under the longer list.
   */
  useEffect(() => {
    let live = true;
    setPlanFailed(null);
    void draft([...picks])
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
  }, [draft, picks]);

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

  /** Commits a new list of picks, moving the picture to the last of them. */
  const commit = useCallback(
    (next: RoomId[]): void => {
      edit('history', (current) => record(current, next, samePicks));
      const last = next[next.length - 1];
      if (last !== undefined) setCentre(last);
      setStatus(null);
    },
    [edit]
  );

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

  const choose = useCallback(
    (mapNumber: number, room: number): void => {
      const next = pickRoom(picks, roomId(mapNumber, room));
      if (next === null) return;
      if (next.length > picks.length && full()) return;
      commit(next);
    },
    [commit, full, picks]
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
   * not the last pick already, so the leg planned is exactly that step —
   * otherwise the planner would route to the landing room from wherever the
   * last pick was, by whatever way it liked.
   */
  const teleport = useMemo<TeleportPress>(
    () => ({
      means: 'pick',
      take: (away: MapAway, from: RoomId): void => {
        if (full()) return;
        const viaFrom = picks[picks.length - 1] === from ? picks : (pickRoom(picks, from) ?? picks);
        const next = pickRoom(viaFrom, away.to);
        commit(next ?? viaFrom);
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
    setStatus(null);
  }, [edit]);
  const stepForward = useCallback((): void => {
    edit('history', (current) => {
      const next = redo(current);
      const last = next.present[next.present.length - 1];
      if (last !== undefined) setCentre(last);
      return next;
    });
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

  const shape = shapeOf(picks);
  /* One element for as long as the reason holds, so the view's memo holds too. */
  const empty = useMemo(
    () => (
      <div className="empty">
        {centre === null ? t('cards.map.emptyNoLocation') : t('cards.map.emptyNoWorldData')}
      </div>
    ),
    [centre]
  );
  const marks = useMemo<BuilderMarks>(
    () => ({
      start: picks[0] ?? null,
      picks: new Set(picks),
      through: new Set(plan.path)
    }),
    [picks, plan.path]
  );

  const offered = suggestedName(
    plan,
    picks,
    (from, to) => t('cards.builder.routeName', { from, to }),
    (place) => t('cards.builder.loopName', { place })
  );
  const name = typedName ?? offered;
  // Kept while nothing it reads moves, so the YAML view is not rewritten on every render.
  const loop = useMemo(
    () => loopFor(plan, picks, name, prefer, { lingers, regens, stay, options, beside }),
    [plan, picks, name, prefer, lingers, regens, stay, options, beside]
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
          history: record(was.history, [...read.picks], samePicks),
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
            history: record(was.history, [...read.picks], samePicks),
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
  const stopNames = useMemo(
    () => plan.waypoints.map((stop) => `${stop.name} ${stop.id}`),
    [plan.waypoints]
  );
  const stashNames = useMemo(() => stash.items.map((row) => row.name), [stash.items]);
  const centreRoom = map.cells.find((cell) => cell.id === centre);
  const drawerHere =
    centreRoom === undefined || picks.includes(centreRoom.id)
      ? null
      : `${centreRoom.name} ${centreRoom.id}`;

  /* The legs between consecutive waypoints, read off the planned steps. */
  const legs = useMemo(() => legsBetweenWaypoints(plan), [plan]);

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
          setWork((was) => ({
            ...was,
            history: begin([...only.picks]),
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
          const planned = await draft([...entry.picks]);
          const built = loopFor(planned, entry.picks, entry.name, prefer, entry.timing);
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
        [
          t('cards.builder.title'),
          ...plan.waypoints.map((stop, index) => `${index + 1}. ${stop.name} ${stop.id}`)
        ].join('\n')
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
          path={plan.path}
          rooms={rooms}
          you={here}
          zoom={zoom}
        />
      </div>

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
              <ol className="builder-waypoints">
                {plan.waypoints.map((stop, index) => {
                  const leg = legs[index - 1];
                  return (
                    <li key={`${stop.id}-${index}`}>
                      {leg !== undefined && (
                        <div className="builder-leg">
                          <span className="quiet">
                            {leg.length === 1
                              ? t('cards.builder.legSteps.one', { count: leg.length })
                              : t('cards.builder.legSteps.many', { count: leg.length })}
                          </span>
                          {notableSteps(leg).map(({ at, step }) => (
                            <span className="builder-note" key={at}>
                              <span className="quiet">{t('cards.builder.stepAt', { at })}</span>
                              <span className="step-command">{step.command}</span>
                              {step.requirement && (
                                <span
                                  className={
                                    step.requirement.kind === 'trap' ? 'chip bad' : 'chip warn'
                                  }
                                  title={step.obstacle?.detail ?? step.requirement.raw}
                                >
                                  {step.obstacle?.label ?? step.requirement.kind}
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                      <div
                        className="builder-waypoint"
                        data-kind={index === 0 ? 'start' : 'waypoint'}
                      >
                        <span className="builder-index">{index + 1}</span>
                        <RoomName className="step-name" open={goToRoom} room={stop.id}>
                          {stop.name}
                        </RoomName>
                        <span className="chip off">
                          {stopParts({ room: `${stop.name} ${stop.id}` }).at}
                        </span>
                        <label className="builder-linger" title={t('cards.builder.lingerTitle')}>
                          <span className="quiet">{t('cards.builder.linger')}</span>
                          <CountInput
                            className="number"
                            label={t('cards.builder.lingerAria', { room: stop.name })}
                            onCommit={(seconds) =>
                              edit('lingers', (held) => ({
                                ...held,
                                [stop.id]: Math.min(LINGER_MAX_SECONDS, seconds)
                              }))
                            }
                            value={lingers[stop.id] ?? 0}
                          />
                        </label>
                        <label className="builder-linger" title={t('cards.builder.regenTitle')}>
                          <span className="quiet">{t('cards.builder.regen')}</span>
                          <CountInput
                            className="number"
                            label={t('cards.builder.regenAria', { room: stop.name })}
                            onCommit={(seconds) =>
                              edit('regens', (held) => ({ ...held, [stop.id]: seconds }))
                            }
                            value={regens[stop.id] ?? 0}
                          />
                        </label>
                        {mayStay(
                          regens,
                          stop.id,
                          plan.waypoints.map((waypoint) => waypoint.id)
                        ) && (
                          <button
                            aria-pressed={stay === stop.id}
                            className="chip toggle"
                            data-level="ok"
                            data-on={stay === stop.id ? 'true' : 'false'}
                            onClick={() =>
                              edit('stay', (current) => (current === stop.id ? null : stop.id))
                            }
                            onMouseDown={keepFocus}
                            title={t('cards.builder.stayTitle')}
                            type="button"
                          >
                            {t('cards.builder.stay')}
                          </button>
                        )}
                      </div>
                      <StopFlagChips
                        onChange={(next) =>
                          edit('options', (held) => ({ ...held, [stop.id]: next }))
                        }
                        options={options[stop.id]}
                        room={stop.name}
                      />
                    </li>
                  );
                })}
              </ol>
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
          {(beside.byRefill === true || Object.values(regens).some((seconds) => seconds > 0)) && (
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

/**
 * The planned steps, cut at each waypoint.
 *
 * The plan's legs are per *pick* and the waypoints are fewer, so the steps
 * are walked once in order and a leg ends where a waypoint is reached. A
 * room a loop passes twice — its start, at the close — is handled by
 * position rather than by id: each waypoint after the first takes the steps
 * up to its next arrival.
 */
function legsBetweenWaypoints(plan: LoopDraft): RouteStep[][] {
  const steps = plan.legs.flatMap((leg) => leg.route.steps);
  const out: RouteStep[][] = [];
  let cursor = 0;
  for (let index = 1; index < plan.waypoints.length; index += 1) {
    const target = plan.waypoints[index]!.id;
    const leg: RouteStep[] = [];
    while (cursor < steps.length) {
      const step = steps[cursor]!;
      leg.push(step);
      cursor += 1;
      if (step.to === target) break;
    }
    out.push(leg);
  }
  return out;
}

export default memo(LoopBuilderCard);
