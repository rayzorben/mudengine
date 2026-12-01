/**
 * A heading across both columns of a `.readout`, for a card whose rows fall
 * into groups: the rows stay one list, so the label column keeps one width.
 */
export default function ReadoutSection({ label, note }: { label: string; note?: string }) {
  return (
    <dt className="readout-section">
      {label}
      {note !== undefined && <span>{note}</span>}
    </dt>
  );
}
