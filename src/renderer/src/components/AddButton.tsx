import Icon from './Icon';

import { keepFocus } from '../lib/focus';

/**
 * The button under a list that adds a row to it, drawn the same under every
 * list: a plus, then "Add a …" in sentence case, as wide as its words and at
 * the start of its line (`.add-step`).
 */
export default function AddButton({
  label,
  onClick,
  keepsFocus = false
}: {
  label: string;
  onClick(event: React.MouseEvent<HTMLButtonElement>): void;
  /** Leave the caret where it is, for a button that opens a picker beside it. */
  keepsFocus?: boolean;
}): React.JSX.Element {
  return (
    <button
      className="quiet add-step"
      onClick={onClick}
      onMouseDown={keepsFocus ? keepFocus : undefined}
      type="button"
    >
      <Icon name="plus" />
      <span>{label}</span>
    </button>
  );
}
