import Icon from './Icon';

import { keepFocus } from '../lib/focus';

export interface CompareFaceProps {
  /** Which button this is, as the page and its checks address it. */
  name: 'recommended' | 'megamud';
  label: string;
  onClick(): void;
  disabled?: boolean;
  title?: string;
}

/**
 * The outlined button with the columns icon: Compare Recommended Settings and
 * Import From MegaMUD in the settings heading, and Import From MegaMUD in the
 * footer for a new character. One drawing, so the two places stay alike.
 */
export default function CompareFace({
  name,
  label,
  onClick,
  disabled,
  title
}: CompareFaceProps): React.JSX.Element {
  return (
    <button
      className="settings-compare"
      data-compare={name}
      disabled={disabled}
      onClick={onClick}
      onMouseDown={keepFocus}
      title={title}
      type="button"
    >
      <Icon name="columns" />
      {label}
    </button>
  );
}
