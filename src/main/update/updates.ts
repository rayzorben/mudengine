/**
 * The updater composed for the client: built only where the host updates
 * itself, its three window calls answered either way (`null` from a host that
 * does not), and each thing it does written to `updates/update.log` as well
 * as the open characters' activity records, since it also acts with no
 * character open.
 */
import { appendRotating } from '../app/appendRotating';
import { tuning } from '../app/tuning';
import type { Host, Transport } from '../host/Host';
import { picturesOf } from '../host/selfUpdate';
import { BUILD } from '../../shared/build';
import { Invoke } from '../../shared/ipc';
import { UPDATE_PUBLIC_KEY, type UpdateState } from '../../shared/update';
import type { UpdatesConfig } from '../../shared/updateConfig';
import { PartyUpdates } from './PartyUpdates';
import { forget, readStarting } from './pointers';
import { Updater } from './Updater';
import { updateLayout, updateLogLine } from '../app/updateLayout';

export interface UpdatesDeps {
  transport: Pick<Transport, 'handle'>;
  host: Pick<Host, 'selfUpdate' | 'kind'>;
  homeRoot: string;
  /** `updates:` in the options file, read through. */
  settings(): UpdatesConfig;
  push(state: UpdateState): void;
  /** Into every open character's activity record. */
  record(text: string): void;
  /** Tear the client down and leave with this code: every character is hung up cleanly first. */
  leave(code: number): void;
}

export interface Updates {
  /** A window drew, so the running build started. */
  started(): void;
  /** Always Update held for a party leader's `@update`. */
  party: PartyUpdates;
  dispose(): void;
}

/**
 * This launch is leaving because another client has the profile or the home.
 * The start file may have marked a downloaded build as starting in this
 * process; nothing else would take that mark off, and the next start would
 * read it as a build that failed.
 */
export function turnedAway(homeRoot: string): void {
  const { starting } = updateLayout(homeRoot);
  if (readStarting(starting)?.pid === process.pid) forget(starting);
}

export function startUpdates(deps: UpdatesDeps): Updates {
  const { handle } = deps.transport;
  const { selfUpdate } = deps.host;
  const layout = updateLayout(deps.homeRoot);
  const record = (text: string): void => {
    console.log(`update: ${text}`);
    deps.record(text);
    appendRotating(layout.log, updateLogLine(text), tuning().update.logBytes).catch(
      (error: unknown) => {
        console.error(`update: could not write ${layout.log}`, error);
      }
    );
  };
  const party: PartyUpdates = new PartyUpdates({
    updater: () => updater,
    settings: deps.settings,
    record
  });

  const updater: Updater | null =
    selfUpdate === null
      ? null
      : new Updater({
          layout,
          running: {
            commit: BUILD.commit,
            shell: selfUpdate.shell,
            // Every kind of host is one a build can name, or this does not compile.
            host: deps.host.kind,
            downloaded: selfUpdate.downloaded
          },
          settings: deps.settings,
          limits: () => {
            const {
              pollMs,
              checkNowEveryMs,
              requestMs,
              downloadMs,
              mostManifestBytes,
              mostBuildBytes,
              mostUnpackedBytes,
              picturesAtOnce
            } = tuning().update;
            return {
              pollMs,
              checkNowEveryMs,
              requestMs,
              downloadMs,
              mostManifestBytes,
              mostBuildBytes,
              mostUnpackedBytes,
              picturesAtOnce
            };
          },
          publicKey: UPDATE_PUBLIC_KEY,
          installedPictures: () => Promise.resolve(picturesOf(selfUpdate.installedRenderer)),
          publish: deps.push,
          restart: () => deps.leave(selfUpdate.relaunch()),
          held: () => party.held(),
          record
        });

  handle(Invoke.getUpdate, () => updater?.state() ?? null);
  handle(Invoke.checkForUpdate, () => updater?.checkNow() ?? null);
  handle(Invoke.chooseUpdate, (_caller, use: unknown) => updater?.choose(use === true) ?? null);
  handle(Invoke.restartForUpdate, () => {
    if (updater !== null) return updater.restartNow();
    deps.record('refused: a restart was asked for, and this client does not update itself');
    return false;
  });

  updater?.start();
  return {
    started: () => updater?.started(),
    party,
    dispose: () => updater?.dispose()
  };
}
