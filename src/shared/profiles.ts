/**
 * A profile is a character.
 *
 * One YAML file in the profiles directory names one character: which server,
 * which account, which character slot, and anything about the client that this
 * character wants different from everyone else. See docs/profiles.md §2 and §3.
 *
 * Two rules shape everything here, and both are why this file exists rather
 * than a second copy of the options schema.
 *
 * 1. **A profile is a sparse overlay, never a copy of the options file.** The
 *    options template is copied once and never updated, so a setting added
 *    later is invisible in every file that predates it. If a profile were a
 *    full configuration, every future global setting would be permanently
 *    absent from every existing character — the automatic-login failure,
 *    multiplied by however many characters someone has. Resolving a profile
 *    therefore *merges* what it says onto the live global config and coerces
 *    the result through `normalizeConfig`, so a character inherits every
 *    setting it does not mention, including ones that do not exist yet.
 * 2. **A profile that cannot name a server is not a profile.** It is reported
 *    and skipped, never defaulted onto `connection:`, because a defaulted
 *    profile is a tab that silently dials somewhere the player never named.
 *
 * Dependency-free, like the rest of `src/shared`.
 */
import {
  DEFAULT_CONFIG,
  normalizeConfig,
  targetFromServer,
  type AppConfig,
  type LoginStep,
  type Server
} from './config';
import { type SafetyConfig } from './safety';
import { mergeMobRules, normalizeMobRules, type MobRule } from './mobRules';
import { asCoinNames, type CoinNames } from './coins';
import { textHash } from './hash';
import { asLowLives } from './lives';
import { SANE_DEFAULTS_KEY, SANE_DEFAULTS_PENDING } from './saneDefaults';
import { keyBlock } from './keys';
import { withMacroNames } from './macroBook';
import { asLocateWord, DEFAULT_LOCATE, type LocateWord } from './locate';
import { asSshAccount, type SshAccount } from './ssh';
import { ENCODINGS, type ConnectionTarget } from './types';
import { int, isRecord, oneOf, str } from './values';

/**
 * Identity colours a character may claim.
 *
 * Names from the theme rather than raw values, so a character's colour adapts
 * per theme and cannot become the glare source that a full-strength EGA hue
 * beside a dark slate is. `danger` is deliberately absent: it means trouble, and
 * a character permanently painted as trouble cannot report any.
 */
export const PROFILE_ACCENTS = ['cyan', 'green', 'amber', 'violet'] as const;
export type ProfileAccent = (typeof PROFILE_ACCENTS)[number];

/** Whether a value out of a profile file is an accent this client knows. */
export function isProfileAccent(value: unknown): value is ProfileAccent {
  return typeof value === 'string' && (PROFILE_ACCENTS as readonly string[]).includes(value);
}

/** One character, resolved and ready to run. */
export interface Profile {
  /**
   * The filename without its extension.
   *
   * Names the session, the log file, the capture, the tab and the decision
   * trace, which is why it is the filename rather than a generated id: renaming
   * a character is then a deliberate act with a visible consequence, and
   * `grep thorn` finds everything about it.
   */
  id: string;
  /** Display name. Defaults to the id. */
  name: string;
  target: ConnectionTarget;
  /** What it logs in to its realm's SSH server with, where the realm is reached by SSH. */
  ssh: SshAccount;
  /**
   * What to call the place this character plays, for a tab.
   *
   * The server's own name when the profile referred to one — "GreaterMUD
   * (local)" reads better than a bare hostname and is what the player wrote — and
   * the host when it spelled the address out inline.
   */
  serverName: string;
  /**
   * The realm database this character plays against — empty for the shipped one.
   *
   * Taken from the *server*, like the target and the menu script, because that
   * is what it is a property of: two characters on one realm cannot be walking
   * two different maps. It is not part of `config` for the same reason
   * `connection` is assembled rather than overlaid — a character stating it
   * again in its own file would be a second spelling of the same thing, and the
   * settings screen could not keep the two honest. See `Server.database`.
   */
  database: string;
  /**
   * How this character asks its realm where it stands: its own `locate:`, else
   * the realm's, else `rm` — resolved the way the login script is, a
   * character's own replacing its realm's. Beside `database` rather than in
   * `config` for that field's reason. See `shared/locate.ts`.
   */
  locate: LocateWord;
  /**
   * The realm's own words for the coins it renamed, the character's own
   * `coins:` over its realm's, coin by coin (todo 830). See `CoinNames`.
   */
  coins: CoinNames;
  /** Whether this character's realm is set as one with lootboxes. See `Server.lootboxes`. */
  lootboxes: boolean;
  /** Dial this character when the client starts. */
  autoConnect: boolean;
  /**
   * Dial this character again when a connection is **lost**.
   *
   * On by default, which `autoConnect` beside it deliberately is not, and the
   * difference is what each one costs when it is wrong. `autoConnect` opens a
   * connection nobody asked for; this one puts back a connection somebody
   * already had and the network took away — and on this server family a
   * character left standing in the realm while its client sits at a closed
   * socket is a character being killed while nobody watches.
   *
   * Absence therefore means *on*: a profile written before this existed gets
   * it, which is the one direction a default may be read that way here. It
   * never fires for a disconnect anybody asked for, and never once the player
   * has left the realm on purpose — see `Reconnect`.
   */
  autoReconnect: boolean;
  /** Failed dials in a row before reconnecting stops and says so; 0 never stops (todo 118). */
  reconnectTries: number;
  /**
   * At this many lives left or fewer, with automation on, the client asks
   * before it logs this character in, whether the dial is a reconnect, a
   * launch or Connect (todo 07). 0 never asks. See `src/shared/lives.ts`.
   */
  lowLives: number;
  /**
   * The file says `saneDefaults: pending`: the character was made on the
   * settings screen and has not yet had its sane defaults written, which
   * happens once its first stat sheet gives race, class and level
   * (`SaneDefaultsWatch`). The write takes the line out.
   */
  awaitsSaneDefaults: boolean;
  accent: ProfileAccent;
  /**
   * The complete options this character runs under: the global file with this
   * profile's overlay applied. Never a partial.
   */
  config: AppConfig;
}

/** A character file's `reconnectTries` when it says nothing: never stop dialling. */
export const DEFAULT_RECONNECT_TRIES = 0;

/** A file's or a field's `reconnectTries`, a whole number up to a million; blank is the default. */
export function asReconnectTries(value: unknown): number {
  return int(value, DEFAULT_RECONNECT_TRIES, 0, 1_000_000);
}

/** Either a character, or why there is not one. */
export type ProfileResult = { profile: Profile; error?: undefined } | { error: string };

/**
 * Applies a sparse patch to a value.
 *
 * Records merge key by key; **everything else replaces**, arrays included. A
 * profile that states `automation.rules` means *these rules*, not these as well
 * as the global ones — appending would make it impossible to remove a global
 * rule for one character, and silently dropping the global set would be worse
 * still. Replacement is the only rule that is obvious from reading the file.
 */
export function overlay(base: unknown, patch: unknown): unknown {
  if (patch === undefined) return base;
  if (!isRecord(patch) || !isRecord(base)) return patch;

  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    merged[key] = isRecord(value) && isRecord(base[key]) ? overlay(base[key], value) : value;
  }
  return merged;
}

/** Case-insensitive lookup by name, for `server:` references. */
function byName<T extends { name: string }>(entries: T[], name: string): T | undefined {
  const wanted = name.trim().toLowerCase();
  return entries.find((entry) => entry.name.toLowerCase() === wanted);
}

/**
 * The server a profile names: a reference into `servers:`, or an inline
 * mapping. Returns null when it names neither — see rule 2 above.
 */
function resolveServer(
  value: unknown,
  servers: Server[]
): {
  target: ConnectionTarget;
  name: string;
  login: LoginStep[];
  database: string;
  mobRules: MobRule[];
  hangPenalties: boolean | null;
  lootboxes: boolean;
  locate: LocateWord;
  coins: CoinNames;
  fleeGoto: string;
} | null {
  if (typeof value === 'string') {
    const found = byName(servers, value);
    return found
      ? {
          target: targetFromServer(found),
          name: found.name,
          login: found.login,
          database: found.database,
          mobRules: found.mobRules,
          hangPenalties: found.hangPenalties,
          lootboxes: found.lootboxes,
          locate: found.locate,
          coins: found.coins,
          fleeGoto: found.fleeGoto
        }
      : null;
  }

  if (isRecord(value)) {
    const host = str(value['host'], '');
    if (host.length === 0) return null;
    // Coerced by normalizeConfig below; this only has to be well-formed enough
    // to be recognisable as a target.
    const port = typeof value['port'] === 'number' ? value['port'] : DEFAULT_CONFIG.connection.port;
    const encoding = value['encoding'];
    return {
      // An address spelled out inline names no server entry, so there is no
      // script to inherit — the character's own, or the global default, wins.
      login: [],
      /*
       * The realm database, which an inline address *may* state.
       *
       * Unlike the script above there is nothing to inherit and nothing to
       * conflict with: an inline mapping is the realm declaration, spelled out
       * where the character sits rather than in a directory of its own. Saying
       * it here is still saying it once, about the place — a character on a
       * derivative reached by a bare `host:` would otherwise have no way to name
       * its map at all.
       */
      database: str(value['database'], ''),
      // An inline address names no server directory, so there is no realm list
      // to inherit — the character's own, over the global one, is the whole of
      // it. Same reasoning as `login` above.
      mobRules: [],
      hangPenalties: null,
      // An inline address has no realm file to say so; the realm menu still can.
      lootboxes: false,
      // The realm declaration, spelled out inline, may say it as `database` may.
      locate: asLocateWord(value['locate']) ?? DEFAULT_LOCATE,
      coins: asCoinNames(value['coins']),
      // And its teleport, which is as much a fact about the place.
      fleeGoto: str(value['fleeGoto'], '').trim(),
      target: {
        host,
        port,
        encoding: oneOf(encoding, ENCODINGS, DEFAULT_CONFIG.connection.encoding)
      },
      name: host
    };
  }

  return null;
}

/**
 * Folds the realm's monster list in between the global one and the character's.
 *
 * The one setting in `automation:` that is merged across scopes rather than
 * replaced, and it has to be done **after** `normalizeConfig` rather than as
 * part of the overlay, because `overlay` is the thing being worked around: by
 * the time it has run, a character that stated its own list has already
 * replaced the global one, and the two are no longer distinguishable inside
 * the merged record.
 *
 * So the three lists are read from where each is actually written — the base
 * file, the realm's `server.yaml`, and the character's own raw mapping — and
 * merged broadest-first by `mergeMobRules`. A character's row for a
 * monster wins over the realm's, and the realm's over the global one; a
 * monster only one scope names is kept by all three.
 *
 * Read from the *raw* profile rather than the merged config for the same
 * reason: `patch` has already flattened "stated nothing" and "stated a list"
 * into one value, and only the raw mapping still knows which happened.
 */
function withRealmMobRules(
  config: AppConfig,
  global: MobRule[],
  realm: MobRule[],
  raw: Record<string, unknown>
): AppConfig {
  const own = ownMobRules(raw);
  /*
   * Read from where each is actually written, not off the merged config:
   * `overlay` has already replaced the global list with the character's where
   * the character stated one, so by this point the merged value cannot tell
   * the two apart. `base` is the options file as parsed, `realm` the server's
   * own file, `own` the character's raw rows.
   */
  if (realm.length === 0 && own.length === 0) return config;
  const merged = mergeMobRules(global, realm, own);
  return {
    ...config,
    automation: {
      ...config.automation,
      combat: { ...config.automation.combat, mobRules: merged }
    }
  };
}

/**
 * The rows a character's own file states, before `overlay` flattened them.
 *
 * Exported because the settings screen needs the same distinction: it seeds
 * its form from these rather than from the resolved list, or saving would
 * write the realm's and the global file's rows into this character's own.
 */
export function ownMobRules(raw: Record<string, unknown>): MobRule[] {
  const automation = raw['automation'];
  if (!isRecord(automation)) return [];
  const combat = automation['combat'];
  if (!isRecord(combat)) return [];
  const rows = combat['mobRules'];
  return Array.isArray(rows) ? normalizeMobRules(rows) : [];
}

/**
 * The realm's answer to one `automation.safety` key, under a character that
 * gives none: whether a hang-up is charged (todo 01), the teleport's command
 * (todo 813). A character's own is read raw for the reason `ownMobRules` is:
 * after `overlay` an inherited value and a stated one look alike. Null on
 * either side leaves the config as the options file and the character made it.
 */
function withRealmSafety<B extends keyof SafetyConfig, K extends keyof SafetyConfig[B]>(
  config: AppConfig,
  block: B,
  key: K,
  realm: SafetyConfig[B][K] | null,
  own: unknown
): AppConfig {
  if (realm === null || own !== null) return config;
  const safety = config.automation.safety;
  const changed = { ...safety, [block]: { ...safety[block], [key]: realm } } as SafetyConfig;
  return { ...config, automation: { ...config.automation, safety: changed } };
}

/** A character's own `penalties`, or null where its file leaves it to the realm. */
export function ownHangPenalties(raw: Record<string, unknown>): boolean | null {
  const penalties = ownSafety(raw, 'hangUp', 'penalties');
  return typeof penalties === 'boolean' ? penalties : null;
}

/** A character's own teleport command, or null where its file leaves it to the realm. */
export function ownFleeGotoCommand(raw: Record<string, unknown>): string | null {
  const command = ownSafety(raw, 'fleeGoto', 'command');
  return typeof command === 'string' && command.trim().length > 0 ? command.trim() : null;
}

/** One key of one `automation.safety` block, as the character's own file states it. */
function ownSafety(raw: Record<string, unknown>, block: string, key: string): unknown {
  const automation = raw['automation'];
  if (!isRecord(automation)) return undefined;
  const safety = automation['safety'];
  if (!isRecord(safety)) return undefined;
  const found = safety[block];
  return isRecord(found) ? found[key] : undefined;
}

/**
 * What a realm calls things and has, read by the session through `Vocabulary`:
 * its locate word, its coins, and whether it is set as one with lootboxes.
 */
export type RealmWords = Pick<Profile, 'locate' | 'coins' | 'lootboxes'>;

/** A realm that states no words of its own: asked with `rm`, and the stock coins. */
export const UNSTATED_REALM_WORDS: RealmWords = Object.freeze({
  locate: DEFAULT_LOCATE,
  coins: {},
  lootboxes: false
});

/**
 * A character's own locate word, or null where its file leaves it to the
 * realm — a word this client does not know included, since it was never a
 * choice the form could show.
 */
export function ownLocate(raw: Record<string, unknown>): LocateWord | null {
  return asLocateWord(raw['locate']);
}

/**
 * The account a profile states, inline. Every character carries its own
 * username and password rather than naming a shared one — two characters on
 * the same BBS account simply state the same username twice, and if their
 * passwords drift apart that is theirs to notice, not the client's to prevent.
 */
function resolveAccount(value: unknown): { username: string; password: string } | null {
  if (!isRecord(value)) return null;
  const username = str(value['username'], '');
  if (username.length === 0) return null;
  return { username, password: str(value['password'], '') };
}

/**
 * A stable accent for a character that has not chosen one.
 *
 * Derived from the id rather than from position in the list, so adding a
 * character does not repaint the others. Identity that shifts because somebody
 * else arrived is not identity.
 */
function accentFor(id: string): ProfileAccent {
  return PROFILE_ACCENTS[textHash(id) % PROFILE_ACCENTS.length] as ProfileAccent;
}

/**
 * Turns one parsed profile file into a character, or says why it cannot.
 *
 * `baseSource` is the **parsed options file, before coercion** — not the coerced
 * `AppConfig`. That distinction is load-bearing and was found the hard way:
 * `normalizeConfig` is not idempotent. A rule's `when: 'every 3s'` becomes a
 * parsed trigger object and its `if: ['hp < 0.3']` becomes guard objects, and
 * feeding those back through the parser produces nothing — so overlaying onto
 * an already-normalised config silently emptied `automation.rules` for every
 * character. Any block whose coerced shape differs from its YAML shape would
 * have gone the same way.
 *
 * So a profile is an overlay on the *file*, and the sum is coerced exactly once.
 * A character still inherits every setting it does not mention, including
 * settings added to the client after its file was written.
 */
export function resolveProfile(id: string, raw: unknown, baseSource: unknown): ProfileResult {
  if (!isRecord(raw)) return { error: `${id}: not a mapping` };

  const base = normalizeConfig(baseSource);

  const server = resolveServer(raw['server'], base.servers);
  if (!server) {
    const named = typeof raw['server'] === 'string' ? ` "${raw['server']}"` : '';
    return {
      error:
        `${id}: no server${named}. Name one from \`servers:\` or give host and port inline — ` +
        'a profile is never defaulted onto `connection:`, because that would dial somewhere ' +
        'you did not choose.'
    };
  }

  const target = server.target;
  const account = resolveAccount(raw['account']);
  const login = isRecord(raw['login']) ? raw['login'] : {};

  /*
   * `enabled` defaults to *true* here, where the global `connection.login`
   * defaults to false. The difference is deliberate: `connection:` is the ad-hoc
   * path, where a client that sends an empty username at every connection is
   * worse than one that waits, whereas a profile exists precisely to say "this
   * is my character, log me in". Credentials still gate it — `LoginAutomator`
   * ignores `enabled` without a username and password — and every safety rule
   * holds unchanged: a rejected password is never retried, a repeated prompt
   * stops the sequence, a missing answer leaves the prompt alone.
   */
  const credentials = account ?? { username: '', password: '' };
  const patch = overlay(
    // Anything the profile says about the client generally — automation, ui,
    // logging — is the overlay. The connection block is assembled from the
    // fields above rather than taken from the file, so a profile cannot state
    // a host in two places and disagree with itself.
    withoutProfileKeys(withMacroNames(raw)),
    {
      // Over the options file's keys as they load, MegaMUD's where it states none (todo 134).
      ...(isRecord(raw['keys']) ? { keys: macroBlocks(raw, baseSource).keys } : {}),
      connection: {
        host: target.host,
        port: target.port,
        encoding: target.encoding,
        login: {
          enabled: credentials.username.length > 0,
          /*
           * The BBS's own menu script, unless this character states one.
           *
           * A script belongs to the *server*: every character on one BBS meets
           * the same menus. What differs per character is the account and the
           * character slot, and a character that needs a different slot says so
           * by giving its own `steps` — which is why this is a plain override
           * rather than a merge. Merging two scripts would answer the same menu
           * twice, and the second answer would arrive at whatever came next.
           */
          ...(server.login.length > 0 ? { steps: server.login } : {}),
          ...login,
          username: credentials.username,
          password: credentials.password
        }
      }
    }
  );

  const accent = raw['accent'];
  return {
    profile: {
      id,
      name: str(raw['name'], id),
      target,
      ssh: asSshAccount(raw['ssh']),
      serverName: server.name,
      database: server.database,
      locate: ownLocate(raw) ?? server.locate,
      coins: { ...server.coins, ...asCoinNames(raw['coins']) },
      lootboxes: server.lootboxes,
      autoConnect: raw['autoConnect'] === true,
      // `!== false`, not `=== true`: this one is on unless the file says
      // otherwise. See the field.
      autoReconnect: raw['autoReconnect'] !== false,
      reconnectTries: asReconnectTries(raw['reconnectTries']),
      lowLives: asLowLives(raw['lowLives']),
      awaitsSaneDefaults: raw[SANE_DEFAULTS_KEY] === SANE_DEFAULTS_PENDING,
      accent: isProfileAccent(accent) ? accent : accentFor(id),
      // Merged onto the file as written, then coerced by the same function the
      // options file goes through: one place decides what a valid value is, and
      // it runs exactly once.
      config: withRealmSafety(
        withRealmSafety(
          withRealmMobRules(
            normalizeConfig(overlay(withMacroNames(baseSource), patch)),
            base.automation.combat.mobRules,
            server.mobRules,
            raw
          ),
          'hangUp',
          'penalties',
          server.hangPenalties,
          ownHangPenalties(raw)
        ),
        'fleeGoto',
        'command',
        server.fleeGoto.length > 0 ? server.fleeGoto : null,
        ownFleeGotoCommand(raw)
      )
    }
  };
}

/**
 * A character's `keys:` and `automation.aliases` laid over the options
 * file's, as `resolveProfile` lays them (todo 134): by the name each loads
 * as, a character's keys over MegaMUD's where the options file states none.
 */
export function macroBlocks(
  raw: unknown,
  baseSource: unknown
): { keys: unknown; aliases: unknown } {
  const own = withMacroNames(raw);
  const base = withMacroNames(baseSource);
  const ownFile = isRecord(own) ? own : {};
  const baseFile = isRecord(base) ? base : {};
  const aliasesOf = (file: Record<string, unknown>): unknown =>
    isRecord(file['automation']) ? file['automation']['aliases'] : undefined;
  return {
    keys: isRecord(ownFile['keys'])
      ? overlay(keyBlock(baseFile['keys']), ownFile['keys'])
      : baseFile['keys'],
    aliases: overlay(aliasesOf(baseFile), aliasesOf(ownFile))
  };
}

/**
 * Strips the keys that describe the character itself, leaving the overlay.
 *
 * `server`, `account` and `login` are resolved into `connection:` above, and
 * `locate` into the profile beside it; `name`, `accent`, `autoConnect`,
 * `autoReconnect`, `reconnectTries`, `lowLives` and `saneDefaults` are properties of the profile rather than of the client.
 * Leaving them in would put keys into the merged config that `normalizeConfig`
 * does not know, which is harmless but misleading to read.
 */
function withoutProfileKeys(raw: Record<string, unknown>): Record<string, unknown> {
  const {
    server,
    account,
    ssh,
    login,
    locate,
    coins,
    name,
    accent,
    autoConnect,
    autoReconnect,
    reconnectTries,
    lowLives,
    saneDefaults,
    ...rest
  } = raw;
  void server;
  void account;
  void ssh;
  void login;
  void locate;
  void coins;
  void name;
  void accent;
  void autoConnect;
  void autoReconnect;
  void reconnectTries;
  void lowLives;
  void saneDefaults;
  return rest;
}
