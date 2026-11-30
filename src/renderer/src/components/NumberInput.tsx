/**
 * The one number input on the settings screen: `NumberField` wraps it in its
 * label, and a list row whose column heading names it once (the alert rows'
 * Quiet, the vital colours' From) draws it bare with an `ariaLabel`. It holds
 * what is typed while it has focus (todo 118) and draws the unit at its right
 * edge from `UNIT_WORD`.
 */
import { useState } from 'react';

import { UNIT_WORD, type FieldUnit } from '../lib/fieldUnits';

export interface NumberInputProps {
  /** See `NumberFieldProps.value`. */
  value: number | string;
  onChange(typed: string): void;
  placeholder?: string;
  /** See `NumberFieldProps.figure`; drawn in a labelled field only. */
  figure?: string | null;
  /** See `NumberFieldProps.bar`. */
  bar?: { fill: number; level: string } | null;
  /** See `NumberFieldProps.unit`. */
  unit?: FieldUnit;
  /** The hint's id, from the label around it. */
  describedBy?: string;
  name?: string;
  /**
   * What the control is, for a bare input in a list row whose heading a reader
   * cannot see. Set, the input and its unit are drawn in their own
   * `.unit-input` box, since there is no label cell for the unit to sit in.
   */
  ariaLabel?: string;
}

/**
 * `inputMode="numeric"` on a text field rather than `type="number"`, which is
 * settled by what the alternative brings: spinners nobody uses, a locale's
 * decimal separator in a field that holds whole percentages, and a value that
 * reads back as the empty string the moment it is invalid, which loses the
 * number somebody was halfway through typing.
 */
export default function NumberInput({
  value,
  onChange,
  placeholder,
  figure,
  bar,
  unit,
  describedBy,
  name,
  ariaLabel
}: NumberInputProps): React.JSX.Element {
  /*
   * What is typed, while the field has focus. A caller that reads the figure
   * back through its block's reader turns a cleared field into the shipped
   * figure at once, which made a field impossible to clear and retype (todo
   * 118); the figure the caller holds shows again when the field is left.
   */
  const [typing, setTyping] = useState<string | null>(null);
  const word = unit === undefined ? undefined : UNIT_WORD[unit]();
  const input = (
    <input
      aria-describedby={describedBy}
      aria-label={ariaLabel === undefined ? undefined : unitSuffixed(ariaLabel, word)}
      className={inputClass(ariaLabel !== undefined, bar)}
      {...(bar ? { 'data-level': bar.level } : {})}
      inputMode="numeric"
      name={name}
      onBlur={() => setTyping(null)}
      onChange={(event) => {
        setTyping(event.target.value);
        onChange(event.target.value);
      }}
      placeholder={placeholder}
      // The fill as a custom property rather than a class per five
      // percent: it is a continuous value, and the stylesheet reads it
      // straight into the gradient stop.
      style={bar ? ({ '--bar-fill': `${bar.fill}%` } as React.CSSProperties) : undefined}
      value={typing ?? value}
    />
  );
  if (ariaLabel !== undefined) {
    return (
      <span
        className="unit-input"
        // The padding the unit needs, in characters of its own word.
        style={{ '--unit-chars': word?.length ?? 0 } as React.CSSProperties}
      >
        {input}
        {word !== undefined && (
          <span aria-hidden="true" className="field-unit">
            {word}
          </span>
        )}
      </span>
    );
  }
  const hasFigure = figure !== null && figure !== undefined;
  return (
    <>
      {input}
      {/*
        After the input, and drawn at its right-hand end -- see
        `.field-trail`, which has the reason: a settings field is a
        two-row subgrid, so this third child lands in the input's own cell
        whatever it is told, and the only question is whether it sits there
        legibly. Not appended to the label instead: the label is one line
        of small caps with a shared height, and a figure or a unit inside it
        would set one field's label taller than its neighbours'.
        The figure is `aria-hidden`, since it restates the value; the unit
        is read, inside the label, as part of the field's name.
      */}
      {(hasFigure || word !== undefined) && (
        <span className="field-trail">
          {hasFigure && (
            <span aria-hidden="true" className="field-figure">
              {figure}
            </span>
          )}
          {word !== undefined && <span className="field-unit">{word}</span>}
        </span>
      )}
    </>
  );
}

/** A bare row's name with its unit, since no label reads the unit out. */
function unitSuffixed(label: string, word: string | undefined): string {
  return word === undefined ? label : `${label} (${word})`;
}

/** `number` marks a bare row's input, as the list rows' own inputs are; `has-bar` draws the strip. */
function inputClass(bare: boolean, bar: NumberInputProps['bar']): string | undefined {
  const classes = [bare && 'number', bar && 'has-bar'].filter(Boolean);
  return classes.length > 0 ? classes.join(' ') : undefined;
}
