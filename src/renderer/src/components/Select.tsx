/**
 * The client's dropdown: a control that shows the chosen option and opens a
 * list of them, drawn in the client's own face (user, 2026-12-02). A native
 * `<select>` paints its list in the browser's chrome, light rows in a dark
 * client, and cannot draw a mark, a description or a heading over a group.
 * The list is a `Popup`, so placement, dismissal and Escape are the ones every
 * menu has. See `mudengine-ui` › `parts/input.md` › *One dropdown*.
 */
import { Fragment, useCallback, useRef, useState, type KeyboardEvent, type RefObject } from 'react';

import Icon from './Icon';
import Popup from './Popup';
import { SELECT_LISTED, type SelectOption } from '../lib/select';

export type { SelectOption };

export interface SelectProps<V extends string = string> {
  value: V;
  options: ReadonlyArray<SelectOption<V>>;
  onChange(value: V): void;
  ariaLabel?: string;
  describedBy?: string;
  /** The field's name, as a form field carries one. */
  name?: string;
  disabled?: boolean;
  className?: string;
  /**
   * Called once the list has gone, chosen from or not, in place of handing
   * the caret back to the control: a card in the rail hands it to the game.
   */
  onClosed?(): void;
  /** The control itself, for an owner that focuses it or hangs a panel off it. */
  controlRef?: RefObject<HTMLButtonElement>;
  /**
   * States its choices on the control while the list is shut (`SELECT_LISTED`),
   * for a reader of the page as drawn: Compare Recommended Settings words a
   * choice from the form's own field (`lib/sanePlaces.ts`).
   */
  listed?: boolean;
}

function Mark({ option }: { option: Pick<SelectOption, 'mark' | 'tone'> }) {
  if (option.mark === undefined) return null;
  return (
    <span aria-hidden="true" className="select-mark" data-tone={option.tone ?? 'quiet'}>
      {option.mark}
    </span>
  );
}

export default function Select<V extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  describedBy,
  name,
  disabled = false,
  className,
  onClosed,
  controlRef,
  listed = false
}: SelectProps<V>): React.JSX.Element {
  const own = useRef<HTMLButtonElement>(null);
  const control = controlRef ?? own;
  // The control's width as it opened, which the list is at least; null while shut.
  const [width, setWidth] = useState<number | null>(null);
  const open = width !== null;
  const chosen = options.find((option) => option.value === value);
  const show = (): void => setWidth(control.current?.getBoundingClientRect().width ?? 0);

  const close = useCallback(() => {
    setWidth(null);
    if (onClosed !== undefined) onClosed();
    else control.current?.focus({ preventScroll: true });
  }, [onClosed]);

  /*
   * Home, End and a typed letter, as a native list answers them; the arrows,
   * Escape and Tab are the popup's. A letter goes to the next option that
   * starts with it, after the one the caret is on, and wraps.
   */
  const onListKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const rows = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])')
    ];
    if (rows.length === 0) return;
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      rows[event.key === 'Home' ? 0 : rows.length - 1]?.focus();
      return;
    }
    if (event.key.length !== 1 || event.key === ' ' || event.ctrlKey || event.metaKey) return;
    const letter = event.key.toLowerCase();
    // The list's own document: it is drawn in the window it was opened from.
    const from = rows.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement);
    const order = [...rows.slice(from + 1), ...rows.slice(0, from + 1)];
    order.find((row) => (row.dataset['label'] ?? '').startsWith(letter))?.focus();
  };

  return (
    <>
      <button
        aria-describedby={describedBy}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        className={className === undefined ? 'select' : `select ${className}`}
        data-open={open ? 'true' : undefined}
        data-value={value}
        disabled={disabled}
        name={name}
        {...(listed
          ? { [SELECT_LISTED]: JSON.stringify(options.map((each) => [each.value, each.label])) }
          : {})}
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => {
          if (open) return;
          // Shut, with somewhere to hand the caret: Escape hands it there, as it does from the list.
          if (event.key === 'Escape' && onClosed !== undefined) {
            event.preventDefault();
            onClosed();
            return;
          }
          // The arrows open it; a shut control does not step its value or take a typed letter.
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          show();
        }}
        ref={control}
        role="combobox"
        type="button"
      >
        {chosen !== undefined && <Mark option={chosen} />}
        <span className="select-label">{chosen?.label ?? value}</span>
        {chosen?.hint !== undefined && <span className="select-hint">{chosen.hint}</span>}
        <Icon name={open ? 'chevronUp' : 'chevronDown'} />
      </button>
      {width !== null && control.current !== null && (
        <Popup
          align="start"
          at={control.current}
          className="popup-menu select-menu"
          focusOn='[aria-selected="true"]'
          label={ariaLabel}
          minWidth={width}
          onDismiss={close}
          role="listbox"
        >
          <div className="select-options" onKeyDown={onListKey}>
            {options.map((option, index) => (
              // By position: the list is fixed while it is open, and two rows may share a value.
              <Fragment key={index}>
                {option.group !== undefined && option.group !== options[index - 1]?.group && (
                  <span className="select-group" role="presentation">
                    {option.group}
                  </span>
                )}
                <button
                  aria-selected={option.value === value}
                  className="entry"
                  data-label={option.label.toLowerCase()}
                  data-value={option.value}
                  disabled={option.disabled === true}
                  onClick={() => {
                    close();
                    if (option.value !== value) onChange(option.value);
                  }}
                  role="option"
                  type="button"
                >
                  <Mark option={option} />
                  <span className="select-label">{option.label}</span>
                  {option.hint !== undefined && <span className="select-hint">{option.hint}</span>}
                  <Icon name="check" />
                </button>
              </Fragment>
            ))}
          </div>
        </Popup>
      )}
    </>
  );
}
