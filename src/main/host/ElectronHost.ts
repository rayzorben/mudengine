/**
 * The desktop host: Electron.
 *
 * The one module in `src/main/` that imports `electron`, and deliberately so
 * — `src/main/index.ts` chooses between this and `WebHost` at startup, and a
 * static `electron` import anywhere the web host's chunk can reach would end
 * the process under plain Node during ESM preparse, before a line of the
 * client ran (the same failure `ELECTRON_RUN_AS_NODE` causes, recorded in
 * CLAUDE.md). Everything here was lifted out of `index.ts` on 2026-09-07 with
 * its reasoning intact; the reasoning is the part worth keeping.
 */
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  net,
  protocol,
  screen,
  shell
} from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { SessionId } from '../../shared/ipc';
import type { CpuProfile, ProfilerPort } from '../../shared/profiler';
import { t } from '../app/i18n';
import { ownTheProfile } from '../app/instance';
import type { QuitAnswer } from '../app/quit';
import { PickedFiles } from './chosen';
import type { Caller, ClientHooks, Host, Layout, Transport } from './Host';
import { staysOnClient } from './navigation';
import { RepeatedCharacters } from './repeats';
import { pictureFile, pictureSourcesOf, selfUpdateOf, type PictureSources } from './selfUpdate';
import { serialise } from './serialise';
import { isCardWindowName } from '../../shared/cardWindow';
import { EXTENSION_SCHEME } from '../../shared/extensions';

/** What a window is filled with before its page has drawn. */
const WINDOW_BACKGROUND = '#0b0d12';

export function createElectronHost(layout: Layout): Host {
  let mainWindow: BrowserWindow | null = null;
  let hooks: ClientHooks | null = null;
  const selfUpdate = selfUpdateOf({
    packaged: app.isPackaged,
    env: process.env,
    appPath: app.getAppPath(),
    rendererDir: layout.rendererDir,
    /*
     * Electron starts the program again itself once this process is gone. An
     * AppImage runs from a mount that goes with the process, so there it is
     * the AppImage file that is started again, as electron-updater does it.
     * Not run on an AppImage yet (2026-12-01).
     */
    relaunch: () => {
      const appImage = (process.env['APPIMAGE'] ?? '').trim();
      app.relaunch(appImage.length > 0 ? { execPath: appImage } : {});
      return 0;
    }
  });

  /**
   * A downloaded build's window asks for its pictures beside its own
   * `index.html`, where there are none (`selfUpdate.ts`). Every `file:` request
   * comes through here and all but a picture goes on as asked.
   */
  function servePictures(sources: PictureSources): void {
    protocol.handle('file', (request) => {
      let to: string | null = null;
      try {
        to = pictureFile(fileURLToPath(request.url), sources);
      } catch {
        // Not a path on this machine: fetched as asked, and refused there.
      }
      // A file that is not there rejects, which is a 404 to the window and not a fault here.
      return net
        .fetch(to === null ? request : pathToFileURL(to).href, {
          bypassCustomProtocolHandlers: true
        })
        .catch(() => new Response(null, { status: 404 }));
    });
  }
  // An extension's card page is its own origin, a frame in the rail (todo 84). Before `ready`.
  protocol.registerSchemesAsPrivileged([
    {
      scheme: EXTENSION_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true }
    }
  ]);

  /** A window's renderer thread, sampled through its debugger. */
  function rendererProfiler(contents: Electron.WebContents): ProfilerPort {
    return {
      start: async (intervalUs) => {
        if (!contents.debugger.isAttached()) contents.debugger.attach('1.3');
        await contents.debugger.sendCommand('Profiler.enable');
        await contents.debugger.sendCommand('Profiler.setSamplingInterval', {
          interval: intervalUs
        });
        await contents.debugger.sendCommand('Profiler.start');
      },
      stop: async () =>
        ((await contents.debugger.sendCommand('Profiler.stop')) as { profile: CpuProfile }).profile
    };
  }

  /** What each window's own file dialog last returned, the one file it may then have read. */
  const picks = new PickedFiles();

  /** Each window's repeated characters, so a reply's replay and a push share one record. */
  const repeats = new WeakMap<Electron.WebContents, RepeatedCharacters>();

  /**
   * A push to one window, as its JSON text (`PUSH_METHODS`), unless it is
   * the character that window already holds.
   */
  function push(contents: Electron.WebContents, channel: string, payload: unknown): void {
    if (contents.isDestroyed()) return;
    const { text } = serialise(payload, `a desktop push on ${channel}`);
    if (text === null) return;
    let seen = repeats.get(contents);
    if (seen === undefined) {
      seen = new RepeatedCharacters();
      repeats.set(contents, seen);
    }
    if (!seen.repeats(channel, payload, text)) contents.send(channel, text);
  }

  /** Who sent this, as the client wants to know it. */
  const callerOf = (sender: Electron.WebContents): Caller => ({
    windowId: BrowserWindow.fromWebContents(sender)?.id ?? -1,
    send: (channel, payload) => push(sender, channel, payload)
  });

  const transport: Transport = {
    handle: (channel, handler) =>
      ipcMain.handle(channel, (event, ...args) => handler(callerOf(event.sender), ...args)),
    on: (channel, listener) =>
      ipcMain.on(channel, (event, ...args) => {
        listener(callerOf(event.sender), ...args);
      })
  };

  /**
   * Whether closing this window is what ends the application.
   *
   * On macOS it never is: the last window closing leaves the app in the dock
   * with every session alive, so there is nothing to warn about — `Cmd Q` goes
   * through `before-quit`, which asks.
   */
  function lastWindowStanding(window: BrowserWindow): boolean {
    if (process.platform === 'darwin') return false;
    // A card's own window is no window of the client's: it goes with the one that opened it.
    return BrowserWindow.getAllWindows().every(
      (other) => other === window || other.isDestroyed() || cardWindows.has(other)
    );
  }

  /** Every card's own window that is open, and the client window that opened each. */
  const cardWindows = new Map<BrowserWindow, BrowserWindow>();

  /**
   * A card's own window, just opened by `opener` (`lib/cardWindow.ts`). It is
   * blank and the client draws the card into it, so it never goes anywhere
   * and opens nothing; it closes when the window that opened it does.
   */
  function adoptCardWindow(opener: BrowserWindow, card: BrowserWindow): void {
    cardWindows.set(card, opener);
    card.once('closed', () => cardWindows.delete(card));
    card.webContents.on('will-navigate', (event, url) => {
      event.preventDefault();
      console.warn(`card window ${card.id}: refused to navigate to ${url}`);
    });
    card.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }

  function closeCardWindowsOf(opener: BrowserWindow): void {
    for (const [card, owner] of cardWindows) {
      if (owner === opener && !card.isDestroyed()) card.destroy();
    }
  }

  /**
   * A window.
   *
   * `owns` names the characters whose tabs live here; empty means the main
   * window, which answers for everything nobody else claims. A popped-out
   * window is the *same renderer* — there is nothing special about it beyond
   * which characters it has tabs for, which is what keeps one code path for
   * both.
   */
  function createWindow(options: { owns?: SessionId[] } = {}): BrowserWindow | null {
    // Before `open`, there is no registry to put a window in and nothing for
    // it to show; a `second-instance` arriving in that gap is left to the
    // window `open` is about to make.
    if (!hooks) return null;
    const client = hooks;
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const popped = (options.owns?.length ?? 0) > 0;
    const icon = client.appIcon();

    const window = new BrowserWindow({
      // A pop-out is narrower by default because it holds one character, but
      // not below the floor: the console needs 80 columns and no server in
      // this family will format to fewer (docs/profiles.md §9.1).
      width: popped
        ? Math.max(900, Math.floor(width * 0.5))
        : Math.max(1100, Math.floor(width * 0.8)),
      height: Math.max(760, Math.floor(height * 0.85)),
      minWidth: 720,
      minHeight: 480,
      show: false,
      backgroundColor: WINDOW_BACKGROUND,
      autoHideMenuBar: true,
      title: t('app.windowTitle'),
      /*
       * The window's own icon, which is a different thing from the installer's.
       *
       * `build/icon.*` is what electron-builder stamps into a package, and that
       * covers the Windows executable and the macOS bundle — but on Linux the
       * running window and its taskbar entry take the icon from *here*, and in
       * development every platform does. Without it the client somebody is
       * actually looking at wears the default Electron logo however carefully
       * the installer was built.
       *
       * Omitted rather than passed as a missing path, because Electron's own
       * complaint about one is less useful than the default icon.
       */
      ...(existsSync(icon) ? { icon } : {}),
      webPreferences: {
        preload: layout.preload,
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false
      }
    });

    if (!popped) mainWindow = window;
    window.once('ready-to-show', () => window.show());
    // Sampled from its first frame: the lag on switching tabs or pressing Enter may be here.
    const recording = client.record(`window${window.id}`, rendererProfiler(window.webContents));

    /*
     * A window is a view onto sessions, and the registry is what routes output
     * to it. Registering here — and dropping it on `closed` — is the whole of a
     * window's relationship with the engine; nothing about closing one reaches
     * a socket.
     */
    client.windows.add({
      id: window.id,
      isDestroyed: () => window.isDestroyed(),
      send: (channel, payload) => push(window.webContents, channel, payload)
    });
    client.workspace()?.open(window.id);
    for (const session of options.owns ?? []) client.workspace()?.move(session, window.id);

    /*
     * The question is asked *here*, before the window goes.
     *
     * Closing the last window is what raises `window-all-closed`, which calls
     * `app.quit`, which is what asks — so the window had already gone by the
     * time anybody was asked, and "keep playing" left four characters connected
     * to a PvP realm with nothing on screen to play them with. Vetoing the
     * close is the only thing that actually keeps the window, and it is the
     * same on every platform: `close` is raised by the frame's own button, by
     * the window menu and by Alt-F4 / Cmd-W alike.
     *
     * Only for a close that would *end the app*. A pop-out closing hands its
     * characters back and disconnects nobody (docs/profiles.md §4), so asking
     * would be a confirmation nobody needs — and on macOS the last window
     * closing leaves the app running, which disconnects nobody either.
     */
    window.on('close', (event) => {
      if (!lastWindowStanding(window)) return;
      if (!client.quitting.mayQuit()) event.preventDefault();
    });

    window.on('closed', () => {
      closeCardWindowsOf(window);
      recording.dispose();
      picks.forget(window.id);
      client.windows.remove(window.id);
      /*
       * Its characters go back to the main window rather than with it. Closing
       * a window must never disconnect a character, and a character with a
       * live socket and no tab anywhere is one nobody can reach.
       */
      client.workspace()?.close(window.id);
      if (mainWindow === window) mainWindow = null;
      client.workspace()?.save();
      client.publishRosters();
    });

    /*
     * Keep external links out of the app frame — and keep everything that is
     * not a web address out of the system entirely.
     *
     * This is reached by a *click on server text*: the terminal linkifies what
     * the realm prints, and what the realm prints is written by whoever is
     * playing on it. `shell.openExternal` hands a string to the operating
     * system to do as it sees fit, and `file:`, `smb:` and a long tail of
     * registered handlers are all things it will do. Only `http` and `https`
     * reach it.
     */
    window.webContents.setWindowOpenHandler(({ url, frameName }) => {
      /*
       * The one window the client opens itself: a blank one, by a card
       * window's name, for a card dragged out onto another monitor. Its place
       * and size are the ones the renderer asked for.
       */
      if (url === 'about:blank' && isCardWindowName(frameName)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            autoHideMenuBar: true,
            backgroundColor: WINDOW_BACKGROUND,
            ...(existsSync(icon) ? { icon } : {})
          }
        };
      }
      let scheme = '';
      try {
        scheme = new URL(url).protocol;
      } catch {
        // Not a URL at all. Nothing to open.
      }
      if (scheme === 'http:' || scheme === 'https:') void shell.openExternal(url);
      return { action: 'deny' };
    });
    window.webContents.on('did-create-window', (card) => adoptCardWindow(window, card));

    const devServer = process.env['ELECTRON_RENDERER_URL'];
    const page = path.join(layout.rendererDir, 'index.html');
    const loaded = devServer || pathToFileURL(page).href;
    // A link dragged onto the window or a file dropped on it navigates it, and
    // the page it lands on would be handed the preload's bridge.
    window.webContents.on('will-navigate', (event, url) => {
      if (staysOnClient(loaded, url)) return;
      event.preventDefault();
      console.warn(`window ${window.id}: refused to navigate away from the client to ${url}`);
    });
    if (devServer) {
      void window.loadURL(devServer);
    } else {
      void window.loadFile(page);
    }
    client.workspace()?.save();
    return window;
  }

  const ensureWindow = (): void => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  };

  return {
    kind: 'electron',
    packaged: app.isPackaged,
    defaultHome: app.getPath('userData'),
    // A downloaded build brings its own resources beside its `out/`.
    resourcesPath: !app.isPackaged
      ? null
      : selfUpdate?.downloaded
        ? layout.resources
        : process.resourcesPath,
    selfUpdate,
    /*
     * In development the resources cannot be derived from `app.getAppPath()`:
     * launching the built main directly puts it at `<root>/out`, while
     * `electron-vite dev` puts it at `<root>`. Depending on one of those
     * silently found no resources under the other — the realm data failed to
     * load and the annotated config template was quietly replaced by an empty
     * file. So the client probes these in order for a file that must be there.
     */
    resourceCandidates: () => [
      layout.resources,
      path.join(app.getAppPath(), 'resources'),
      path.join(app.getAppPath(), '..', 'resources'),
      path.join(process.cwd(), 'resources')
    ],
    runtime: `Electron ${process.versions.electron}`,
    transport,

    ready: () => app.whenReady(),
    extensionPage: (name) => `${EXTENSION_SCHEME}://${name}/`,

    /*
     * Claimed before anything is built, because everything built here is
     * shared. The reasoning, and the measurement that produced it, are in
     * `src/main/app/instance.ts`.
     */
    claimInstance: ({ say, leave }) =>
      ownTheProfile({
        claim: () => app.requestSingleInstanceLock(),
        onAnotherLaunch: (handler) => app.on('second-instance', handler),
        raise: () => {
          const window = mainWindow ?? BrowserWindow.getAllWindows()[0];
          // Every window may have been closed on macOS, where that does not quit.
          if (!window || window.isDestroyed()) {
            createWindow();
            return;
          }
          if (window.isMinimized()) window.restore();
          window.show();
          window.focus();
        },
        say,
        leave
      }),

    open: (client) => {
      hooks = client;
      protocol.handle(EXTENSION_SCHEME, (request) => {
        const url = new URL(request.url);
        let relative: string;
        try {
          relative = decodeURIComponent(url.pathname.replace(/^\//, ''));
        } catch {
          return new Response(null, { status: 400 });
        }
        const file = client.extensionFile(url.hostname, relative);
        return file === null
          ? new Response(null, { status: 404 })
          : net.fetch(pathToFileURL(file).toString());
      });
      if (selfUpdate?.downloaded) {
        servePictures(pictureSourcesOf(selfUpdate, layout.rendererDir, client.home.root));
      }
      createWindow();
      /*
       * Whatever was popped out last time.
       *
       * After the main window, so `mainWindowId()` answers and the characters
       * that are *not* restored fall to it. A remembered window naming only
       * characters that have since been deleted is dropped rather than opened
       * empty.
       */
      for (const owns of client.workspace()?.restore() ?? []) createWindow({ owns });

      app.on('activate', ensureWindow);
      /*
       * Closing windows does not end sessions.
       *
       * A session belongs to the app (docs/profiles.md §4). This used to
       * dispose the one session here, which was indistinguishable from correct
       * while a window and a session were the same thing — and is exactly
       * wrong once a character can be popped out into a window of its own,
       * where closing that window has to hand the tab back rather than
       * disconnect. Quitting is what ends a session, and `before-quit` does it.
       */
      app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit();
      });
      app.on('before-quit', client.quitting.beforeQuit);
    },

    windows: {
      open: (owns) => createWindow({ owns })?.id ?? null,
      close: (windowId) => BrowserWindow.fromId(windowId)?.close(),
      /*
       * Minimised counts as behind everything else: a window brought forward
       * for a character that has just been attacked has to actually appear,
       * which `focus()` alone does not do to an iconified window. Same three
       * calls as `claimInstance`'s `raise`, for the same reason.
       */
      focus: (windowId) => {
        const window = BrowserWindow.fromId(windowId);
        if (!window || window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      },
      count: () => BrowserWindow.getAllWindows().length
    },
    mainWindowId: () => mainWindow?.id ?? null,

    gpu: () => {
      const status = app.getGPUFeatureStatus();
      return {
        compositing: status.gpu_compositing,
        rasterization: status.rasterization,
        webgl: status.webgl
      };
    },

    reveal: async (target, kind) => {
      if (kind === 'file') shell.showItemInFolder(target);
      else await shell.openPath(target);
      return true;
    },

    /*
     * A native picker. Owned by the window that asked, so the sheet is
     * attached to it on macOS and modal to it everywhere. A window that has
     * already gone gets the unparented form rather than a thrown null.
     */
    chooseFile: async (caller, choice) => {
      const owner = BrowserWindow.fromId(caller.windowId);
      const options: Electron.OpenDialogOptions = {
        title: choice.title,
        properties: ['openFile'],
        filters: [
          { name: choice.extensionsLabel, extensions: [...choice.extensions] },
          { name: choice.allFilesLabel, extensions: ['*'] }
        ]
      };
      const result = owner
        ? await dialog.showOpenDialog(owner, options)
        : await dialog.showOpenDialog(options);
      return picks.remember(
        caller.windowId,
        result.canceled ? null : (result.filePaths[0] ?? null)
      );
    },
    chosenPath: (caller, file) => Promise.resolve(picks.chosen(caller.windowId, file)),

    chooseSaveFile: async (caller, choice) => {
      const owner = BrowserWindow.fromId(caller.windowId);
      const options: Electron.SaveDialogOptions = {
        title: choice.title,
        defaultPath: path.join(app.getPath('documents'), choice.defaultName),
        filters: [{ name: choice.extensionsLabel, extensions: [...choice.extensions] }]
      };
      const result = owner
        ? await dialog.showSaveDialog(owner, options)
        : await dialog.showSaveDialog(options);
      return result.canceled || result.filePath === undefined || result.filePath.length === 0
        ? null
        : result.filePath;
    },

    // The window and the file share a disk: the saved path is the answer.
    deliver: () => null,

    clipboard: {
      read: () => clipboard.readText(),
      write: (text) => clipboard.writeText(text),
      writeImage: (png) => {
        const image = nativeImage.createFromBuffer(Buffer.from(png));
        if (image.isEmpty()) return false;
        clipboard.writeImage(image);
        return true;
      }
    },

    /*
     * The question, asked where somebody can still answer it. Synchronous
     * and modal, which is what lets the decision be made *after* the answer
     * rather than before it (`app/quit.ts`).
     */
    askAboutQuitting: (question): QuitAnswer => {
      const box: Electron.MessageBoxSyncOptions = {
        type: 'warning',
        buttons: [question.confirm, question.cancel],
        defaultId: 1,
        cancelId: 1,
        title: question.title,
        message: question.message,
        detail: question.detail
      };
      const owner = mainWindow ?? BrowserWindow.getAllWindows()[0];
      const answer =
        owner && !owner.isDestroyed()
          ? dialog.showMessageBoxSync(owner, box)
          : dialog.showMessageBoxSync(box);
      return answer === 0 ? 'quit' : 'stay';
    },

    // Nothing listens: the windows are closed by the quit itself.
    close: () => {},
    /*
     * `app.exit` deliberately does **not** raise `before-quit`: a confirmation
     * nobody is looking at is a client that hangs on a modal dialog, and
     * whoever signalled the process has already decided.
     */
    exit: (code) => app.exit(code)
  };
}
