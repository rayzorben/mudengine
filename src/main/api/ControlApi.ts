/**
 * The control API as the client runs it (2026-12-06): a second HTTP port,
 * listening while `api.enabled` is on and a password is set, moved when the
 * port or `api.network` changes, and saying where it answers to the settings
 * page (`Invoke.getApi`, `Push.api`). The password is read at each request, so
 * a changed one holds from the next request on, and it is set through
 * `Invoke.setApiPassword` alone.
 *
 * `apiServer.ts` is who may ask; `routes.ts` is what a request does.
 */
import type http from 'node:http';

import { API_OFF, type ApiConfig, type ApiStatus } from '../../shared/apiConfig';
import { Invoke } from '../../shared/ipc';
import { errorMessage, sameJson } from '../../shared/values';
import { EVERY_ADDRESS, LOOPBACK, reachableAddresses } from '../app/addresses';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Transport } from '../host/Host';
import { createApiServer } from './apiServer';
import { ApiRoutes, type ApiClient } from './routes';

export interface ControlApiDeps {
  transport: Pick<Transport, 'handle'>;
  client: ApiClient;
  /** `api:` as the options file states it now. */
  settings(): ApiConfig;
  /** Writes the password into the options file; the refusal, or null. */
  setPassword(password: string): string | null;
  /** The status, to every window. */
  push(status: ApiStatus): void;
  /** To the terminal the client was started from. */
  say(message: string): void;
}

export interface ControlApi {
  /** The options file changed: listen, move or stop as it now says. */
  settingsChanged(): void;
  dispose(): void;
}

/** Where a listener is. */
type Place = { port: number; bind: string };

const placeOf = (settings: ApiConfig): Place | null =>
  settings.enabled && settings.password.length > 0
    ? { port: settings.port, bind: settings.network ? EVERY_ADDRESS : LOOPBACK }
    : null;

const samePlace = (a: Place | null, b: Place | null): boolean =>
  a === b || (a !== null && b !== null && a.port === b.port && a.bind === b.bind);

export function startControlApi(deps: ControlApiDeps): ControlApi {
  const routes = new ApiRoutes(deps.client);
  let server: http.Server | null = null;
  /** Where `server` listens or is about to; null with no server. */
  let place: Place | null = null;
  /** Where listening last failed. Not tried again until the settings name another place or turn it off. */
  let failed: Place | null = null;
  let status: ApiStatus = API_OFF;
  let disposed = false;
  let refusals = 0;
  let refusalSaidAt = 0;

  /** The status with whether a password is set now, to the windows when it differs from the last. */
  const publish = (next: Omit<ApiStatus, 'passwordSet'>): void => {
    const whole = { ...next, passwordSet: deps.settings().password.length > 0 };
    if (sameJson(whole, status)) return;
    status = whole;
    deps.push(whole);
  };

  const refused = (why: string, from: string): void => {
    refusals += 1;
    const now = Date.now();
    // A flood of guesses is one line in each record per stretch, with the count.
    if (now - refusalSaidAt < tuning().api.refusalsSaidEveryMs) return;
    const text = `refused ${why} from ${from}${refusals > 1 ? `, ${refusals} since last said` : ''}`;
    refusalSaidAt = now;
    refusals = 0;
    deps.say(`api: ${text}.`);
    deps.client.record('', text);
  };

  /** Closes a listener and whoever is connected to it, who would otherwise hold the port. */
  const close = (closing: http.Server): void => {
    closing.close();
    closing.closeAllConnections();
  };

  const stop = (): void => {
    if (server === null) return;
    const closing = server;
    server = null;
    place = null;
    close(closing);
  };

  const listen = (wanted: Place): void => {
    const opened = createApiServer({
      password: () => deps.settings().password,
      answer: (request) => routes.answer(request),
      refused,
      problem: (message) => {
        deps.say(message);
        deps.client.record('', message);
      }
    });
    server = opened;
    place = wanted;
    opened.once('error', (error: NodeJS.ErrnoException) => {
      // Only the listener this is about: a later change has already replaced it.
      if (server !== opened) return;
      stop();
      failed = wanted;
      const problem =
        error.code === 'EADDRINUSE'
          ? t('api.portInUse', { port: wanted.port })
          : t('api.couldNotListen', { port: wanted.port, error: errorMessage(error) });
      deps.say(`api: ${problem}`);
      deps.client.record('', `not listening: ${problem}`);
      publish({ listening: false, addresses: [], problem });
    });
    opened.listen(wanted.port, wanted.bind, () => {
      // Replaced while it was binding: `stop` closed it before there was a port to give back.
      if (server !== opened) {
        close(opened);
        return;
      }
      const hosts =
        wanted.bind === LOOPBACK ? [LOOPBACK] : [LOOPBACK, ...reachableAddresses(wanted.bind)];
      const addresses = hosts.map((host) => `http://${host}:${wanted.port}`);
      deps.say(`api: the control API is listening on ${addresses.join(', ')}.`);
      deps.client.record('', `listening on ${addresses.join(', ')}`);
      publish({ listening: true, addresses, problem: null });
    });
  };

  const settingsChanged = (): void => {
    if (disposed) return;
    const settings = deps.settings();
    const wanted = placeOf(settings);
    if (wanted === null) {
      failed = null;
      if (server !== null) {
        stop();
        deps.say('api: the control API stopped listening.');
        deps.client.record('', 'stopped listening');
      }
      publish({
        listening: false,
        addresses: [],
        problem: settings.enabled ? t('api.noPassword') : null
      });
      return;
    }
    if (samePlace(wanted, place) || samePlace(wanted, failed)) {
      // Nothing moves; a password set while it stood still is still news to the page.
      publish(status);
      return;
    }
    failed = null;
    stop();
    listen(wanted);
  };

  deps.transport.handle(Invoke.getApi, () => status);
  // Recorded by its length before this runs (`recordingTransport`); the store reloads and `settingsChanged` follows.
  deps.transport.handle(Invoke.setApiPassword, (_caller, password: unknown) =>
    typeof password === 'string' ? deps.setPassword(password) : t('api.passwordNotText')
  );
  settingsChanged();

  return {
    settingsChanged,
    dispose: () => {
      disposed = true;
      stop();
    }
  };
}
