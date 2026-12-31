import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import UpdateCenter from './components/UpdateCenter';
import { askingFollowers, followerQuestions } from './lib/followerAsk';
import { t } from './lib/i18n';
import { createWebBridge } from './lib/webBridge';
import { fromWire } from './lib/wire';
import './styles/tokens.css';
import './styles/fonts.css';
import './styles/index.css';
import './styles/party.css';
import './styles/bosses.css';
import './styles/side-tabs.css';
import './styles/game.css';
import './styles/phone.css';
import './styles/looks/index.css';
import '@xterm/xterm/css/xterm.css';

/*
 * The bridge. On the desktop the preload has already put `window.mudengineWire`
 * there, before any script ran, and `fromWire` makes the contract of it (each
 * push arrives as text, `lib/wire.ts`). In a browser tab nothing has: the
 * page came over HTTP with no preload, so the same contract is put there over
 * a WebSocket (`lib/webBridge.ts`), and everything below reads it the same way.
 * Decided by presence rather than by a flag, because presence is the fact,
 * and by the page having come over HTTP, because a desktop window whose
 * preload failed to run has no socket to open and would otherwise die
 * constructing one here, outside the boundary that would have said so.
 */
const container = document.getElementById('root');
if (!container) throw new Error('Root container missing from index.html');
const root = createRoot(container);

/*
 * A browser tab the client no longer knows (it restarted, or the tab was
 * away too long; `lib/webLink.ts`) is a new window to main, holding nothing.
 * Mounting the tree afresh re-runs the one attach flow the desktop runs
 * (`clientReady`, the roster, each console's attach and backscroll) without
 * reloading the page; the shown character comes back from `usePanes`.
 */
let mounted = 0;
const mount = (): void => {
  mounted += 1;
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <UpdateCenter>
          <App key={mounted} />
        </UpdateCenter>
      </ErrorBoundary>
    </StrictMode>
  );
};

const wire = window.mudengineWire;
if (wire !== undefined) window.mudengine = askingFollowers(fromWire(wire), followerQuestions);
else if (/^https?:$/.test(location.protocol)) {
  const bridge = new AbortController();
  // A hot update builds a second bridge; the first one's socket and timers go.
  import.meta.hot?.dispose(() => bridge.abort());
  window.mudengine = askingFollowers(createWebBridge(mount, bridge.signal), followerQuestions);
} else throw new Error('The preload did not run, so this window has no bridge to main.');

// index.html carries the literal title as the pre-boot fallback; the dictionary owns it from here.
document.title = t('app.windowTitle');

mount();
