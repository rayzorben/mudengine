import { describe, expect, it, vi } from 'vitest';

import { NO_CARD_SETTINGS, type CardArrangement } from '../cards';
import { t } from '../i18n';
import { paletteCommands, paletteKeys, type PaletteDeps } from '../palette';
import { matchCommands } from '../paletteMatch';
import { chord, clientChord } from '../platform';
import { TAB_KEYS } from '@shared/keys';
import { THEMES } from '@shared/themes';
import { NO_SESSION, type Revealed, type SessionId } from '@shared/ipc';

const HERO = 'hero' as SessionId;
const HEALER = 'healer' as SessionId;
const SHARED = 'shared' as SessionId;
const OPENED: Revealed = { how: 'opened' };
const NO_AUTO_LAYOUT = { run: vi.fn(), undo: vi.fn(), canUndo: false };
const NO_NAMED_LAYOUTS = { layouts: [], shown: null, apply: vi.fn() };

/** A window showing one character in the realm, standing still, nothing dragged. */
function deps(over: Partial<PaletteDeps> = {}): PaletteDeps {
  return {
    api: {
      host: 'electron',
      loadProfile: vi.fn(async () => undefined),
      popOut: vi.fn(async () => null),
      popIn: vi.fn(async () => null),
      gatherWindows: vi.fn(async () => null),
      startLoop: vi.fn(async () => null),
      listGangShops: vi.fn(async () => null),
      sortGanghouse: vi.fn(async () => null),
      stopMoving: vi.fn(async () => undefined),
      revealConfig: vi.fn(async () => OPENED),
      revealProfiles: vi.fn(async () => OPENED),
      revealLogs: vi.fn(async () => OPENED),
      saveDebug: vi.fn(async () => ({ path: '/logs/debug-hero.txt', download: null })),
      copyText: vi.fn(async () => undefined)
    },
    session: HERO,
    sessions: [{ id: HERO, name: 'Hero', remote: null }],
    profiles: [],
    servers: [],
    phases: {},
    hasTabs: true,
    connected: false,
    inGame: true,
    moving: false,
    loops: [],
    configPath: '/home/someone/.config/mudengine/options.yaml',
    loggingEnabled: true,
    railOpen: false,
    debugOpen: false,
    helpOpen: false,
    hud: 'on',
    setHud: vi.fn(),
    timestamps: 'off',
    setTimestamps: vi.fn(),
    density: 'comfortable',
    densityPreference: 'auto',
    chooseDensity: vi.fn(),
    gameView: false,
    toggleGameView: vi.fn(),
    gameWindow: false,
    toggleGameWindow: vi.fn(),
    theme: {
      theme: THEMES.dark,
      preference: 'dark',
      consolePreference: 'theme',
      cycle: vi.fn(),
      choose: vi.fn(),
      chooseConsole: vi.fn()
    },
    tabSide: 'left',
    setTabSide: vi.fn(),
    tabsAutoHide: 'off',
    setTabsAutoHide: vi.fn(),
    uiStyle: 'glass',
    chooseUiStyle: vi.fn(),
    mapStyle: 'compass',
    setMapStyle: vi.fn(() => Promise.resolve(null)),
    railSide: 'right',
    setRailSide: vi.fn(),
    panes: [HERO],
    paneFlow: 'rows',
    addPane: vi.fn(),
    closePane: vi.fn(),
    turnPanes: vi.fn(),
    cards: {
      show: vi.fn(),
      away: [],
      isShown: () => false,
      settingsOf: () => NO_CARD_SETTINGS,
      setSettings: vi.fn(),
      floats: [],
      rolled: [],
      reset: vi.fn()
    },
    layouts: { auto: NO_AUTO_LAYOUT, named: NO_NAMED_LAYOUTS },
    widths: { columns: null, tabs: null, above: null, below: null, reset: vi.fn() },
    openSettings: vi.fn(),
    manageServers: vi.fn(),
    editGlobal: vi.fn(),
    editDefaults: vi.fn(),
    toggleConnection: vi.fn(),
    connect: vi.fn(),
    showSession: vi.fn(),
    closeSession: vi.fn(),
    openRoute: vi.fn(),
    openBuilder: vi.fn(),
    openImport: vi.fn(),
    openSearch: vi.fn(),
    toggleRail: vi.fn(),
    toggleDebug: vi.fn(),
    toggleHelp: vi.fn(),
    viewPortrait: vi.fn(),
    checkForUpdates: null,
    toggleThemes: vi.fn(),
    toggleLoops: vi.fn(),
    trips: { areaSearch: vi.fn(), cashRun: vi.fn(), findMob: vi.fn() },
    reveal: vi.fn(),
    terminal: () => null,
    say: vi.fn(),
    ...over
  };
}

const ids = (over?: Partial<PaletteDeps>): string[] => paletteCommands(deps(over)).map((c) => c.id);
const find = (id: string, over?: Partial<PaletteDeps>) => {
  const command = paletteCommands(deps(over)).find((c) => c.id === id);
  if (command === undefined) throw new Error(`no command ${id}`);
  return command;
};

describe('the palette commands', () => {
  it('offers a stop only while the character is moving', () => {
    expect(ids()).not.toContain('move:stop');
    expect(ids({ moving: true })).toContain('move:stop');
  });

  it('offers a switch only when there is another character to switch to', () => {
    expect(ids().some((id) => id.startsWith('show:'))).toBe(false);
    const two = {
      sessions: [
        { id: HERO, name: 'Hero', remote: null },
        { id: HEALER, name: 'Healer', remote: null }
      ]
    };
    expect(ids(two)).toContain(`show:${HEALER}`);
    expect(ids(two)).not.toContain(`show:${HERO}`);
  });

  it("names a character's Alt digit by its place among the rail's own tabs", () => {
    const status = t('palette.character.showIdleStatus');
    const withShared = {
      sessions: [
        { id: HERO, name: 'Hero', remote: null },
        { id: SHARED, name: 'Shared', remote: { via: HERO, viaName: 'Hero' } },
        { id: HEALER, name: 'Healer', remote: null }
      ]
    };
    expect(find(`show:${HEALER}`, withShared).hint).toBe(
      t('palette.character.showKeyHint', { status, chord: clientChord(TAB_KEYS[1]!) })
    );
    // A character another player shares has no key.
    expect(find(`show:${SHARED}`, withShared).hint).toBe(status);
  });

  it('withholds the window moves in a browser tab, where there is no second window', () => {
    expect(ids()).toContain('popout');
    const web = { api: { ...deps().api, host: 'web' } as PaletteDeps['api'] };
    expect(ids(web)).not.toContain('popout');
    expect(ids(web)).not.toContain('gather');
  });

  it('hints each command with its chord', () => {
    expect(find('settings').hint).toBe(chord(','));
    expect(find('search').hint).toBe(chord('F'));
    expect(find('rail').hint).toBe(chord('D', true));
  });

  it('labels a toggle with what pressing it does', () => {
    expect(find('rail').label).toBe(t('palette.view.showDiagnosticsLabel'));
    expect(find('rail', { railOpen: true }).label).toBe(t('palette.view.hideDiagnosticsLabel'));
  });

  it('runs the callback it was handed, and the surfaces that take the caret say so', () => {
    const openSettings = vi.fn();
    const command = find('settings', { openSettings });
    command.run();
    expect(openSettings).toHaveBeenCalledOnce();
    expect(command.movesFocus).toBe(true);
    expect(find('rail').movesFocus).toBeUndefined();
  });

  it('offers the game view in the classic view and the classic view in the game view, on no chord', () => {
    const toggleGameView = vi.fn();
    expect(find('game-view').label).toBe(t('palette.view.gameViewLabel'));
    expect(find('game-view', { gameView: true }).label).toBe(t('palette.view.classicViewLabel'));
    expect(find('game-view').hint).toBeUndefined();
    find('game-view', { toggleGameView }).run();
    expect(toggleGameView).toHaveBeenCalledOnce();
  });

  it('offers the game view in its own window, and closing that window once it is open', () => {
    const toggleGameWindow = vi.fn();
    expect(find('game-window').label).toBe(t('palette.view.gameWindowLabel'));
    expect(find('game-window', { gameWindow: true }).label).toBe(
      t('palette.view.closeGameWindowLabel')
    );
    find('game-window', { toggleGameWindow }).run();
    expect(toggleGameWindow).toHaveBeenCalledOnce();
  });

  it('turns the cards off when they are on', () => {
    const setHud = vi.fn();
    find('hud', { setHud }).run();
    expect(setHud).toHaveBeenCalledWith('off');
  });

  it('turns the times in the console on and off', () => {
    const setTimestamps = vi.fn();
    find('timestamps', { setTimestamps }).run();
    find('timestamps', { setTimestamps, timestamps: 'on' }).run();
    expect(setTimestamps.mock.calls).toEqual([['on'], ['off']]);
  });

  it('hides the tabs down a side on and off, and offers nothing with the tabs on top', () => {
    const setTabsAutoHide = vi.fn();
    find('tabsautohide', { setTabsAutoHide }).run();
    find('tabsautohide', { setTabsAutoHide, tabsAutoHide: 'on', tabSide: 'right' }).run();
    expect(setTabsAutoHide.mock.calls).toEqual([['on'], ['off']]);
    expect(ids({ tabSide: 'top' })).not.toContain('tabsautohide');
  });

  it('switches every map to the old drawing and back, saying which it will do', () => {
    const setMapStyle = vi.fn(() => Promise.resolve(null));
    expect(find('mapstyle', { setMapStyle }).label).toBe(t('palette.view.mapStyleOldLabel'));
    find('mapstyle', { setMapStyle }).run();
    const back = find('mapstyle', { setMapStyle, mapStyle: 'classic' });
    expect(back.label).toBe(t('palette.view.mapStyleNewLabel'));
    back.run();
    expect(setMapStyle.mock.calls).toEqual([['classic'], ['compass']]);
  });

  it('says a refused switch in the console', async () => {
    const notice = vi.fn();
    const refused = Promise.resolve('the options file is read-only');
    find('mapstyle', {
      setMapStyle: () => refused,
      terminal: () => ({ notice, jumpToLatest: vi.fn(), focus: vi.fn() })
    }).run();
    await refused;
    await Promise.resolve();
    expect(notice.mock.calls).toEqual([['the options file is read-only']]);
  });

  it('puts the tabs on the side chosen, marking the one they are on', () => {
    const setTabSide = vi.fn();
    find('tabside:right', { setTabSide, tabSide: 'left' }).run();
    expect(setTabSide).toHaveBeenCalledWith('right');
    expect(find('tabside:left', { tabSide: 'left' }).choice?.current).toBe(true);
    expect(find('tabside:right', { tabSide: 'left' }).choice?.current).toBe(false);
  });

  it('sets the spacing chosen', () => {
    const chooseDensity = vi.fn();
    find('density:compact', { chooseDensity }).run();
    expect(chooseDensity).toHaveBeenCalledWith('compact');
  });

  it('says in one line what each command its section lists does', () => {
    const listed = paletteCommands(deps({ moving: true })).filter(
      (command) => command.choice === undefined && command.searchOnly !== true
    );
    expect(listed.length).toBeGreaterThan(20);
    expect(listed.filter((command) => command.detail === undefined).map((c) => c.id)).toEqual([]);
  });

  it('gives every command an id of its own', () => {
    expect(new Set(ids()).size).toBe(ids().length);
  });

  it('moves the cards across on their own, whichever side the tabs are on', () => {
    const setRailSide = vi.fn();
    const setTabSide = vi.fn();
    find('cardside', { setRailSide, setTabSide, tabSide: 'right' }).run();
    find('cardside', { setRailSide, setTabSide, railSide: 'left', tabSide: 'top' }).run();
    expect(setRailSide.mock.calls).toEqual([['left'], ['right']]);
    expect(setTabSide).not.toHaveBeenCalled();
  });

  it("starts a loop on the shown character and says a refusal in that character's console", async () => {
    const say = vi.fn();
    const startLoop = vi.fn(async () => 'nothing to loop');
    const api = { ...deps().api, startLoop } as PaletteDeps['api'];
    find('loop:north', { api, say, loops: [{ name: 'north', stops: 4 }] }).run();
    expect(startLoop).toHaveBeenCalledWith(HERO, 'north');
    await vi.waitFor(() => expect(say).toHaveBeenCalledWith(HERO, 'nothing to loop'));
  });

  it('lists every ganghouse shop for the shown character and says a refusal in its console', async () => {
    const say = vi.fn();
    const listGangShops = vi.fn(async () => 'the character is fighting');
    const api = { ...deps().api, listGangShops } as PaletteDeps['api'];
    find('shops:list-gang', { api, say }).run();
    expect(listGangShops).toHaveBeenCalledWith(HERO);
    await vi.waitFor(() => expect(say).toHaveBeenCalledWith(HERO, 'the character is fighting'));
    expect(ids({ session: NO_SESSION })).not.toContain('shops:list-gang');
  });

  it('sorts the ganghouse for the shown character and says a refusal in its console', async () => {
    const say = vi.fn();
    const sortGanghouse = vi.fn(async () => 'the character is not in a ganghouse');
    const api = { ...deps().api, sortGanghouse } as PaletteDeps['api'];
    find('house:sort', { api, say }).run();
    expect(sortGanghouse).toHaveBeenCalledWith(HERO);
    await vi.waitFor(() =>
      expect(say).toHaveBeenCalledWith(HERO, 'the character is not in a ganghouse')
    );
    expect(ids({ session: NO_SESSION })).not.toContain('house:sort');
  });

  it('saves a bug report for the shown character and says where, or why not, in its console', async () => {
    const say = vi.fn();
    const copyText = vi.fn(async () => undefined);
    const api = { ...deps().api, copyText } as PaletteDeps['api'];
    find('debug:save', { api, say }).run();
    await vi.waitFor(() =>
      expect(say).toHaveBeenCalledWith(
        HERO,
        t('debug.savedAndCopied', { path: '/logs/debug-hero.txt' })
      )
    );
    expect(copyText).toHaveBeenCalledWith('/logs/debug-hero.txt');
    const failed = vi.fn(async () => ({ error: 'disk full' }));
    find('debug:save', { api: { ...api, saveDebug: failed } as PaletteDeps['api'], say }).run();
    await vi.waitFor(() =>
      expect(say).toHaveBeenCalledWith(HERO, t('debug.saveFailed', { error: 'disk full' }))
    );
  });

  it('offers the bug report only with a character on screen to say the answer in', () => {
    expect(ids()).toContain('debug:save');
    expect(ids({ session: NO_SESSION })).not.toContain('debug:save');
  });

  it('opens the help page, which takes the caret', () => {
    const toggleHelp = vi.fn();
    const help = find('help', { toggleHelp });
    help.run();
    expect(toggleHelp).toHaveBeenCalledOnce();
    expect(help.movesFocus).toBe(true);
  });

  it("shows the shown character's portrait whole, only with a character on screen", () => {
    const viewPortrait = vi.fn();
    const portrait = find('portrait:view', { viewPortrait });
    portrait.run();
    expect(viewPortrait).toHaveBeenCalledWith(HERO);
    expect(portrait.movesFocus).toBe(true);
    expect(ids({ session: NO_SESSION })).not.toContain('portrait:view');
  });

  it('checks for updates only on a host that updates itself', () => {
    const checkForUpdates = vi.fn();
    find('update:check', { checkForUpdates }).run();
    expect(checkForUpdates).toHaveBeenCalledOnce();
    expect(ids()).not.toContain('update:check');
  });

  it('offers every style in one list, with the one worn marked', () => {
    const chooseUiStyle = vi.fn();
    const forged = find('style:forged', { chooseUiStyle, uiStyle: 'codex' });
    expect(forged.choice).toMatchObject({ list: 'styles', current: false });
    expect(find('style:codex', { uiStyle: 'codex' }).choice).toMatchObject({ current: true });
    forged.run();
    expect(chooseUiStyle.mock.calls).toEqual([['forged']]);
  });

  it('opens the theme picker, which leaves the caret where it was', () => {
    const toggleThemes = vi.fn();
    const picker = find('themes', { toggleThemes });
    picker.run();
    expect(toggleThemes).toHaveBeenCalledOnce();
    expect(picker.movesFocus).toBeUndefined();
  });

  it('always offers auto layout, and its undo only while there is a layout kept', () => {
    const auto = { run: vi.fn(), undo: vi.fn(), canUndo: false };
    const withAuto = (a: typeof auto) => ({ layouts: { auto: a, named: NO_NAMED_LAYOUTS } });
    find('cards:auto-layout', withAuto(auto)).run();
    expect(auto.run).toHaveBeenCalledOnce();
    expect(ids(withAuto(auto))).not.toContain('cards:auto-layout-undo');
    find('cards:auto-layout-undo', withAuto({ ...auto, canUndo: true })).run();
    expect(auto.undo).toHaveBeenCalledOnce();
  });

  it('offers each saved card layout, marking the one the cards stand in', () => {
    const layout: CardArrangement = {
      rail: ['map'],
      above: [],
      below: [],
      floats: [],
      away: [],
      sizes: {},
      spots: {},
      columns: 49,
      rolled: []
    };
    const named = {
      ...NO_NAMED_LAYOUTS,
      layouts: [
        { name: 'Hunting', layout },
        { name: 'Shopping', layout }
      ],
      shown: 'Shopping',
      apply: vi.fn()
    };
    const deps = { layouts: { auto: NO_AUTO_LAYOUT, named } };
    expect(find('cards:layout:Shopping', deps).choice?.current).toBe(true);
    expect(find('cards:layout:Hunting', deps).choice?.current).toBe(false);
    find('cards:layout:Hunting', deps).run();
    expect(named.apply).toHaveBeenCalledWith('Hunting');
  });

  it('finds first the command a typed word is for', () => {
    const cards = { ...deps().cards, rolled: ['party'] } as PaletteDeps['cards'];
    const layouts = { ...deps().layouts, auto: { run: vi.fn(), undo: vi.fn(), canUndo: true } };
    const commands = paletteCommands(deps({ cards, layouts, connected: false }));
    const first = (typed: string) => matchCommands(commands, typed).matched[0]?.id;
    expect(commands.map((command) => command.id)).toContain('cards:reset');
    expect(first('bug')).toBe('debug:save');
    expect(first('undo')).toBe('cards:auto-layout-undo');
    expect(first('route')).toBe('route');
    // Not connected, the row dials: a word for hanging up must not find it.
    expect(first('hangup')).toBeUndefined();
    // Connected, it hangs up: `logon` must not.
    const connected = paletteCommands(deps({ connected: true }));
    expect(matchCommands(connected, 'hangup').matched[0]?.id).toBe('connection');
    const logon = matchCommands(connected, 'logon').matched.map((command) => command.id);
    expect(logon).not.toContain('connection');
  });

  it('shortens the options path to its two ends', () => {
    expect(find('config').detail).toBe('~/.config/mudengine/options.yaml');
    const deep = '/home/someone/a/very/deep/tree/of/folders/that/goes/on/mudengine/options.yaml';
    expect(find('config', { configPath: deep }).detail).toBe('~/a/…/mudengine/options.yaml');
  });
});

/*
 * What `App` memoises the list on (todo 754): five fields were once missing
 * from a hand-kept list, so the keys are every field by construction. A new
 * value in any field moves them; a fresh group with the same members does not,
 * because `App` builds `theme` and `widths` fresh every render.
 */
describe('what the list is rebuilt on', () => {
  const moved = (a: readonly unknown[], b: readonly unknown[]): boolean =>
    a.length !== b.length || a.some((value, at) => !Object.is(value, b[at]));

  it('moves with every field it is handed, grouped members included', () => {
    const base = deps();
    const keys = paletteKeys(base);
    for (const field of Object.keys(base) as (keyof PaletteDeps)[]) {
      const group = base[field];
      if (field === 'theme' || field === 'widths') {
        for (const member of Object.keys(group as object)) {
          const changed = { ...base, [field]: { ...(group as object), [member]: Symbol(member) } };
          expect(moved(keys, paletteKeys(changed as PaletteDeps)), `${field}.${member}`).toBe(true);
        }
      } else {
        const changed = { ...base, [field]: Symbol(field) };
        expect(moved(keys, paletteKeys(changed as unknown as PaletteDeps)), field).toBe(true);
      }
    }
  });

  it('holds still for a fresh group with the same members', () => {
    const base = deps();
    const again = { ...base, theme: { ...base.theme }, widths: { ...base.widths } };
    expect(moved(paletteKeys(base), paletteKeys(again))).toBe(false);
  });
});
