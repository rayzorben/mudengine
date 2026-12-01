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
import { forget, readStarting } from './pointers';
import { Updater } from './Updater';
import { updateLayout, updateLogLine } from './updateLayout';

export interface UpdatesDeps {
  transport: Pick<Transport, 'handle'>;
  host: Pick<Host, 'selfUpdate'>;
  homeRoot: string;
  /** `updates:` in the options file, read through. */
  settings(): UpdatesConfig;
  push(state: UpdateState): void;
  /** Into every open character's activity record. */
  record(text: string): void;
}

export interface Updates {
  /** A window drew, so the running build started. */
  started(): void;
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

  const updater =
    selfUpdate === null
      ? null
      : new Updater({
          layout,
          running: {
            commit: BUILD.commit,
            shell: selfUpdate.shell,
            downloaded: selfUpdate.downloaded
          },
          settings: deps.settings,
          limits: () => {
            const {
              pollMs,
              requestMs,
              downloadMs,
              mostManifestBytes,
              mostBuildBytes,
              mostUnpackedBytes,
              picturesAtOnce
            } = tuning().update;
            return {
              pollMs,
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
          record: (text) => {
            console.log(`update: ${text}`);
            deps.record(text);
            appendRotating(layout.log, updateLogLine(text), tuning().update.logBytes).catch(
              (error: unknown) => {
                console.error(`update: could not write ${layout.log}`, error);
              }
            );
          }
        });

  handle(Invoke.getUpdate, () => updater?.state() ?? null);
  handle(Invoke.checkForUpdate, () => updater?.checkNow() ?? null);
  handle(Invoke.chooseUpdate, (_caller, use: unknown) => updater?.choose(use === true) ?? null);

  updater?.start();
  return {
    started: () => updater?.started(),
    dispose: () => updater?.dispose()
  };
}
