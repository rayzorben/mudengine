import { useState } from 'react';

import Icon from './Icon';
import SettingsCompareDialog, {
  type CompareWords,
  type SettingsCompareDialogProps
} from './SettingsCompareDialog';

import { keepFocus } from '../lib/focus';

/** What a press found to compare: the dialog's offer and words, and how the kept ones are written. */
export interface Compared {
  offer: SettingsCompareDialogProps['offer'];
  words: CompareWords;
  /** Writes the settings at these paths; the refusal, or null. */
  adopt(paths: string[]): Promise<string | null>;
}

export interface SettingsCompareButtonProps {
  /** Which button this is, as the page and its checks address it. */
  name: 'recommended' | 'megamud';
  label: string;
  /** What to show; null when there is nothing to open, such as a dismissed file picker. */
  ask(): Promise<Compared | null>;
}

/** The settings heading is the panel's drag handle: a press here is this control's, not a drag. */
const keepOffTheHandle = (event: React.SyntheticEvent): void => event.stopPropagation();

/**
 * A button in the settings heading that opens `SettingsCompareDialog` on what
 * `ask` found (Compare Recommended Settings, Import From MegaMUD). The ticked
 * settings are written into the character's file, which the form then
 * reloads from. A refusal stays beside the button, or in the dialog while it
 * is open.
 */
export default function SettingsCompareButton({
  name,
  label,
  ask
}: SettingsCompareButtonProps): React.JSX.Element {
  const [compared, setCompared] = useState<Compared | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = (): void => {
    setError(null);
    ask()
      .then(setCompared)
      .catch((reason: unknown) => setError(String(reason)));
  };
  const adopt = (paths: string[]): void => {
    compared
      ?.adopt(paths)
      .then((refusal) => {
        setError(refusal);
        if (refusal === null) setCompared(null);
      })
      .catch((reason: unknown) => setError(String(reason)));
  };

  return (
    <span
      className="settings-compare-slot"
      onDoubleClick={keepOffTheHandle}
      onPointerDown={keepOffTheHandle}
    >
      {compared === null && error !== null && <span className="hint">{error}</span>}
      <button
        className="settings-compare"
        data-compare={name}
        onClick={open}
        onMouseDown={keepFocus}
        type="button"
      >
        <Icon name="columns" />
        {label}
      </button>
      {compared !== null && (
        <SettingsCompareDialog
          error={error}
          offer={compared.offer}
          onAdopt={adopt}
          onClose={() => setCompared(null)}
          words={compared.words}
        />
      )}
    </span>
  );
}
