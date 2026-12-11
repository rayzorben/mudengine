/**
 * Import From MegaMUD: a MegaMUD character file (`Chars/<name>.ini`) read
 * into a character's own settings, on the settings screen while making one
 * or afterwards. What each ini key becomes is `shared/megamudIni.ts`.
 *
 * The file is read again for the write, and only the settings the window
 * kept are written, by path: the values are the file's, never the window's.
 * A write takes out a new character's `saneDefaults: pending`, so the first
 * stat sheet does not lay the recommended settings over the player's own.
 */
import type { AppConfig, AutomationConfig } from '../../shared/config';
import type { SettingsEditor } from '../config/SettingsEditor';
import { Invoke, type SessionId } from '../../shared/ipc';
import { namedWrites, type LayerWrite } from '../../shared/extensions';
import {
  isMegamudIni,
  megamudName,
  megamudWrites,
  readIni,
  type MegamudOffer
} from '../../shared/megamudIni';
import { asSanePaths, chosenWrites, saneChanges } from '../../shared/saneDefaults';
import type { Caller, Host } from '../host/Host';
import { readChosenFile } from '../host/chosenFile';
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

export function handleMegamud({ host, settings, profile, options, record }: MegamudDeps): void {
  const { handle } = host.transport;
  const automation = (id: string | null): AutomationConfig | null =>
    id === null ? options().automation : (profile(id)?.config.automation ?? null);
  // The sane defaults are settled too, so the first stat sheet leaves these alone.
  const write = (id: string, writes: readonly LayerWrite[]): string | null => {
    const result = settings().setAutomationValues(id, writes, 'sane-defaults');
    return result.ok ? null : result.error;
  };

  /** The file's settings and the character's now, or why there are none. */
  const read = async (
    caller: Caller,
    rawId: unknown,
    rawFile: unknown
  ): Promise<
    | { ok: true; name: string | null; writes: LayerWrite[]; now: AutomationConfig }
    | { ok: false; error: string }
  > => {
    const id = typeof rawId === 'string' ? rawId : null;
    const now = rawId === null || id !== null ? automation(id) : null;
    if (now === null) return { ok: false, error: t('app.profiles.noSuchCharacter') };
    const notIni = t('app.megamud.notIni');
    const file = await readChosenFile(host, caller, rawFile, tuning().transfer.maxIniBytes, notIni);
    if (!file.ok) return file;
    const ini = readIni(file.bytes.toString('latin1'));
    if (!isMegamudIni(ini)) return { ok: false, error: notIni };
    return { ok: true, name: megamudName(ini), writes: megamudWrites(ini), now };
  };

  handle(Invoke.chooseMegamudFile, (caller) =>
    host.chooseFile(caller, {
      title: t('app.dialog.megamudTitle'),
      extensions: ['ini'],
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
      return { ok: true, name: found.name, changes: saneChanges(found.now, found.writes) };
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
      const chosen = chosenWrites(found.writes, paths);
      if (chosen.length === 0) return null;
      record(id, 'megamud', `kept from ${String(rawFile)}: ${namedWrites(chosen)}`);
      const refusal = write(id, chosen);
      return refusal === null ? null : refuse(id, refusal);
    }
  );
}
