/**
 * Timing for `npm run bench`: a piece of work is run in rounds and reported
 * by its median, so one garbage collection does not decide the figure.
 */
const { median } = await import('../../../src/shared/median.ts');

/** The middle of the figures in milliseconds; 0 where nothing was timed. */
export function medianMs(times) {
  return median(times) ?? 0;
}

/**
 * Runs `work` `rounds` times after one unmeasured warm-up and answers the
 * median milliseconds of a round. `setup` runs before each round, unmeasured,
 * and its answer is handed to `work`: a cold measurement builds its subject
 * there. `warm: false` skips the warm-up, for work that is only slow once.
 */
export async function measure({ rounds = 7, warm = true, setup = () => undefined, work }) {
  if (warm) await work(await setup());
  const times = [];
  for (let round = 0; round < rounds; round += 1) {
    const subject = await setup();
    const began = performance.now();
    await work(subject);
    times.push(performance.now() - began);
  }
  return medianMs(times);
}

/** `--name value` from the command line, or the fallback. */
export function flag(args, name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : (args[index + 1] ?? fallback);
}

/** Rows as an aligned table: the name, the figure and its unit, then what it measured. */
export function table(rows) {
  const width = Math.max(...rows.map((row) => row.name.length));
  return rows
    .map(
      (row) =>
        `${row.name.padEnd(width)}  ${row.value.toFixed(row.value < 10 ? 3 : 1).padStart(10)} ${row.unit.padEnd(8)} ${row.note}`
    )
    .join('\n');
}
