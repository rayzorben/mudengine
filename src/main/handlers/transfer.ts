/**
 * The settings screen's Export and Import for a character: where the file
 * goes, where it comes from, and the channels. What is in the file is
 * `config/CharacterTransfer.ts`.
 *
 * The host says where: the player's choice in a dialog on the desktop; in a
 * browser, `exports/` under the home, then downloaded into the tab
 * (`WebHost.chooseSaveFile`, `Host.deliver`), and the tab's own home picker
 * for an import (`lib/pickers.ts`).
 */
import { asProfileId } from '../../shared/drafts';
import { fileSlug } from '../../shared/files';
import { Invoke, type CharacterImport, type SavedFile } from '../../shared/ipc';
import { exportCharacter, importCharacter } from '../config/CharacterTransfer';
import { yamlFault } from '../config/YamlFile';
import type { Host } from '../host/Host';
import type { Home } from '../app/home';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { readChosenFile, unreadable, writeChosenFile } from '../host/chosenFile';

export interface TransferDeps {
  home: Home;
  host: Pick<Host, 'transport' | 'chooseFile' | 'chosenPath' | 'chooseSaveFile' | 'deliver'>;
  /** Whether a loaded character already uses this id, file or no file. */
  loaded(id: string): boolean;
  /** An import has written its files: the stores read them now rather than at their next check. */
  imported(): void;
}

export function handleCharacterTransfer({ home, host, loaded, imported }: TransferDeps): void {
  const { handle } = host.transport;

  handle(
    Invoke.exportCharacter,
    async (caller, rawId: unknown, rawPassword: unknown): Promise<SavedFile> => {
      const id = asProfileId(rawId);
      if (id === null) return { kind: 'refused', error: t('app.profiles.noSuchCharacter') };
      const built = await exportCharacter(home, id, rawPassword === true);
      if (!built.ok) return { kind: 'refused', error: built.error };
      return writeChosenFile(
        host,
        caller,
        {
          title: t('app.dialog.exportCharacterTitle'),
          defaultName: `${fileSlug(built.name)}-${new Date().toISOString().slice(0, 10)}.tar.gz`,
          extensions: ['gz'],
          extensionsLabel: t('app.dialog.characterFileFilter')
        },
        built.bytes,
        (message) => t('app.transfer.exportFailed', { message })
      );
    }
  );

  handle(Invoke.chooseCharacterFile, (caller) =>
    host.chooseFile(caller, {
      title: t('app.dialog.importCharacterTitle'),
      extensions: ['gz'],
      extensionsLabel: t('app.dialog.characterFileFilter'),
      allFilesLabel: t('app.dialog.allFilesFilter')
    })
  );

  handle(Invoke.importCharacter, async (caller, rawFile: unknown): Promise<CharacterImport> => {
    const { maxImportBytes } = tuning().transfer;
    const notACharacter = t('app.transfer.notACharacter');
    const read = await readChosenFile(host, caller, rawFile, maxImportBytes, notACharacter);
    if (!read.ok) return { kind: 'refused', error: read.error };
    let result: CharacterImport;
    try {
      result = await importCharacter(home, read.bytes, {
        maxBytes: maxImportBytes,
        taken: loaded
      });
    } catch (error) {
      return { kind: 'refused', error: unreadable(String(rawFile), yamlFault(error)) };
    }
    if (result.kind === 'imported') imported();
    return result;
  });
}
