/**
 * The control API's settings (2026-12-06): a second HTTP port a script or an
 * AI agent asks anything of and changes anything through, behind one password
 * the player chooses. Off by default, and it listens on this machine alone
 * until `network` is on. Used by the whole install, and copied into no realm
 * or character. Beside `config.ts`, which composes it into `AppConfig`.
 *
 * The password stays in main, as a realm's does: a window is told only
 * whether one is set (`ApiStatus.passwordSet`), the settings form carries
 * `ApiSwitches`, and a new one is set through its own call
 * (`Invoke.setApiPassword`).
 */
import { bool, int, isRecord } from './values';

export interface ApiConfig {
  /** Listen at all. Nothing listens while the password is blank. */
  enabled: boolean;
  /** The port, apart from the browser client's. */
  port: number;
  /** The one password, the player's own choice; whoever holds it holds every character. */
  password: string;
  /** Answer other machines too. Off, only this machine reaches it. */
  network: boolean;
}

/** What the settings form holds: everything but the password. */
export type ApiSwitches = Omit<ApiConfig, 'password'>;

/** The longest password kept: a passphrase fits, a pasted file does not. */
export const API_PASSWORD_MOST = 200;

export const DEFAULT_API: ApiConfig = {
  enabled: false,
  port: 8787,
  password: '',
  network: false
};

export function normalizeApi(raw: unknown): ApiConfig {
  const block = isRecord(raw) ? raw : {};
  const password = block['password'];
  return {
    enabled: bool(block['enabled'], DEFAULT_API.enabled),
    port: int(block['port'], DEFAULT_API.port, 1, 65535),
    // As typed, spaces included: a password trimmed here is one the player cannot sign in with.
    password: typeof password === 'string' ? password.slice(0, API_PASSWORD_MOST) : '',
    network: bool(block['network'], DEFAULT_API.network)
  };
}

/** The settings without the password, for the form and for a draft off the wire. */
export function apiSwitches(raw: unknown): ApiSwitches {
  const { enabled, port, network } = normalizeApi(raw);
  return { enabled, port, network };
}

/** A configuration as a window may hold it: the control API's password blank. */
export function hidingApiPassword<T extends { api: ApiConfig }>(config: T): T {
  return config.api.password.length === 0
    ? config
    : { ...config, api: { ...config.api, password: '' } };
}

/** What the settings page says about the API: where it answers, or why it does not. */
export interface ApiStatus {
  listening: boolean;
  /** `http://address:port` for each address it answers on; empty while it is not listening. */
  addresses: readonly string[];
  /** Why it is on and not listening, in words for the page; null while off or listening. */
  problem: string | null;
  /** Whether a password is set; the password itself never reaches a window. */
  passwordSet: boolean;
}

export const API_OFF: ApiStatus = {
  listening: false,
  addresses: [],
  problem: null,
  passwordSet: false
};
