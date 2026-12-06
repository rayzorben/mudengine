/**
 * The settings footer's file buttons, the ones the page shown has a use for:
 * open the options file, the characters or the realms folder, and on the
 * Characters page export or import a character (todo 000), with Import From
 * MegaMUD beside them while a new character is on the page.
 *
 * Export asks first whether the account password goes in the file, because
 * the file is made to be carried to another computer. What the file holds is
 * `main/config/CharacterTransfer.ts`.
 */
import { useState } from 'react';

import MegamudPick from './MegamudPick';

import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { MegamudChoice } from '../lib/megamud';
import { errorMessage } from '@shared/values';

/** The folders and the file the footer opens, each in the file manager. */
export interface SettingsFolders {
  options(): void;
  characters(): void;
  realms(): void;
}

/**
 * Which page the footer sits under: MudEngine and Global edit the options
 * file, so they share one set of buttons.
 */
export type FooterPage = 'options' | 'characters' | 'realms';

export interface SettingsPathsProps {
  page: FooterPage;
  /** The character open in the form, or null when none is. */
  character: string | null;
  /** The new character's MegaMUD file, or null when the page is not a new character. */
  megamud: MegamudChoice | null;
  folders: SettingsFolders;
  /** One line in the footer: a refusal, or what was done. */
  report(problem: string | null, saved: string | null): void;
  /**
   * A character was imported under this id: show it. Resolves once it is
   * open, so the report that follows is not cleared by opening it.
   */
  onImported(id: string): Promise<void>;
}

export default function SettingsPaths({
  page,
  character,
  megamud,
  folders,
  report,
  onImported
}: SettingsPathsProps) {
  const api = window.mudengine;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = (work: () => Promise<void>): void => {
    setBusy(true);
    report(null, null);
    work()
      .catch((error: unknown) => report(errorMessage(error), null))
      .finally(() => setBusy(false));
  };

  const exportWith = (password: boolean): void => {
    setAsking(false);
    if (character === null) return;
    run(async () => {
      const result = await api.exportCharacter(character, password);
      if (result.kind === 'refused') report(result.error, null);
      else if (result.kind === 'written') {
        report(null, t('settings.transfer.exported', { file: result.file }));
      }
    });
  };

  const importOne = (): void =>
    run(async () => {
      const file = await api.chooseCharacterFile();
      if (file === null) return;
      const result = await api.importCharacter(file);
      if (result.kind === 'refused') return report(result.error, null);
      await onImported(result.id);
      report(
        null,
        [t('settings.transfer.imported', { characterName: result.name }), ...result.notes].join(' ')
      );
    });

  const open = (label: string, reveal: () => void): React.JSX.Element => (
    <button className="quiet" onClick={reveal} onMouseDown={keepFocus} type="button">
      {label}
    </button>
  );
  const optionsFile = open(t('settings.footer.openConfig'), folders.options);
  const charactersFolder = open(t('settings.footer.openProfiles'), folders.characters);

  /*
   * Everything this screen does not cover is one click away, and saying so is
   * what keeps the screen from having to grow into a YAML editor. A page shows
   * only what it has a use for: with no character chosen there is nothing to
   * export, and the realms are in their own folder.
   */
  switch (page) {
    case 'options':
      return (
        <span className="settings-paths">
          {optionsFile}
          {charactersFolder}
        </span>
      );
    case 'realms':
      return (
        <span className="settings-paths">
          {open(t('settings.footer.openRealms'), folders.realms)}
          {optionsFile}
        </span>
      );
    case 'characters':
      break;
    default: {
      const never: never = page;
      return never;
    }
  }

  return (
    <span className="settings-paths">
      {asking ? (
        <>
          <span className="hint">{t('settings.transfer.askPassword')}</span>
          <button
            className="quiet"
            onClick={() => exportWith(false)}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('settings.transfer.withoutPassword')}
          </button>
          <button
            className="quiet"
            onClick={() => exportWith(true)}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('settings.transfer.withPassword')}
          </button>
          <button
            className="quiet"
            onClick={() => setAsking(false)}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('settings.transfer.cancel')}
          </button>
        </>
      ) : (
        <>
          <button
            className="quiet"
            disabled={busy || character === null}
            onClick={() => setAsking(true)}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('settings.transfer.export')}
          </button>
          <button
            className="quiet"
            disabled={busy}
            onClick={importOne}
            onMouseDown={keepFocus}
            type="button"
          >
            {t('settings.transfer.import')}
          </button>
          {megamud !== null && <MegamudPick {...megamud} busy={busy} report={report} run={run} />}
        </>
      )}
      {optionsFile}
      {charactersFolder}
    </span>
  );
}
