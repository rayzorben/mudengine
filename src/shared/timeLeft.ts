/**
 * The time left the server prints, rounded down, in one of four forms: `126s`
 * under 5 minutes, `42m` under an hour, `5h` under a day, `6d 23h 14m` past
 * that (the realm's handoff to client developers, 2026-12-06, section 2; no
 * capture until the test realm opens, 2026-12-20). The `stat` sheet's active
 * spells, a boss flag and a lootbox's lifetime all print it.
 *
 * Rounded down, so a reading is a range: `6m` is 360 to 419 seconds.
 */

/** The four forms, for a rule's pattern. */
export const TIME_LEFT = String.raw`\d+s|\d+m|\d+h|\d+d \d+h \d+m`;

export interface TimeLeft {
  /** The least it can be, in seconds. */
  atLeast: number;
  /** What it is under, in seconds: `atLeast` plus the form's unit. */
  under: number;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const FORMS: readonly { pattern: RegExp; unit: number; seconds: (n: number[]) => number }[] = [
  { pattern: /^(\d+)s$/, unit: 1, seconds: ([s = 0]) => s },
  { pattern: /^(\d+)m$/, unit: MINUTE, seconds: ([m = 0]) => m * MINUTE },
  { pattern: /^(\d+)h$/, unit: HOUR, seconds: ([h = 0]) => h * HOUR },
  {
    pattern: /^(\d+)d (\d+)h (\d+)m$/,
    unit: MINUTE,
    seconds: ([d = 0, h = 0, m = 0]) => d * DAY + h * HOUR + m * MINUTE
  }
];

/** The range a printed time left states, or null for text in none of the forms. */
export function readTimeLeft(text: string): TimeLeft | null {
  const trimmed = text.trim();
  for (const form of FORMS) {
    const match = form.pattern.exec(trimmed);
    if (match === null) continue;
    const atLeast = form.seconds(match.slice(1).map(Number));
    return { atLeast, under: atLeast + form.unit };
  }
  return null;
}

/** Seconds as the server prints a time left, rounded down to the form's unit: `readTimeLeft` reads it back. */
export function writeTimeLeft(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 5 * MINUTE) return `${s}s`;
  if (s < HOUR) return `${Math.floor(s / MINUTE)}m`;
  if (s < DAY) return `${Math.floor(s / HOUR)}h`;
  const d = Math.floor(s / DAY);
  const h = Math.floor((s % DAY) / HOUR);
  return `${d}d ${h}h ${Math.floor((s % HOUR) / MINUTE)}m`;
}
