/**
 * Import From MegaMUD: a MegaMUD character file (`Chars/<name>.ini`), or a
 * player list (`PLAYERS.md`) by itself, read into a character's own settings,
 * on the settings screen while making one or afterwards. What each ini key
 * becomes is `shared/megamudIni.ts`, and what each player may ask for with
 * `@` commands `shared/megamudRemotes.ts`.
 *
 * The file is read again for the write, and only the settings the window
 * kept are written, by path: the values are the file's, never the window's.
 * Writing a character file's settings takes out a new character's
 * `saneDefaults: pending`, so the first stat sheet does not lay the
 * recommended settings over the player's own. A player list by itself has
 * none of them, so it leaves that mark in.
 */
import type { AppConfig, AutomationConfig } from '../../shared/config';
import type { SettingsEditor } from '../config/SettingsEditor';
import { Invoke, type SessionId } from '../../shared/ipc';
import { namedWrites, type LayerWrite } from '../../shared/extensions';
import {
  isMegamudIni,
  megamudBbs,
  megamudName,
  megamudWrites,
  readIni,
  type MegamudOffer
} from '../../shared/megamudIni';
import { megamudGrants, partGrants, type MegamudPlayer } from '../../shared/megamudRemotes';
import { MOST_PLAYER_GRANTS } from '../../shared/remotes';
import { asSanePaths, chosenWrites, saneChanges } from '../../shared/saneDefaults';
import type { Caller, Host } from '../host/Host';
import { playersFilesFor, readMegamudPlayers } from '../config/MegamudPlayers';
import { readChosenFile, readWithin, unreadable } from '../host/chosenFile';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';

export interface MegamudDeps {
  host: Pick<Host, 'transport' | 'chooseFile' | 'chosenPath'>;
  settings(): Pick<SettingsEditor, 'setAutomationValues'>;
  /** A character's settings as its file resolves; undefined for no such character. */
  profile(id: SessionId): { config: AppConfig } | undefined;
  /** The options file's settings, which a character being made starts from. */
  options(): AppConfig;
  /** Into the activity record, before the write. */
  record(id: SessionId, tag: string, text: string): void;
}

/** What a chosen file states, before it is set against a character's settings. */
interface MegamudFile {
  kind: 'character' | 'players';
  name: string | null;
  writes: LayerWrite[];
  players: MegamudPlayer[];
  /** What it could not give, in sentences. */
  notes: string[];
}

/** The player lists MegaMUD would load with this character file, one after another. */
async function playersBeside(
  file: string,
  bbs: string | null
): Promise<Pick<MegamudFile, 'players' | 'notes'>> {
  const players: MegamudPlayer[] = [];
  const notes: string[] = [];
  let files: string[] = [];
  try {
    files = await playersFilesFor(file, bbs);
    if (files.length === 0) notes.push(t('app.megamud.noPlayers'));
  } catch (error) {
    notes.push(unreadable(file, error));
  }
  for (const each of files) {
    try {
      const bytes = await readWithin(each, tuning().transfer.maxPlayersBytes);
      const read = bytes === null ? null : readMegamudPlayers(bytes);
      if (read === null) notes.push(t('app.megamud.badPlayers', { file: each }));
      else players.push(...read);
    } catch (error) {
      notes.push(unreadable(each, error));
    }
  }
  return { players, notes };
}

/** What a chosen file states: a player list by itself, or a character file and its lists; null for neither. */
async function megamudFile(file: string, bytes: Buffer): Promise<MegamudFile | null> {
  const listed = readMegamudPlayers(bytes);
  if (listed !== null)
    return { kind: 'players', name: null, writes: [], players: listed, notes: [] };
  if (bytes.length > tuning().transfer.maxIniBytes) return null;
  const ini = readIni(bytes.toString('latin1'));
  if (!isMegamudIni(ini)) return null;
  const beside = await playersBeside(file, megamudBbs(ini));
  return { kind: 'character', name: megamudName(ini), writes: megamudWrites(ini), ...beside };
}

export function handleMegamud({ host, settings, profile, options, record }: MegamudDeps): void {
  const { handle } = host.transport;
  const automation = (id: string | null): AutomationConfig | null =>
    id === null ? options().automation : (profile(id)?.config.automation ?? null);
  const write = (
    id: string,
    writes: readonly LayerWrite[],
    kind: MegamudFile['kind']
  ): string | null => {
    const parted = partGrants(writes);
    const result = settings().setAutomationValues(
      id,
      parted.settings,
      kind === 'character' ? 'sane-defaults' : null,
      parted.grants
    );
    return result.ok ? null : result.error;
  };

  /** The file's settings and the character's now, or why there are none. */
  const read = async (
    caller: Caller,
    rawId: unknown,
    rawFile: unknown
  ): Promise<
    | {
        ok: true;
        kind: MegamudFile['kind'];
        name: string | null;
        writes: LayerWrite[];
        note: string | null;
        now: AutomationConfig;
      }
    | { ok: false; error: string }
  > => {
    const id = typeof rawId === 'string' ? rawId : null;
    const now = rawId === null || id !== null ? automation(id) : null;
    if (now === null) return { ok: false, error: t('app.profiles.noSuchCharacter') };
    const notIni = t('app.megamud.notIni');
    const { maxPlayersBytes } = tuning().transfer;
    const chosen = await readChosenFile(host, caller, rawFile, maxPlayersBytes, notIni);
    if (!chosen.ok) return chosen;
    const stated = await megamudFile(chosen.file, chosen.bytes);
    if (stated === null) return { ok: false, error: notIni };
    const { writes, left } = megamudGrants(stated.players, now.remotes);
    const notes = [
      ...stated.notes,
      ...(left > 0 ? [t('app.megamud.playersLeft', { count: left, most: MOST_PLAYER_GRANTS })] : [])
    ];
    return {
      ok: true,
      kind: stated.kind,
      name: stated.name,
      writes: [...stated.writes, ...writes],
      note: notes.length > 0 ? notes.join(' ') : null,
      now
    };
  };

  handle(Invoke.chooseMegamudFile, (caller) =>
    host.chooseFile(caller, {
      title: t('app.dialog.megamudTitle'),
      extensions: ['ini', 'md'],
      extensionsLabel: t('app.dialog.megamudFilter'),
      allFilesLabel: t('app.dialog.allFilesFilter')
    })
  );

  /** A refusal into the activity record, the character's or every one's, on its way back. */
  const refuse = (rawId: unknown, refusal: string): string => {
    record(typeof rawId === 'string' ? rawId : '', 'refused', `megamud settings: ${refusal}`);
    return refusal;
  };

  handle(
    Invoke.megamudSettings,
    async (caller, rawId: unknown, rawFile: unknown): Promise<MegamudOffer> => {
      const found = await read(caller, rawId, rawFile);
      if (!found.ok) return { ok: false, error: refuse(rawId, found.error) };
      const { name, note } = found;
      if (note !== null)
        record(
          typeof rawId === 'string' ? rawId : '',
          'megamud',
          `reading ${String(rawFile)}: ${note}`
        );
      return { ok: true, name, changes: saneChanges(found.now, found.writes), note };
    }
  );

  handle(
    Invoke.adoptMegamudSettings,
    async (caller, rawId: unknown, rawFile: unknown, rawPaths: unknown): Promise<string | null> => {
      if (typeof rawId !== 'string') return refuse(rawId, t('app.profiles.noSuchCharacter'));
      const id = rawId;
      const paths = asSanePaths(rawPaths);
      if (paths === null) return refuse(id, t('app.megamud.badPaths'));
      const found = await read(caller, id, rawFile);
      if (!found.ok) return refuse(id, found.error);
      if (paths.length === 0) return null;
      const chosen = chosenWrites(found.writes, paths);
      // The file is read twice, and one it stated then may be locked or half written now.
      if (chosen.length < new Set(paths).size)
        return refuse(id, [t('app.megamud.changed'), found.note ?? ''].join(' ').trim());
      record(id, 'megamud', `kept from ${String(rawFile)}: ${namedWrites(chosen)}`);
      const refusal = write(id, chosen, found.kind);
      return refusal === null ? null : refuse(id, refusal);
    }
  );
}
