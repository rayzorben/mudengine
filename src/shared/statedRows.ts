/**
 * A list the settings page edits as rows and the client loads through its own
 * parser (`rooms:`, `filters:`). A row with nothing typed in it is not
 * written, so a refusal's place among the written rows is not its place on
 * the page.
 */

/**
 * Why each row is not loaded, by its place among `rows`. `load` runs the
 * list's parser over the typed rows and reports each refusal by its place
 * among them.
 */
export function rowFaults<Row, Fault>(
  rows: readonly Row[],
  typed: (row: Row) => boolean,
  load: (typedRows: Row[], refused: (at: number, fault: Fault) => void) => void
): Map<number, Fault> {
  const kept = rows.flatMap((row, at) => (typed(row) ? [at] : []));
  const faults = new Map<number, Fault>();
  load(rows.filter(typed), (at, fault) => {
    const place = kept[at];
    if (place !== undefined) faults.set(place, fault);
  });
  return faults;
}
