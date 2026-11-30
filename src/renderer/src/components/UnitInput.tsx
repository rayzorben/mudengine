/**
 * A bare number input with its unit drawn inside it at the right edge, for a
 * row of a list whose column heading names it once (the alert rows' Quiet, the
 * vital colours' From). A field with its own label is `NumberField`'s `unit`;
 * this is the same unit word, from the same table, without the label.
 */
import { UNIT_WORD, type FieldUnit } from '../lib/fieldUnits';

export interface UnitInputProps {
  /** What the row's control is, for a reader who cannot see the heading. */
  ariaLabel: string;
  name: string;
  unit: FieldUnit;
  value: number | string;
  onChange(typed: string): void;
}

export default function UnitInput({
  ariaLabel,
  name,
  unit,
  value,
  onChange
}: UnitInputProps): React.JSX.Element {
  const word = UNIT_WORD[unit]();
  return (
    <span
      className="unit-input"
      // The padding the unit needs, in characters of its own word.
      style={{ '--unit-chars': word.length } as React.CSSProperties}
    >
      <input
        aria-label={`${ariaLabel} (${word})`}
        className="number"
        inputMode="numeric"
        name={name}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      />
      <span aria-hidden="true" className="field-unit">
        {word}
      </span>
    </span>
  );
}
