import type { ReactNode } from 'react';

import { t } from '../lib/i18n';

/** What the form under the row edits, which names the removal. */
export type EditedThing = 'character' | 'realm';

/** The removal's button and its question, by what it removes. */
function removalWords(of: EditedThing): { remove: string; confirm: string } {
  switch (of) {
    case 'character':
      return {
        remove: t('settings.actions.removeCharacter'),
        confirm: t('settings.actions.confirmRemoveCharacter')
      };
    case 'realm':
      return {
        remove: t('settings.actions.removeRealm'),
        confirm: t('settings.realms.confirmRemove')
      };
    default: {
      const never: never = of;
      return never;
    }
  }
}

export interface EditorActionsProps {
  /**
   * The create button's words for a file not yet on disk, or null while
   * editing one. Creating takes a press and editing does not: a half-typed
   * name is a different character or realm, so an auto-saved new one would
   * write a directory per keystroke.
   */
  create: string | null;
  /** How the saving is going and the way back (`FormActions`), while editing. */
  status: ReactNode;
  /** The removal has been asked for and waits on its answer. */
  confirming: boolean;
  /**
   * What is removed, named on the button: under a section of lists that each
   * have a Remove of their own, a bare "Remove" read as clearing the section.
   */
  of: EditedThing;
  /** Absent where the thing cannot be removed here: no removal is drawn. */
  onAsk: (() => void) | undefined;
  onRemove(): void;
  onKeep(): void;
}

/**
 * The row under a character's or a realm's form: the create button, or the
 * saving and the removal. The removal is asked first, because it may destroy
 * the only record of a password; the file is backed up beside itself either way.
 */
export default function EditorActions({
  create,
  status,
  confirming,
  of,
  onAsk,
  onRemove,
  onKeep
}: EditorActionsProps): React.JSX.Element {
  if (create !== null) {
    return (
      <button className="primary" type="submit">
        {create}
      </button>
    );
  }
  const words = removalWords(of);
  return (
    <>
      {status}
      {confirming ? (
        <>
          <span className="hint">{words.confirm}</span>
          <button className="danger" onClick={onRemove} type="button">
            {t('settings.actions.confirmYes')}
          </button>
          <button className="quiet" onClick={onKeep} type="button">
            {t('settings.actions.confirmKeep')}
          </button>
        </>
      ) : onAsk === undefined ? null : (
        <button className="quiet" onClick={onAsk} type="button">
          {words.remove}
        </button>
      )}
    </>
  );
}
