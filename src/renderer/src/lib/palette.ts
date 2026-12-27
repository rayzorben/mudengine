/**
 * The command palette's list: every command, each a label, a hint (often the
 * chord) and what it runs, as a pure function of what the commands read.
 *
 * Out of `App` (todo 732), which keeps it in one `useMemo` whose dependency
 * list is the rule for when the list is rebuilt: keyed by value, never on
 * `views` (`mudengine-ui` › *The window redraws what changed*). Every `t()`
 * here is a literal call, which is what `i18n-coverage.test.ts` reads.
 */
import type { RailSide } from '../components/TabRail';
import type { TerminalHandle } from '../components/TerminalView';
import {
  cardLabel,
  hidesWhenEmpty,
  HIDES_WHEN_EMPTY,
  isConsoleCard,
  type CardId,
  type CardLayoutApi
} from './cards';
import type { NamedLayoutsApi, RailLayoutsApi } from './cardLayouts';
import { t } from './i18n';
import type { HeldLoop } from './loops';
import type { Command } from './paletteCommand';
import { chord, clientChord } from './platform';
import { characterNameOf, closedCharacters, ownTabs } from './roster';
import { CONSOLE_COLUMNS as MIN_COLUMNS, type PaneFlow } from './splitter';
import type { UseTheme } from './theme';
import { tuning } from './tuning';
import type { UiStylePick } from './uiStyle';
import {
  DENSITY_PREFERENCES,
  targetFromServer,
  type CardsSide,
  type Density,
  type DensityPreference,
  type MapStyle,
  type Server
} from '@shared/config';
import {
  NO_SESSION,
  type IpcApi,
  type ProfileSummary,
  type Revealed,
  type SessionId,
  type SessionSummary
} from '@shared/ipc';
import { TAB_KEYS } from '@shared/keys';
import { CONSOLE_PALETTES, TERMINAL_THEMES, THEME_PREFERENCES, THEMES } from '@shared/themes';
import type { ConnectionState, ConnectionTarget } from '@shared/types';
import { UI_STYLE_LABEL, UI_STYLES } from '@shared/uiStyles';
import type { Switch } from './switch';

/** The bridge calls a command makes, and nothing else of it. */
export type PaletteApi = Pick<
  IpcApi,
  | 'host'
  | 'loadProfile'
  | 'popOut'
  | 'popIn'
  | 'gatherWindows'
  | 'startLoop'
  | 'listGangShops'
  | 'sortGanghouse'
  | 'stopMoving'
  | 'revealConfig'
  | 'revealProfiles'
  | 'revealLogs'
  | 'saveDebug'
  | 'copyText'
>;

/** What a command does to the console on screen. */
export type PaletteTerminal = Pick<TerminalHandle, 'notice' | 'jumpToLatest' | 'focus'>;

/** Everything the list is built from. `App` gathers it inside the memo. */
export interface PaletteDeps {
  api: PaletteApi;
  /** The character on screen, or `NO_SESSION`. */
  session: SessionId;
  sessions: readonly Pick<SessionSummary, 'id' | 'name' | 'remote'>[];
  profiles: readonly Pick<ProfileSummary, 'id' | 'name' | 'loaded' | 'target'>[];
  servers: readonly Server[];
  /** Each character's connection phase, keyed by value (`phasesKey`). */
  phases: Partial<Record<SessionId, ConnectionState['phase']>>;
  hasTabs: boolean;
  connected: boolean;
  inGame: boolean;
  /** Whether the shown character is on track, routing or looping (`Movement.onTrack`). */
  moving: boolean;
  loops: readonly HeldLoop[];
  configPath: string;
  loggingEnabled: boolean;
  railOpen: boolean;
  debugOpen: boolean;
  /** Whether the help page is up (todo 75). */
  helpOpen: boolean;
  hud: Switch;
  setHud(value: Switch): void;
  /** Each line's time at the console's right edge (`terminal.timestamps`). */
  timestamps: Switch;
  setTimestamps(value: Switch): void;
  density: Density;
  densityPreference: DensityPreference;
  chooseDensity(preference: DensityPreference): void;
  /** Whether the game view is shown rather than the classic one (todo 140). */
  gameView: boolean;
  toggleGameView(): void;
  /** Whether the game view is in a window of its own beside the classic view (user, 2026-12-08). */
  gameWindow: boolean;
  toggleGameWindow(): void;
  theme: Pick<
    UseTheme,
    'theme' | 'preference' | 'consolePreference' | 'cycle' | 'choose' | 'chooseConsole'
  >;
  /** The theme picker, shown or put away. */
  toggleThemes(): void;
  /** How the cards, tabs and bars are drawn (`ui.style`). */
  uiStyle: UiStylePick['uiStyle'];
  chooseUiStyle: UiStylePick['chooseUiStyle'];
  tabSide: RailSide;
  setTabSide(side: RailSide): void;
  /** Whether a side tab rail hides until the pointer reaches it (`ui.tabsAutoHide`). */
  tabsAutoHide: Switch;
  setTabsAutoHide(value: Switch): void;
  /** How every map draws its rooms (`ui.mapStyle`), saved to the options file. */
  mapStyle: MapStyle;
  /** Resolves to why main refused the save, or null. */
  setMapStyle(style: MapStyle): Promise<string | null>;
  /** Which side of the console the card rail sits on (`ui.cards`). */
  railSide: CardsSide;
  setRailSide(side: CardsSide): void;
  panes: readonly SessionId[];
  paneFlow: PaneFlow;
  addPane(id: SessionId): void;
  closePane(): void;
  turnPanes(next: PaneFlow): void;
  cards: Pick<
    CardLayoutApi,
    'show' | 'away' | 'isShown' | 'settingsOf' | 'setSettings' | 'floats' | 'rolled' | 'reset'
  >;
  /** Auto layout and the saved card layouts. */
  layouts: {
    auto: RailLayoutsApi['auto'];
    named: Pick<NamedLayoutsApi, 'layouts' | 'shown' | 'apply'>;
  };
  widths: {
    columns: number | null;
    tabs: number | null;
    above: number | null;
    below: number | null;
    reset(): void;
  };
  openSettings(): void;
  manageServers(): void;
  editGlobal(): void;
  editDefaults(): void;
  toggleConnection(): void;
  connect(target: ConnectionTarget): void;
  showSession(id: SessionId): void;
  closeSession(id: SessionId): void;
  openRoute(): void;
  openBuilder(): void;
  /** Opens the builder and its chooser for MegaMUD path files. */
  openImport(): void;
  openSearch(): void;
  toggleRail(): void;
  toggleDebug(): void;
  toggleHelp(): void;
  /** Shows a character's drawn portrait whole over the window. */
  viewPortrait(session: SessionId): void;
  /** Asks the channel and opens the update panel; null on a host that does not update itself. */
  checkForUpdates: (() => void) | null;
  toggleLoops(): void;
  /** The Search the area, Cash run and Find a monster dialogs, for the shown character. */
  trips: TripOpens;
  reveal(ask: () => Promise<Revealed>): void;
  /** The console on screen, read when a command runs. */
  terminal(): PaletteTerminal | null;
  /** A sentence into one character's console: a refusal, said where it applies. */
  say(session: SessionId, message: string): void;
}

/** The trip dialogs' openers, each for the shown character; nothing without one. */
export interface TripOpens {
  areaSearch(): void;
  cashRun(): void;
  /** On the monster named, or empty for the bare command. */
  findMob(name?: string): void;
}

/**
 * What the list is rebuilt on: every field it is handed, and the fields of the
 * two groups `App` builds fresh each render (`theme`, `widths`) in place of
 * the groups, which would rebuild it every render. By construction, so a value
 * the list reads cannot be left out of its memo (todo 754: five were). Every
 * field is therefore a value or a stable callback, and the shape never varies.
 */
export function paletteKeys(deps: PaletteDeps): readonly unknown[] {
  const { theme, widths, ...rest } = deps;
  return [...Object.values(rest), ...Object.values(theme), ...Object.values(widths)];
}

/**
 * A filesystem path shortened for a hint: the home directory as `~`, and the
 * middle elided once the whole thing outgrows a palette row. The two ends are
 * what identify a path — where it lives and what it is called.
 */
function shortPath(full: string, limit = 44): string {
  const home = /^\/home\/[^/]+|^\/Users\/[^/]+/.exec(full)?.[0];
  const tilde = home ? `~${full.slice(home.length)}` : full;
  if (tilde.length <= limit) return tilde;
  const parts = tilde.split('/');
  const tail = parts.slice(-2).join('/');
  const head = parts.slice(0, 2).join('/');
  return `${head}/…/${tail}`;
}

export function paletteCommands(deps: PaletteDeps): Command[] {
  const shownName = characterNameOf(deps.sessions, deps.session);
  // Each section's commands in the order they are read: what is done most, first.
  return [
    ...goCommands(deps),
    ...loopCommands(deps),
    ...gearCommands(deps),
    ...characterCommands(deps, shownName),
    ...lookCommands(deps),
    ...cardCommands(deps),
    ...settingsCommands(deps),
    ...helpCommands(deps)
  ];
}

/** Getting to a room, a monster or a place to hunt. */
function goCommands(deps: PaletteDeps): Command[] {
  const { api, session, cards } = deps;
  return [
    /*
     * One stop, for a route or a loop, and only while one is under way: for a
     * character standing still it would do nothing.
     */
    ...(deps.moving
      ? [
          {
            id: 'move:stop',
            icon: 'stop' as const,
            label: t('palette.navigate.moveStopLabel'),
            detail: t('palette.navigate.moveStopDetail'),
            section: 'go' as const,
            keywords: ['loop', 'walk', 'route', 'stop', 'halt', 'move', 'pause'],
            run: () => void api.stopMoving(session)
          }
        ]
      : []),
    {
      id: 'route',
      icon: 'route',
      label: t('palette.navigate.routeLabel'),
      detail: t('palette.navigate.routeDetail'),
      hint: chord('G'),
      section: 'go',
      keywords: ['route', 'go', 'goto', 'travel', 'directions', 'map'],
      // The panel takes the caret itself.
      movesFocus: true,
      run: deps.openRoute
    },
    /*
     * Walking a monster's lairs until it is seen (`MobFinder`). A typed
     * monster's name also offers it as a *Found* row (`paletteFind`).
     */
    {
      id: 'find:mob',
      icon: 'sword',
      label: t('palette.navigate.findMobLabel'),
      detail: t('palette.navigate.findMobDetail'),
      section: 'go',
      keywords: ['find', 'monster', 'mob', 'lair', 'where', 'regen', 'boss', 'look for'],
      movesFocus: true,
      run: () => deps.trips.findMob()
    },
    /*
     * Walking every room near the character and searching each (`AreaSearch`).
     * Not `find`: that word is the console search's.
     */
    {
      id: 'area:search',
      icon: 'eye',
      label: t('palette.navigate.areaSearchLabel'),
      detail: t('palette.navigate.areaSearchDetail'),
      section: 'go',
      keywords: ['area', 'rooms', 'hidden', 'secret', 'explore', 'nearby', 'sweep'],
      movesFocus: true,
      run: deps.trips.areaSearch
    },
    // Brings the Hunting card out, which asks main for the realm's loops and lairs as priced.
    {
      id: 'hunt:where',
      icon: 'crosshair',
      label: t('palette.navigate.huntLabel'),
      detail: t('palette.navigate.huntDetail'),
      section: 'go',
      keywords: ['hunt', 'hunting', 'where', 'lair', 'exp', 'experience', 'grind', 'rate', 'spot'],
      run: () => cards.show('hunting')
    }
  ];
}

/** Starting a loop, and making one. */
function loopCommands(deps: PaletteDeps): Command[] {
  const { api, session } = deps;
  return [
    /*
     * Not `route`: that word is the route panel's, and this one is pinned, so
     * where both matched alike Enter on `route` opened the loops.
     */
    {
      id: 'loop:open',
      icon: 'loop',
      label: t('loops.paletteLabel'),
      detail: t('palette.navigate.loopsDetail'),
      hint: chord('L'),
      section: 'loops',
      keywords: ['loop', 'loops', 'grind', 'walk', 'shelf', 'megamud', 'area'],
      movesFocus: true,
      // Through the toggle, so the "a character exists" guard is stated once.
      run: deps.toggleLoops
    },
    /*
     * The loops this character holds, asked of the session: a profile's own
     * `automation.loops` replaces the global list.
     */
    ...deps.loops.map((loop) => ({
      id: `loop:${loop.name}`,
      icon: 'loop' as const,
      label: t('palette.navigate.loopLabel', { loopName: loop.name }),
      hint:
        loop.stops === 1
          ? t('palette.navigate.loopStopsHint.one', { stopCount: loop.stops })
          : t('palette.navigate.loopStopsHint.many', { stopCount: loop.stops }),
      section: 'loops' as const,
      choice: { list: 'loops' as const, name: loop.name },
      keywords: ['loop', 'grind', 'walk', 'start'],
      run: () => {
        void api.startLoop(session, loop.name).then((refused) => {
          if (refused) deps.say(session, refused);
        });
      }
    })),
    // Its id is not `loop:…`, which a file may pin whole (`loop:*`).
    {
      id: 'builder:open',
      icon: 'flag',
      label: t('palette.navigate.buildLabel'),
      detail: t('palette.navigate.buildDetail'),
      section: 'loops',
      keywords: ['build', 'create', 'draw', 'make', 'new', 'waypoint', 'path', 'editor'],
      run: deps.openBuilder
    },
    // MegaMUD's recorded paths into the builder, drawn on the map before they are filed.
    {
      id: 'builder:import',
      icon: 'upload',
      label: t('palette.navigate.importLabel'),
      detail: t('palette.navigate.importDetail'),
      section: 'loops',
      keywords: ['import', 'megamud', 'mega', 'mp', 'path', 'paths', 'loop', 'load', 'file'],
      run: deps.openImport
    }
  ];
}

/** What to wear, what to sell, and the cash. */
function gearCommands(deps: PaletteDeps): Command[] {
  const { api, session, cards } = deps;
  return [
    {
      id: 'gear:what',
      icon: 'shirt',
      label: t('palette.navigate.gearLabel'),
      detail: t('palette.navigate.gearDetail'),
      section: 'gear',
      keywords: ['gear', 'kit', 'armour', 'armor', 'weapon', 'buy', 'shop', 'slot', 'upgrade'],
      run: () => cards.show('gear')
    },
    // The Inventory card, whose Sell face picks what to sell and walks the shops.
    {
      id: 'sell:items',
      icon: 'bag',
      label: t('palette.navigate.sellLabel'),
      detail: t('palette.navigate.sellDetail'),
      section: 'gear',
      keywords: ['sell', 'auto', 'autosell', 'sale', 'shop', 'loot', 'inventory', 'floor', 'cash'],
      run: () => cards.show('inventory')
    },
    {
      id: 'cash:run',
      icon: 'coins',
      label: t('palette.navigate.cashRunLabel'),
      detail: t('palette.navigate.cashRunDetail'),
      section: 'gear',
      keywords: ['cash', 'coins', 'money', 'bank', 'deposit', 'token', 'loop', 'gold', 'plat'],
      movesFocus: true,
      run: deps.trips.cashRun
    },
    ...(session === NO_SESSION
      ? []
      : [
          // Walking every gang house shop and typing `list` in each (`ShopCatalog`).
          {
            id: 'shops:list-gang',
            icon: 'fileText' as const,
            label: t('palette.navigate.gangShopsLabel'),
            detail: t('palette.navigate.gangShopsDetail'),
            section: 'gear' as const,
            keywords: ['gang', 'ganghouse', 'house', 'shop', 'list', 'catalog', 'stock', 'road'],
            run: () => {
              void api.listGangShops(session).then((refused) => {
                if (refused) deps.say(session, refused);
              });
            }
          },
          // Sorting the ganghouse the character stands in, room by room (`HouseSort`).
          {
            id: 'house:sort',
            icon: 'door' as const,
            label: t('palette.navigate.sortHouseLabel'),
            detail: t('palette.navigate.sortHouseDetail'),
            section: 'gear' as const,
            keywords: [
              'gang',
              'ganghouse',
              'house',
              'sort',
              'tidy',
              'organise',
              'organize',
              'gear'
            ],
            run: () => {
              void api.sortGanghouse(session).then((refused) => {
                if (refused) deps.say(session, refused);
              });
            }
          }
        ])
  ];
}

/** Which character is shown, its connection and its window. */
function characterCommands(deps: PaletteDeps, shownName: string): Command[] {
  const { api, session, sessions, connected } = deps;
  const own = ownTabs(sessions);
  return [
    ...sessions
      .filter((entry) => entry.id !== session)
      .map((entry) => {
        const status = deps.phases[entry.id] ?? t('palette.character.showIdleStatus');
        // `Alt 1` to `Alt 9` go by a character's place among the rail's own tabs.
        const tabKey = TAB_KEYS[own.indexOf(entry)];
        return {
          id: `show:${entry.id}`,
          icon: 'user' as const,
          label: t('palette.character.showLabel', { characterName: entry.name }),
          hint:
            tabKey === undefined
              ? status
              : t('palette.character.showKeyHint', { status, chord: clientChord(tabKey) }),
          section: 'characters' as const,
          choice: { list: 'characters' as const, name: entry.name },
          run: () => deps.showSession(entry.id)
        };
      }),
    ...closedCharacters(deps.profiles).map((profile) => ({
      id: `open:${profile.id}`,
      icon: 'login' as const,
      label: t('palette.character.openLabel', { characterName: profile.name }),
      hint: `${profile.target.host}:${profile.target.port}`,
      section: 'characters' as const,
      choice: { list: 'closed' as const, name: profile.name },
      run: () => void api.loadProfile(profile.id)
    })),
    // Named, because with several characters loaded "connect" is the one on screen.
    {
      id: 'connection',
      icon: connected ? 'unplug' : 'play',
      label: connected
        ? t('palette.character.disconnectLabel', { characterName: shownName })
        : t('palette.character.connectLabel', { characterName: shownName }),
      detail: connected
        ? t('palette.character.disconnectDetail')
        : t('palette.character.connectDetail'),
      // Connected, it names Ctrl Q, the key that only hangs up.
      hint: connected ? chord('Q') : chord('Enter'),
      section: 'characters',
      // Words for what a press does now, so `hangup` never dials. Not `logoff`: `logon` is one letter off it.
      keywords: connected ? ['hangup', 'leave'] : ['login', 'logon', 'reconnect', 'dial'],
      run: deps.toggleConnection
    },
    // Saved realms, so the common case is not retyping a host and port.
    ...deps.servers.map((server) => ({
      id: `server:${server.name}`,
      icon: 'server' as const,
      label: t('palette.character.connectRealmLabel', { realmName: server.name }),
      hint: `${server.host}:${server.port}`,
      section: 'characters' as const,
      choice: { list: 'realms' as const, name: server.name },
      run: () => deps.connect(targetFromServer(server))
    })),
    // The shown character's, as on the Self card; before it is drawn the viewer says why.
    ...(session === NO_SESSION
      ? []
      : [
          {
            id: 'portrait:view',
            icon: 'user' as const,
            label: t('palette.view.portraitLabel'),
            detail: t('palette.view.portraitDetail'),
            section: 'characters' as const,
            keywords: ['portrait', 'picture', 'profile', 'image', 'avatar', 'drawing'],
            movesFocus: true,
            run: () => deps.viewPortrait(session)
          }
        ]),
    /*
     * Moving a character to a window of its own, and back; no socket is
     * touched. Withheld in a browser tab, which has no second window: main
     * refuses each there, and a command that does nothing is worse than none.
     */
    ...(deps.hasTabs && api.host !== 'web'
      ? [
          {
            id: 'popout',
            icon: 'popout' as const,
            label: t('palette.character.popoutLabel', { characterName: shownName }),
            detail: t('palette.character.popoutDetail'),
            keywords: ['separate', 'detach', 'monitor'],
            hint: sessions.length > 1 ? undefined : t('palette.character.popoutOnlyHint'),
            section: 'characters' as const,
            movesFocus: true,
            run: () => {
              void api.popOut(session).then((refused) => {
                if (refused !== null) deps.terminal()?.notice(refused);
              });
            }
          },
          {
            id: 'popin',
            icon: 'popin' as const,
            label: t('palette.character.popinLabel', { characterName: shownName }),
            detail: t('palette.character.popinDetail'),
            section: 'characters' as const,
            run: () => {
              void api.popIn(session);
            }
          },
          // Main does this: a window knows only the characters it holds tabs for.
          {
            id: 'gather',
            icon: 'users' as const,
            label: t('palette.character.gatherLabel'),
            detail: t('palette.character.gatherDetail'),
            keywords: ['gather', 'windows', 'back'],
            section: 'characters' as const,
            run: () => {
              void api.gatherWindows();
            }
          }
        ]
      : []),
    ...(deps.hasTabs
      ? [
          {
            id: 'close',
            icon: 'close' as const,
            label: t('palette.character.closeLabel', { characterName: shownName }),
            detail: t('palette.character.closeDetail'),
            hint: connected ? t('palette.character.closeDisconnectFirstHint') : undefined,
            section: 'characters' as const,
            run: () => deps.closeSession(session)
          }
        ]
      : [])
  ];
}

/** The colors, the console, the map's drawing and the game view. */
function lookCommands(deps: PaletteDeps): Command[] {
  const themes = deps.theme;
  return [
    {
      id: 'themes',
      icon: 'theme',
      label: t('palette.view.themePickerLabel'),
      detail: t('palette.view.themePickerDetail'),
      hint:
        themes.preference === 'system'
          ? t('palette.view.themeCycleSystemHint', { themeLabel: themes.theme.label })
          : themes.theme.label,
      keywords: ['theme', 'colour', 'color', 'scheme', 'appearance', 'dark', 'light'],
      section: 'look',
      run: deps.toggleThemes
    },
    {
      id: 'theme',
      icon: 'theme',
      label: t('palette.view.themeCycleLabel'),
      section: 'look',
      searchOnly: true,
      keywords: ['colour', 'color', 'next'],
      run: themes.cycle
    },
    // One command per theme, found by its own name; the picker is where they are looked through.
    ...THEME_PREFERENCES.filter((entry) => entry !== themes.preference).map((entry) => ({
      id: `theme:${entry}`,
      icon: 'theme' as const,
      label:
        entry === 'system'
          ? t('palette.view.themeFollowSystemLabel')
          : t('palette.view.themeLabel', { themeLabel: THEMES[entry].label }),
      hint: entry === 'system' ? t('palette.view.themeSystemHint') : THEMES[entry].appearance,
      keywords: ['theme', 'colour', 'color', 'scheme', 'appearance'],
      section: 'look' as const,
      searchOnly: true,
      run: () => themes.choose(entry)
    })),
    ...UI_STYLES.map((entry) => {
      const name = UI_STYLE_LABEL[entry];
      return {
        id: `style:${entry}`,
        icon: 'theme' as const,
        label: t('palette.view.uiStyleLabel', { styleLabel: name }),
        section: 'look' as const,
        choice: { list: 'styles' as const, name, current: entry === deps.uiStyle },
        keywords: ['style', 'look', 'skin', 'appearance', 'theme'],
        run: () => deps.chooseUiStyle(entry)
      };
    }),
    ...CONSOLE_PALETTES.map((entry) => {
      const name =
        entry === 'theme'
          ? t('settings.client.appearance.consolePaletteFollow')
          : TERMINAL_THEMES[entry].label;
      return {
        id: `console:${entry}`,
        icon: 'terminal' as const,
        label: t('palette.view.consolePaletteLabel', { paletteLabel: name }),
        hint: entry === 'theme' ? undefined : TERMINAL_THEMES[entry].appearance,
        keywords: ['console', 'terminal', 'palette', 'ansi', 'colour', 'color'],
        section: 'look' as const,
        choice: { list: 'console' as const, name, current: entry === themes.consolePreference },
        run: () => themes.chooseConsole(entry)
      };
    }),
    ...DENSITY_PREFERENCES.map((entry) => {
      const name = densityName(entry);
      return {
        id: `density:${entry}`,
        icon: 'density' as const,
        label: t('palette.view.densityLabel', { density: name }),
        hint: entry === 'auto' ? densityName(deps.density) : undefined,
        section: 'look' as const,
        choice: { list: 'density' as const, name, current: entry === deps.densityPreference },
        keywords: ['density', 'spacing', 'size'],
        run: () => deps.chooseDensity(entry)
      };
    }),
    {
      id: 'timestamps',
      icon: 'stopwatch',
      label:
        deps.timestamps === 'on'
          ? t('palette.view.hideTimestampsLabel')
          : t('palette.view.showTimestampsLabel'),
      detail: t('palette.view.timestampsDetail'),
      section: 'look',
      keywords: ['timestamp', 'time', 'clock', 'when', 'sent', 'received'],
      run: () => deps.setTimestamps(deps.timestamps === 'on' ? 'off' : 'on')
    },
    {
      id: 'search',
      icon: 'search',
      label: t('palette.navigate.searchLabel'),
      detail: t('palette.navigate.searchDetail'),
      hint: chord('F'),
      section: 'look',
      keywords: ['find', 'search', 'backscroll', 'scrollback', 'history'],
      // The bar takes the caret itself, so the automatic return would fight it.
      movesFocus: true,
      run: deps.openSearch
    },
    {
      id: 'jump',
      icon: 'jumpDown',
      label: t('palette.view.jumpLabel'),
      detail: t('palette.view.jumpDetail'),
      hint: chord('L', true),
      section: 'look',
      keywords: ['bottom', 'end', 'newest', 'scroll', 'down'],
      run: () => deps.terminal()?.jumpToLatest()
    },
    // Every way out of the palette but a dialog's puts the caret there already.
    {
      id: 'focus',
      icon: 'terminal',
      label: t('palette.view.focusLabel'),
      section: 'look',
      searchOnly: true,
      keywords: ['focus', 'terminal', 'console', 'caret', 'cursor'],
      run: () => deps.terminal()?.focus()
    },
    {
      id: 'mapstyle',
      icon: 'footsteps',
      label:
        deps.mapStyle === 'compass'
          ? t('palette.view.mapStyleOldLabel')
          : t('palette.view.mapStyleNewLabel'),
      detail: t('palette.view.mapStyleDetail'),
      keywords: ['map', 'old', 'new', 'classic', 'compass', 'style', 'rooms', 'exits'],
      section: 'look',
      // Every map follows the options file; a save main refused is said in the console.
      run: () => {
        void deps
          .setMapStyle(deps.mapStyle === 'compass' ? 'classic' : 'compass')
          .then((refused) => {
            if (refused !== null) deps.terminal()?.notice(refused);
          });
      }
    },
    {
      id: 'game-view',
      icon: 'enlarge',
      label: deps.gameView ? t('palette.view.classicViewLabel') : t('palette.view.gameViewLabel'),
      detail: deps.gameView
        ? t('palette.view.classicViewDetail')
        : t('palette.view.gameViewDetail'),
      section: 'look',
      keywords: ['game', 'view', 'map', 'world', 'classic', 'interface', 'hud', 'arena'],
      // The view that comes up places the caret itself (`useGameView`).
      movesFocus: true,
      run: deps.toggleGameView
    },
    {
      id: 'game-window',
      icon: 'popout',
      label: deps.gameWindow
        ? t('palette.view.closeGameWindowLabel')
        : t('palette.view.gameWindowLabel'),
      detail: t('palette.view.gameWindowDetail'),
      section: 'look',
      keywords: ['game', 'view', 'window', 'monitor', 'screen', 'side', 'both', 'pop'],
      // The window that opens places the caret itself (`GameWindow`).
      movesFocus: true,
      run: deps.toggleGameWindow
    }
  ];
}

/** What stands around the console: the cards, the tabs and the panes. */
function cardCommands(deps: PaletteDeps): Command[] {
  const { cards, layouts, panes, paneFlow, tabSide, widths } = deps;
  return [
    /*
     * Bringing a card back. Only the ones put away; never the console, which
     * the classic layout keeps put away and the card desktop never does.
     */
    ...cards.away
      .filter((id: CardId) => !isConsoleCard(id))
      .map((id: CardId) => ({
        id: `card:${id}`,
        icon: 'plus' as const,
        label: t('palette.layout.showCardLabel', { cardName: cardLabel(id) }),
        section: 'cards' as const,
        choice: { list: 'cards' as const, name: cardLabel(id) },
        run: () => cards.show(id)
      })),
    {
      id: 'cards:auto-layout',
      icon: 'sparkle',
      label: t('palette.layout.autoLayoutLabel'),
      detail: t('palette.layout.autoLayoutDetail'),
      keywords: ['auto', 'layout', 'arrange', 'fit', 'tidy', 'rail', 'cards', 'size'],
      section: 'cards',
      run: layouts.auto.run
    },
    ...(layouts.auto.canUndo
      ? [
          {
            id: 'cards:auto-layout-undo',
            icon: 'undo' as const,
            label: t('cards.autoLayout.undo'),
            detail: t('palette.layout.autoLayoutUndoDetail'),
            keywords: ['undo', 'auto', 'layout', 'rail', 'cards'],
            section: 'cards' as const,
            run: layouts.auto.undo
          }
        ]
      : []),
    ...layouts.named.layouts.map((entry) => ({
      id: `cards:layout:${entry.name}`,
      icon: 'layout' as const,
      label: t('palette.layout.namedLayoutLabel', { layoutName: entry.name }),
      keywords: ['layout', 'saved', 'rail', 'cards'],
      section: 'cards' as const,
      choice: {
        list: 'layouts' as const,
        name: entry.name,
        current: entry.name === layouts.named.shown
      },
      run: () => layouts.named.apply(entry.name)
    })),
    /*
     * The switch each card's own gear carries. Only for a card on screen: one
     * put away has a row above that brings it back.
     */
    ...(Object.keys(HIDES_WHEN_EMPTY) as CardId[])
      .filter((id) => cards.isShown(id))
      .map((id) => {
        const hides = hidesWhenEmpty(cards.settingsOf(id), id);
        const label = hides
          ? t('palette.layout.cardAlwaysLabel', { cardName: cardLabel(id) })
          : t('palette.layout.cardHideEmptyLabel', { cardName: cardLabel(id) });
        return {
          id: `card:${id}:autohide`,
          icon: hides ? ('eye' as const) : ('eyeOff' as const),
          label,
          keywords: ['card', 'hide', 'empty', 'autohide', 'show'],
          section: 'cards' as const,
          choice: { list: 'emptyCards' as const, name: label },
          // Cleared where it agrees with the card's own default, so only a choice is stored.
          run: () =>
            cards.setSettings(id, {
              autoHide: !hides === HIDES_WHEN_EMPTY[id] ? undefined : !hides
            })
        };
      }),
    {
      id: 'hud',
      icon: deps.hud === 'on' ? 'eyeOff' : 'eye',
      label:
        deps.hud === 'on' ? t('palette.view.hideCardsLabel') : t('palette.view.showCardsLabel'),
      detail: t('palette.view.hudDetail'),
      hint: deps.inGame ? undefined : t('palette.view.hudNotInRealmHint'),
      section: 'cards',
      keywords: ['hud', 'cards', 'rail', 'panel'],
      run: () => deps.setHud(deps.hud === 'on' ? 'off' : 'on')
    },
    {
      id: 'cardside',
      icon: 'columns',
      label:
        deps.railSide === 'right'
          ? t('palette.view.cardsOnLeftLabel')
          : t('palette.view.cardsOnRightLabel'),
      detail: t('palette.view.cardsSideDetail'),
      keywords: ['cards', 'rail', 'left', 'right', 'side', 'edge', 'swap', 'mirror'],
      section: 'cards',
      run: () => deps.setRailSide(deps.railSide === 'right' ? 'left' : 'right')
    },
    /*
     * The way out of a rail dragged into a corner. A rail rolled flat is that
     * corner too: `reset` opens the rolled cards with the rest.
     */
    ...(cards.floats.length > 0 || cards.away.length > 0 || cards.rolled.length > 0
      ? [
          {
            id: 'cards:reset',
            icon: 'reset' as const,
            label: t('palette.layout.resetCardsLabel'),
            detail: t('palette.layout.resetCardsDetail'),
            keywords: ['default', 'restore'],
            section: 'cards' as const,
            run: () => cards.reset()
          }
        ]
      : []),
    ...(deps.hasTabs
      ? TAB_SIDES.map((side) => ({
          id: `tabside:${side}`,
          icon: 'columns' as const,
          label: tabsOn(side),
          keywords: ['tabs', 'side', 'edge', 'rail', 'mirror', 'swap'],
          section: 'cards' as const,
          choice: { list: 'tabs' as const, name: tabSideName(side), current: side === tabSide },
          run: () => deps.setTabSide(side)
        }))
      : []),
    ...(deps.hasTabs && tabSide !== 'top'
      ? [
          {
            id: 'tabsautohide',
            icon: 'layout' as const,
            label:
              deps.tabsAutoHide === 'on'
                ? t('palette.view.tabsAutoHideOffLabel')
                : t('palette.view.tabsAutoHideOnLabel'),
            detail: t('palette.view.tabsAutoHideDetail'),
            keywords: ['tabs', 'hide', 'auto', 'sidebar', 'rail', 'collapse', 'overlay', 'edge'],
            section: 'cards' as const,
            run: () => deps.setTabsAutoHide(deps.tabsAutoHide === 'on' ? 'off' : 'on')
          }
        ]
      : []),
    // Panes: only ever offered when there is something to put in one.
    ...(panes.length < tuning().maxPanes
      ? deps.sessions
          .filter((entry) => !panes.includes(entry.id))
          .map((entry) => ({
            id: `pane:${entry.id}`,
            icon: 'split' as const,
            label: t('palette.layout.splitLabel', { characterName: entry.name }),
            hint:
              paneFlow === 'columns'
                ? t('palette.layout.splitSideBySideHint')
                : t('palette.layout.splitStackedHint'),
            section: 'cards' as const,
            choice: { list: 'panes' as const, name: entry.name },
            run: () => deps.addPane(entry.id)
          }))
      : []),
    ...(panes.length > 1
      ? [
          {
            id: 'paneflow',
            icon: 'columns' as const,
            label:
              paneFlow === 'rows'
                ? t('palette.layout.panesSideBySideLabel')
                : t('palette.layout.panesStackedLabel'),
            detail:
              paneFlow === 'rows'
                ? t('palette.layout.panesSideBySideDetail', { minColumns: MIN_COLUMNS })
                : t('palette.layout.panesStackedDetail'),
            section: 'cards' as const,
            run: () => deps.turnPanes(paneFlow === 'rows' ? 'columns' : 'rows')
          },
          {
            id: 'unsplit',
            icon: 'close' as const,
            label: t('palette.layout.unsplitLabel'),
            hint: t('palette.layout.unsplitPanesHint', { paneCount: panes.length }),
            section: 'cards' as const,
            run: deps.closePane
          }
        ]
      : []),
    // A rail dragged somewhere awkward, put back to the density's default.
    ...(widths.columns !== null ||
    widths.tabs !== null ||
    widths.above !== null ||
    widths.below !== null
      ? [
          {
            id: 'layout:widths-reset',
            icon: 'reset' as const,
            label: t('palette.layout.widthsResetLabel'),
            detail: t('palette.layout.widthsResetDetail', { columns: MIN_COLUMNS }),
            keywords: ['resize', 'splitter', 'divider', 'width', 'rail', 'column', 'console', '80'],
            section: 'cards' as const,
            run: () => widths.reset()
          }
        ]
      : [])
  ];
}

/** The four forms, and the files behind them. */
function settingsCommands(deps: PaletteDeps): Command[] {
  const { api } = deps;
  return [
    {
      id: 'settings',
      icon: 'user',
      label: t('palette.character.settingsLabel'),
      detail: t('palette.character.settingsDetail'),
      hint: chord(','),
      section: 'settings',
      keywords: [
        'settings',
        'setting',
        'configuration',
        'config',
        'preferences',
        'options',
        'account',
        'character',
        'profile',
        'server',
        'bbs',
        'realm',
        'login',
        'password',
        'credentials',
        'add',
        'new',
        'create',
        'edit',
        'delete',
        'remove'
      ],
      // A form takes the caret and hands it back on exit.
      movesFocus: true,
      run: deps.openSettings
    },
    // A realm is not one character's setting: several play on the same one.
    {
      id: 'servers',
      icon: 'server',
      label: t('palette.character.serversLabel'),
      detail: t('palette.character.serversDetail'),
      section: 'settings',
      keywords: [
        'realm',
        'realms',
        'bbs',
        'server',
        'servers',
        'host',
        'port',
        'telnet',
        'mud',
        'add',
        'new',
        'edit'
      ],
      movesFocus: true,
      run: deps.manageServers
    },
    // The client's own settings, found by what is in them: `font`, `logging`, `updates`.
    {
      id: 'settings-client',
      icon: 'settings',
      label: t('palette.character.settingsClientLabel'),
      detail: t('palette.character.settingsClientDetail'),
      section: 'settings',
      keywords: [
        'mudengine',
        'client',
        'options',
        'preferences',
        'font',
        'theme',
        'density',
        'terminal',
        'console',
        'scrollback',
        'logging',
        'capture',
        'records',
        'appearance',
        'updates',
        'api',
        'agent',
        'advanced'
      ],
      movesFocus: true,
      run: deps.editGlobal
    },
    // The other half of the same file: what every character starts from.
    {
      id: 'settings-defaults',
      icon: 'plus',
      label: t('palette.character.settingsDefaultsLabel'),
      detail: t('palette.character.settingsDefaultsDetail'),
      section: 'settings',
      keywords: [
        'global',
        'defaults',
        'default',
        'new',
        'template',
        'combat',
        'health',
        'spells',
        'movement',
        'alerts',
        'encoding',
        'cp437',
        'menus',
        'world',
        'database'
      ],
      movesFocus: true,
      run: deps.editDefaults
    },
    {
      id: 'config',
      icon: 'fileText',
      label: t('palette.view.configLabel'),
      // The path's two ends are what identify it; whole, it would crowd out the label.
      detail: shortPath(deps.configPath),
      section: 'settings',
      keywords: ['reveal', 'open', 'yaml', 'file', 'folder', 'config', 'options'],
      run: () => deps.reveal(() => api.revealConfig())
    },
    {
      id: 'profiles',
      icon: 'folder',
      label: t('palette.view.profilesLabel'),
      detail: t('palette.view.profilesDetail'),
      section: 'settings',
      keywords: ['reveal', 'open', 'folder', 'profiles', 'characters'],
      run: () => deps.reveal(() => api.revealProfiles())
    }
  ];
}

/** Something is wrong, or somebody wants to know how it works. */
function helpCommands(deps: PaletteDeps): Command[] {
  const { api } = deps;
  return [
    /*
     * The report without opening the debug view (todo 75): the same file its
     * Save button writes, where it went said in the shown console and its path
     * put on the clipboard. The text itself is 150 to 750 KB, too long to paste
     * into an issue or a chat. A browser tab downloads it instead.
     * Offered only with a character on screen, since its answer is said there.
     */
    ...(deps.session === NO_SESSION
      ? []
      : [
          {
            id: 'debug:save',
            icon: 'flag' as const,
            label: t('palette.view.bugReportLabel'),
            detail: t('palette.view.bugReportDetail'),
            section: 'help' as const,
            keywords: [
              'bug',
              'report',
              'issue',
              'problem',
              'save',
              'error',
              'crash',
              'broken',
              'wrong'
            ],
            run: () => {
              const sid = deps.session;
              void api.saveDebug(sid).then(async (saved) => {
                if (!('path' in saved))
                  return deps.say(sid, t('debug.saveFailed', { error: saved.error }));
                if (saved.download !== null)
                  return deps.say(sid, t('debug.savedTo', { path: saved.path }));
                const copied = await api.copyText(saved.path).then(
                  () => true,
                  () => false
                );
                deps.say(
                  sid,
                  copied
                    ? t('debug.savedAndCopied', { path: saved.path })
                    : t('debug.savedTo', { path: saved.path })
                );
              });
            }
          }
        ]),
    {
      id: 'help',
      icon: 'help',
      label: deps.helpOpen ? t('palette.view.hideHelpLabel') : t('palette.view.showHelpLabel'),
      detail: t('palette.view.helpDetail'),
      section: 'help',
      keywords: ['help', 'manual', 'guide', 'how', '?'],
      movesFocus: true,
      run: deps.toggleHelp
    },
    // The caret goes to the console first: the panel opens when the channel answers.
    ...(deps.checkForUpdates === null
      ? []
      : [
          {
            id: 'update:check',
            icon: 'download' as const,
            label: t('palette.view.checkUpdatesLabel'),
            detail: t('palette.view.checkUpdatesDetail'),
            section: 'help' as const,
            keywords: ['update', 'upgrade', 'version', 'release', 'newer'],
            run: deps.checkForUpdates
          }
        ]),
    {
      id: 'logs',
      icon: 'folder',
      label: t('palette.view.logsLabel'),
      detail: t('palette.view.logsDetail'),
      hint: deps.loggingEnabled ? undefined : t('palette.view.logsNotKeptHint'),
      section: 'help',
      keywords: ['reveal', 'open', 'folder', 'logs', 'records', 'transcript'],
      run: () => deps.reveal(() => api.revealLogs())
    },
    {
      id: 'rail',
      icon: 'activity',
      label: deps.railOpen
        ? t('palette.view.hideDiagnosticsLabel')
        : t('palette.view.showDiagnosticsLabel'),
      detail: t('palette.view.diagnosticsDetail'),
      hint: chord('D', true),
      section: 'help',
      keywords: ['connection', 'lag'],
      run: deps.toggleRail
    },
    {
      id: 'debug',
      icon: 'terminal',
      label: deps.debugOpen ? t('palette.view.hideDebugLabel') : t('palette.view.showDebugLabel'),
      detail: t('palette.view.debugDetail'),
      section: 'help',
      // What somebody is after when they do not know the client's word for it.
      keywords: ['debug', 'raw', 'ansi', 'parse', 'trace', 'diagnose'],
      run: deps.toggleDebug
    }
  ];
}

function densityName(preference: DensityPreference): string {
  switch (preference) {
    case 'auto':
      return t('settings.client.appearance.densityAuto');
    case 'compact':
      return t('settings.client.appearance.densityCompact');
    case 'comfortable':
      return t('settings.client.appearance.densityComfortable');
  }
}

const TAB_SIDES: readonly RailSide[] = ['left', 'top', 'right'];

function tabSideName(side: RailSide): string {
  switch (side) {
    case 'left':
      return t('palette.view.tabsLeftName');
    case 'top':
      return t('palette.view.tabsTopName');
    case 'right':
      return t('palette.view.tabsRightName');
  }
}

function tabsOn(side: RailSide): string {
  switch (side) {
    case 'left':
      return t('palette.view.tabsOnLeftLabel');
    case 'top':
      return t('palette.view.tabsOnTopLabel');
    case 'right':
      return t('palette.view.tabsOnRightLabel');
  }
}
