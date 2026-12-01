/**
 * The client's own update settings: which channel it follows and whether a
 * downloaded build is used at the next start without being asked. Used by the
 * whole install, and copied into no realm or character. Beside `config.ts`,
 * which composes it into `AppConfig`.
 */
import { UPDATE_CHANNELS, type UpdateChannel } from './update';
import { bool, isRecord, oneOf } from './values';

export interface UpdatesConfig {
  channel: UpdateChannel;
  /** Use each downloaded build at the next start. Off: only one chosen in the window. */
  always: boolean;
}

export const DEFAULT_UPDATES: UpdatesConfig = {
  channel: 'release',
  always: false
};

export function normalizeUpdates(raw: unknown): UpdatesConfig {
  const block = isRecord(raw) ? raw : {};
  return {
    channel: oneOf(block['channel'], UPDATE_CHANNELS, DEFAULT_UPDATES.channel),
    always: bool(block['always'], DEFAULT_UPDATES.always)
  };
}
