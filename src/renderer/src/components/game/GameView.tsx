/**
 * The game view (todo 140): the world fills the screen, the room you stand in
 * is the arena, and the HUD sits at the edges. One interface or the other:
 * `App` shows this instead of the classic workspace, and the consoles stay
 * mounted under it (`useGameView`). Every chord keeps working, because they
 * listen in capture above this layer.
 *
 * Command mode is this element's own key layer: a letter acts at once; `n` or
 * `s` waits for `e` or `w` only in a room with a diagonal starting with it;
 * Enter opens the console; `c` the character panel and `i` the pack; Esc
 * closes a panel, else brings a dragged map back; `?` opens the tutorial.
 *
 * It may stand in a window of its own (`GameWindow`), drawn by this window's
 * code, so it asks its own node for the window and document (`lib/dom.ts`).
 * There it has no console under it: Enter goes to the client window's.
 */
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode
} from 'react';

import {
  automationSwitches,
  type AppConfig,
  type AutomationSwitch,
  type UiConfig
} from '@shared/config';
import type { GameViewConfig, HudThreshold } from '@shared/gameViewConfig';
import type { GameCell } from '@shared/gameMap';
import type { IpcApi, ProfileSummary, SessionId } from '@shared/ipc';
import {
  asDirection,
  asRoomReference,
  roomAddress,
  type Direction,
  type WorldRoom
} from '@shared/world';
import { roomsWithFinds } from '@shared/finds';
import { isFoundWay } from '@shared/memory';
import type { GameViewControls } from '../../hooks/useGameView';
import { useGameMap } from '../../hooks/useGameMap';
import { useRoomArt } from '../../hooks/useRoomArt';
import { useGameTutorial } from '../../hooks/useGameTutorial';
import { useHudPlaces } from '../../hooks/useHudPlaces';
import { useRoundAnchor } from '../../hooks/useRoundAnchor';
import type { SessionView } from '../../hooks/useSessionViews';
import type { SlideOutSlot } from '../../hooks/useSlideOuts';
import type { PopoverAnchor } from '../../lib/popover';
import { documentOf, isElement, isHtmlElement, viewOf } from '../../lib/dom';
import { candidatesOf } from '../../lib/gameArena';
import {
  commandFor,
  diagonalOf,
  diagonalWaits,
  GAME_KEYS,
  gameCommands,
  monstersHere,
  moveKey,
  targetOf,
  type GameCommand
} from '../../lib/gameCommands';
import { PLACE_PATHS, LAIR_PATH, PLAYER_PATH, placeTone } from '../../lib/gameIcons';
import { placeLabel } from '../../lib/gameArena';
import { feedOf, readTo, unreadFor, type FeedStart } from '../../lib/gameTalk';
import { useKeptState } from '../../hooks/useKeptState';
import type { Kept } from '../../lib/sessionMemory';
import { t } from '../../lib/i18n';
import { tuning } from '../../lib/tuning';
import { walkTo } from '../../lib/walkTo';
import AutoBar from './AutoBar';
import CharacterPanel from './CharacterPanel';
import CommandBar from './CommandBar';
import ConsoleBar from './ConsoleBar';
import GameTutorial from './GameTutorial';
import PackPanel from './PackPanel';
import PartyFrames from './PartyFrames';
import PlayerBar from './PlayerBar';
import TalkFeed from './TalkFeed';
import type { NameIndex } from '../../lib/names';
import TargetCard from './TargetCard';
import ViewSwitch from '../ViewSwitch';
import GameWindowSwitch from './GameWindowSwitch';
import HudPiece from './HudPiece';
import WorldCanvas, { type WorldCanvasHandle } from './WorldCanvas';

export interface GameViewProps {
  game: GameViewControls;
  api: Pick<
    IpcApi,
    | 'gameMap'
    | 'onBlock'
    | 'input'
    | 'routeTo'
    | 'walkRoute'
    | 'setAutomationSwitch'
    | 'setThreshold'
    | 'portrait'
    | 'onPortrait'
    | 'copyImage'
    | 'savePortrait'
    | 'roomArt'
    | 'onRoomArt'
  >;
  session: SessionId;
  view: SessionView;
  profile: ProfileSummary | null;
  /** The key bindings, and where a vital bar turns yellow and red for the party's gauges. */
  config: Pick<AppConfig, 'keys'> & {
    ui: Pick<UiConfig, 'vitals'>;
    gameView: Pick<GameViewConfig, 'combatZoom' | 'tutorial' | 'roomArtOpacity'>;
  };
  /** Whether the options file has arrived, so its `gameView.tutorial` is the player's. */
  configKnown: boolean;
  openRouteOn(room: WorldRoom, search: null): void;
  stepBack(session: SessionId, confirmed: number | null): void;
  /** A refusal, said in this character's console. */
  say(session: SessionId, message: string): void;
  /** The Talk card, drawn for the panel `t` opens, with its own close. */
  renderTalk(onClose: () => void): ReactNode;
  /** The panels a name opens: the realm's answer and the Player flyout. */
  openers: Pick<SlideOutSlot, 'inspect' | 'selectPlayer'>;
  /** The console's names for this character, so the talk feed's names open as the console's do. */
  nameIndex: NameIndex | null;
  /** Where this character's talk was last read to, kept while its tab is away. */
  feedStart: Kept<FeedStart>;
  /** Says a change to the view's own windows and pieces in this character's activity log. */
  record(change: string): void;
}

/** The panel open over the map, one at a time: `c`'s or `i`'s. */
type Panel = 'character' | 'pack';

/** The legend: each kind of place the map marks, the lair and a player. */
const LEGEND = ['bank', 'goods', 'temple', 'tavern', 'trainer'] as const;

function GameView({
  game,
  api,
  session,
  view,
  profile,
  config,
  configKnown,
  openRouteOn,
  stepBack,
  say,
  renderTalk,
  openers,
  nameIndex,
  feedStart,
  record
}: GameViewProps) {
  const hud = useHudPlaces(game.windowed, record);
  const { character } = view;
  const { inspect, selectPlayer: openPlayer } = openers;
  const selectPlayer = useCallback(
    (name: string, anchor: PopoverAnchor) => openPlayer(session, name, anchor),
    [openPlayer, session]
  );
  const here = roomAddress(character.room);
  const [detached, setDetached] = useState(false);
  const map = useGameMap(api, session, character.room.map, character.room.number, detached);
  const picture = useRoomArt(api, session);
  const canvas = useRef<WorldCanvasHandle>(null);
  const going = character.combat.engaged || view.walk.status === 'walking';
  const rounds = useRoundAnchor(view.automation.rounds, going);
  const [picked, setPicked] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);
  // Never by itself while the console is open: it would take the caret mid-line.
  // Shut, or none under the view in its own window.
  const consoleOpen = game.console?.open === true;
  const tutorial = useGameTutorial(config.gameView.tutorial, configKnown && !consoleOpen);
  // A frame later, once the tutorial and its hold on the caret are gone.
  const focusHome = useCallback(
    () => viewOf(game.home.current).requestAnimationFrame(() => game.home.current?.focus()),
    [game.home]
  );
  const [fired, setFired] = useState<{ key: string; at: number } | null>(null);
  const pending = useRef<{ first: Direction; timer: number } | null>(null);
  const [talking, setTalking] = useState(false);
  const newest = view.talk[view.talk.length - 1]?.seq ?? 0;
  /*
   * The newest line seen with the panel open, and when the view first came up:
   * the feed shows what came after. Kept per character, so a line that arrived
   * unread is still unread when the tab comes back (todo 20261102-2220-02).
   */
  const [start, setStart] = useKeptState(feedStart, { seen: newest, since: Date.now() });
  const self = character.name ?? profile?.name ?? null;
  // What every HUD piece is handed: where it stands, and whose its own window is.
  const pieces = { hud, owner: self };
  const unread = useMemo(() => unreadFor(view.talk, start, self), [view.talk, start, self]);
  // The file's switches and the session's held ones, as the toolbar draws them.
  const fileSwitches = profile?.switches;
  const held = view.automation.held;
  const switches = useMemo(
    () => (fileSwitches === undefined ? null : automationSwitches(fileSwitches, held)),
    [fileSwitches, held]
  );
  const feed = useMemo(
    () => (talking ? [] : feedOf(view.talk, start)),
    [view.talk, start, talking]
  );
  const setTalk = useCallback(
    (open: boolean) => {
      setTalking(open);
      setStart((was) => readTo(was, newest));
      const home = game.home.current;
      if (open)
        viewOf(home).requestAnimationFrame(() =>
          documentOf(home)
            .querySelector<HTMLElement>('.gv-talk-panel input, .gv-talk-panel textarea')
            ?.focus()
        );
      else game.home.current?.focus();
    },
    [newest, game.home, setStart]
  );
  const closeTalk = useCallback(() => setTalk(false), [setTalk]);
  // Read while open: nothing said meanwhile is left unread.
  useEffect(() => {
    if (talking) setStart((was) => readTo(was, newest));
  }, [talking, newest, setStart]);

  const hereCell = here === null ? undefined : map.byId.get(here);
  const commands = useMemo(
    () => gameCommands({ character, picked, place: hereCell?.icon ?? null, unread }),
    [character, picked, hereCell, unread]
  );
  const target = targetOf(character, picked);

  // A target picked in another room is no target here.
  useEffect(() => setPicked(null), [here]);

  const send = useCallback((line: string) => void api.input(session, `${line}\r`), [api, session]);
  const move = useCallback(
    (direction: Direction) => {
      canvas.current?.follow();
      send(direction);
    },
    [send]
  );

  const run = useCallback(
    (command: GameCommand) => {
      setFired({ key: command.key, at: Date.now() });
      if (command.line !== undefined) {
        send(command.line);
        return;
      }
      switch (command.action) {
        case 'nextTarget': {
          const list = monstersHere(character);
          const at = target === null ? -1 : list.indexOf(target);
          setPicked(list[(at + 1) % list.length] ?? null);
          return;
        }
        case 'run':
          stepBack(session, null);
          return;
        case 'party':
          send('party');
          return;
        case 'character':
        case 'pack': {
          const which = command.action;
          setPanel((open) => (open === which ? null : which));
          return;
        }
        case 'talk':
          setTalk(!talking);
          return;
        case undefined:
          return;
        default: {
          const never: never = command.action;
          return never;
        }
      }
    },
    [character, target, send, stepBack, session, setTalk, talking]
  );

  const flush = useCallback(() => {
    const held = pending.current;
    if (held === null) return;
    window.clearTimeout(held.timer);
    pending.current = null;
    move(held.first);
  }, [move]);
  useEffect(() => () => flush(), [flush]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    // The Talk panel's composer types; its Escape goes back to the map.
    if (isElement(event.target) && event.target.closest('.gv-talk-panel')) {
      if (event.key === GAME_KEYS.back) {
        event.preventDefault();
        closeTalk();
      }
      return;
    }
    if (isHtmlElement(event.target) && event.target.tagName === 'INPUT') return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    // The tutorial reads its own keys; one that reaches here past it acts on nothing.
    if (tutorial.open) {
      if (key === GAME_KEYS.back) {
        event.preventDefault();
        tutorial.close();
      }
      return;
    }
    if (key === GAME_KEYS.help) {
      event.preventDefault();
      tutorial.show();
      return;
    }
    const exits = commands.exits.map((exit) => exit.direction);
    const step = moveKey(key);
    const held = pending.current;
    if (held !== null) {
      const diagonal = step === null ? null : diagonalOf(held.first, step);
      if (diagonal !== null && exits.includes(diagonal)) {
        window.clearTimeout(held.timer);
        pending.current = null;
        event.preventDefault();
        move(diagonal);
        return;
      }
      flush();
    }
    if (key === GAME_KEYS.back) {
      if (panel !== null) setPanel(null);
      else canvas.current?.follow();
      event.preventDefault();
      return;
    }
    if (key === GAME_KEYS.console) {
      event.preventDefault();
      game.openConsole();
      return;
    }
    if (step !== null) {
      event.preventDefault();
      if (diagonalWaits(step, exits)) {
        pending.current = {
          first: step,
          timer: window.setTimeout(() => {
            pending.current = null;
            move(step);
          }, tuning().gameDiagonalMs)
        };
        return;
      }
      move(step);
      return;
    }
    const command = commandFor(commands, key);
    if (command === null) return;
    event.preventDefault();
    run(command);
  };

  const onFoe = useCallback(
    (name: string) => {
      if (picked === name || character.combat.engaged) send(`a ${name}`);
      else setPicked(name);
    },
    [picked, character.combat.engaged, send]
  );
  const onWalk = useCallback(
    (cell: GameCell) => {
      const at = asRoomReference(cell.id);
      if (at !== null)
        walkTo(
          { map: at.map, room: at.room, name: cell.name, exits: [] },
          { api, session, openRouteOn }
        );
    },
    [api, session, openRouteOn]
  );
  const onSwitch = useCallback(
    (name: AutomationSwitch, on: boolean) =>
      void api.setAutomationSwitch(session, name, on).then((refused) => {
        if (refused !== null) say(session, refused);
      }),
    [api, session, say]
  );
  const onThreshold = useCallback(
    (which: HudThreshold, value: number) =>
      void api.setThreshold(session, which, value).then((refused) => {
        if (refused !== null) say(session, refused);
      }),
    [api, session, say]
  );

  const stops = useMemo(() => new Set(view.loop.remainingStops), [view.loop.remainingStops]);
  const finds = useMemo(() => roomsWithFinds(view.finds), [view.finds]);
  // The ways, not a shop's stock; each drawn where it is believable (`drawFound`).
  const found = useMemo(
    () =>
      view.learned
        .filter(isFoundWay)
        .map((one) => ({ from: one.from, to: one.to, command: one.command })),
    [view.learned]
  );
  const players = useMemo(
    () =>
      Object.values(view.players).flatMap((record) =>
        record.lastRoom === null || record.lastRoomAt === null
          ? []
          : [{ name: record.name, room: record.lastRoom, at: record.lastRoomAt }]
      ),
    [view.players]
  );
  const candidates = useMemo(() => candidatesOf(character), [character]);
  const bound = useMemo(() => {
    const out: Partial<Record<Direction, string>> = {};
    // The character's own keys over Global's (todo 134).
    for (const [chord, line] of Object.entries(profile?.keys ?? config.keys)) {
      const direction = asDirection(line);
      if (direction !== null) out[direction] ??= chord;
    }
    return out;
  }, [config.keys, profile]);

  return (
    <div
      aria-label={game.windowed ? t('game.windowAria') : t('game.aria')}
      className="gv-root"
      data-console={consoleOpen ? 'open' : 'shut'}
      data-panel={panel ?? undefined}
      data-talk={talking ? 'open' : undefined}
      data-owns-enter="true"
      onKeyDown={onKeyDown}
      onPointerDownCapture={(event) => {
        // A press on the map goes back to command mode; the console's own bar keeps it open.
        if (consoleOpen && !(isElement(event.target) && event.target.closest('.gv-console-bar')))
          game.console?.shutConsole();
      }}
      ref={game.home}
      tabIndex={-1}
    >
      <WorldCanvas
        api={api}
        candidates={candidates}
        character={character}
        finds={finds}
        found={found}
        here={here}
        hpLines={config.ui.vitals.hp}
        combatZoom={config.gameView.combatZoom}
        map={map}
        onDetached={setDetached}
        onExit={move}
        onFoe={onFoe}
        onWalk={onWalk}
        picked={picked}
        picture={picture}
        roomArtOpacity={config.gameView.roomArtOpacity}
        players={players}
        ref={canvas}
        rounds={rounds}
        session={session}
        stops={stops}
        trail={view.walk.path}
      />
      <HudPiece {...pieces} piece="player">
        <PlayerBar
          character={character}
          profileName={profile?.name ?? null}
          restBelow={profile?.restBelow ?? null}
          runBelow={profile?.runBelow ?? null}
          statsBase={view.statsBase}
        />
      </HudPiece>
      {/* In its own window the switch brings it back here; in this one, it offers the classic view and the own window. */}
      <div className="gv-switches">
        {!game.windowed && <ViewSwitch className="gv-chip" game onToggle={game.toggle} />}
        <GameWindowSwitch
          onToggle={game.windowed ? game.toggle : game.toggleWindow}
          windowed={game.windowed}
        />
      </div>
      <HudPiece {...pieces} piece="legend">
        <div className="gv-hud gv-legend" aria-hidden="true">
          {LEGEND.map((icon) => (
            <span key={icon}>
              <svg data-tone={placeTone(icon)} viewBox="0 0 24 24">
                <path d={PLACE_PATHS[icon]} fillRule="evenodd" />
              </svg>
              {icon === 'goods' ? t('game.legend.shops') : placeLabel(icon)}
            </span>
          ))}
          <span>
            <svg data-tone="lair" viewBox="0 0 24 24">
              <path d={LAIR_PATH} fillRule="evenodd" />
            </svg>
            {t('game.legend.lair')}
          </span>
          <span>
            <svg data-tone="player" viewBox="0 0 24 24">
              <path d={PLAYER_PATH} fillRule="evenodd" />
            </svg>
            {t('game.legend.player')}
          </span>
        </div>
      </HudPiece>
      <HudPiece {...pieces} piece="autos">
        <AutoBar
          onSwitch={onSwitch}
          onThreshold={onThreshold}
          restBelow={profile?.restBelow ?? null}
          runBelow={profile?.runBelow ?? null}
          switches={switches}
        />
      </HudPiece>
      <HudPiece {...pieces} piece="target">
        <TargetCard character={character} inspect={inspect} target={target} />
      </HudPiece>
      <HudPiece {...pieces} piece="party">
        <PartyFrames
          character={character}
          inspect={inspect}
          onSelect={selectPlayer}
          players={view.players}
        />
      </HudPiece>
      <HudPiece {...pieces} piece="commands">
        <CommandBar
          bound={bound}
          commands={commands}
          fired={fired === null ? null : `${fired.key}`}
          key={fired?.at ?? 0}
          onCommand={run}
          onMove={move}
        />
      </HudPiece>
      <HudPiece {...pieces} piece="zoom">
        <div className="gv-hud gv-glass gv-zoom">
          <button
            aria-label={t('game.map.zoomIn')}
            onClick={() => canvas.current?.zoom(1.25)}
            type="button"
          >
            +
          </button>
          <button
            aria-label={t('game.map.zoomOut')}
            onClick={() => canvas.current?.zoom(1 / 1.25)}
            type="button"
          >
            −
          </button>
          <button
            aria-label={t('game.map.home')}
            data-on={detached ? 'true' : undefined}
            onClick={() => canvas.current?.follow()}
            type="button"
          >
            ◎
          </button>
          <button aria-label={t('game.tutorial.aria')} onClick={tutorial.show} type="button">
            ?
          </button>
          {Object.keys(hud.places).length > 0 && (
            <button
              aria-label={t('game.hud.resetAll')}
              data-action="hud-reset"
              onClick={hud.resetAll}
              title={t('game.hud.resetAll')}
              type="button"
            >
              ⟲
            </button>
          )}
        </div>
      </HudPiece>
      {panel === 'character' && (
        <HudPiece {...pieces} onWindowClosed={closePanel} piece="character">
          <CharacterPanel
            api={api}
            character={character}
            inspect={inspect}
            onClose={closePanel}
            session={session}
          />
        </HudPiece>
      )}
      {panel === 'pack' && (
        <HudPiece {...pieces} onWindowClosed={closePanel} piece="pack">
          <PackPanel character={character} inspect={inspect} onClose={closePanel} />
        </HudPiece>
      )}
      <HudPiece {...pieces} piece="talkFeed">
        <TalkFeed
          index={nameIndex}
          inspect={inspect}
          lines={feed}
          onSelect={selectPlayer}
          self={self}
          unread={unread}
        />
      </HudPiece>
      {talking && (
        <HudPiece {...pieces} onWindowClosed={closeTalk} piece="talkPanel">
          <div className="gv-hud gv-talk-panel" data-owns-keys="true">
            {renderTalk(closeTalk)}
          </div>
        </HudPiece>
      )}
      {tutorial.open && <GameTutorial onClosed={focusHome} tutorial={tutorial} />}
      {game.console !== null && (
        <ConsoleBar
          dock={game.console.dock}
          open={game.console.open}
          opacity={game.console.opacity}
          setDock={game.console.setDock}
          setOpacity={game.console.setOpacity}
          moveTo={game.console.moveTo}
          openConsole={game.console.openConsole}
          record={record}
        />
      )}
    </div>
  );
}

export default memo(GameView);
