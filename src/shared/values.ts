/**
 * Reading a value out of something that came off disk or off the wire.
 *
 * Every boundary in this client parses rather than validates — an options file,
 * a profile, a draft posted from the renderer — and every one of them needs the
 * same few primitives to do it. They were written out **four times**
 * (`config.ts`, `profiles.ts`, `drafts.ts`, `SettingsEditor.ts`), which is not
 * a hypothetical cost: the fifth helper of the same family, `text`, exists in
 * two copies that **disagree** about whether to trim, and nothing says which
 * caller wanted which.
 *
 * Kept apart from `config.ts` on purpose. `drafts.ts` needs a type guard, not
 * the options schema, and importing eighteen hundred lines of realm settings to
 * get one is the coupling this file removes.
 *
 * Dependency-free, like everything in `shared/`.
 */

/**
 * A plain object, which is what every one of these files means by "a record".
 *
 * Arrays are excluded deliberately: YAML and JSON both produce them for a key
 * whose value is a list, and `typeof [] === 'object'` would let one through
 * into code that then reads named fields off it and finds nothing.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `text` with its first letter a capital: a name kept in lower case, at the head of a line. */
export function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A whole count that may still be zero: nothing sent, nothing taken. */
export function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** The value at a path in a plain object, or undefined. */
export function valueAt(root: unknown, at: readonly string[]): unknown {
  return at.reduce<unknown>((node, key) => (isRecord(node) ? node[key] : undefined), root);
}

/**
 * A value as one string for a key: a `Set` or `Map` as its entries, a
 * function left out. What decides a way (`Errands.reachKey`), what a survey
 * reads (`Errands.surveyKey`).
 */
export function keyJson(value: unknown): string {
  return JSON.stringify(value, (_key, part: unknown) =>
    typeof part === 'function'
      ? undefined
      : part instanceof Set || part instanceof Map
        ? [...part]
        : part
  );
}

/** Whether two plain values say the same thing, key order included: drafts, marks, quest ways. */
export function sameJson<T>(a: T, b: T): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * A non-empty string, trimmed, or the fallback.
 *
 * **Empty is the fallback, not the empty string.** A key somebody left blank in
 * an options file is a key they have not answered, and a blank host or a blank
 * username fails at the socket or at the login prompt rather than at load.
 */
export function str(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

/** A boolean, or the fallback. A string `'true'` is *not* one. */
export function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * A whole number inside a range, or the fallback.
 *
 * Clamped rather than refused: a number outside the range is somebody asking
 * for more than the client can give, and the nearest thing it can give is a
 * better answer than the default they did not ask for. Not finite at all is a
 * different matter and takes the fallback.
 */
export function int(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** One of a closed set, or the default. A guess is never passed through. */
export function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/** One of a closed set, or null where it is none of them: a frame off the wire. */
export function memberOf<T>(value: unknown, allowed: readonly T[]): T | null {
  return allowed.find((each) => each === value) ?? null;
}

/**
 * A list off the wire with every item read, or null where it is no list,
 * holds more than `most`, or has one item that does not read.
 */
export function everyOf<T>(
  value: unknown,
  item: (each: unknown) => T | null,
  most: number
): T[] | null {
  if (!Array.isArray(value) || value.length > most) return null;
  const read = value.map(item);
  return read.every((each): each is T => each !== null) ? read : null;
}

/**
 * A 0–1 fraction, read forgivingly.
 *
 * The rule engine's `hp.percent` guard is a fraction, so the options file uses
 * fractions too rather than holding two representations of the same idea — the
 * mistake that let exit-signature room resolution silently never match.
 *
 * But "percent" invites `50`, and clamping that to `1` would paint the bar red
 * permanently: a plausible misreading must not be the most dangerous one. So a
 * value above 1 is taken as a percentage. There is no ambiguity to resolve —
 * a threshold above 100% of maximum is not a thing anyone means.
 */
export function fraction(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(n) || n < 0) return fallback;
  const asFraction = n > 1 ? n / 100 : n;
  return Math.min(1, Math.max(0, asFraction));
}

/**
 * `giant rat, kobold thief` <-> the list the config keeps: one text field for
 * a list of names, a font stack among them. Blank names are dropped.
 */
export function joinNames(names: readonly string[]): string {
  return names.join(', ');
}

export function splitNames(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** A clock or calendar figure in two digits: `7` as `07`. */
export function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * A figure the wire printed, read as the integer it is: a rule's group, a
 * listing's cell, a prompt's field. Null where it is absent or holds no digits,
 * never zero (`CLAUDE.md` › *Null is not zero*). Unlike `int` above there is no
 * fallback and no range: what the server said is the answer.
 */
export function figure(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

/**
 * The human sentence inside a caught `unknown`.
 *
 * `catch` hands over `unknown`, and the expression to get a message out of it
 * had been reimplemented inline at more than ten call sites — including one
 * variant that forgot `String()` and would happily interpolate `[object
 * Object]`. One spelling, here, so every error a notice carries reads the
 * same way.
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One day in milliseconds: what a setting counted in days is compared in. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** One hour in milliseconds, for a setting counted in hours. */
export const HOUR_MS = DAY_MS / 24;

/** A setting counted in minutes, as a clock compares it. */
export function minutesMs(minutes: number): number {
  return minutes * 60_000;
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** `HH:MM:SS` in local time, or with another separator: the session log and the console's times. */
export function clockOf(at: number, separator = ':'): string {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => pad(n)).join(separator);
}

/** `YYYY-MM-DD` in local time. */
export function dayOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** `HH:MM:SS.mmm` in local time: a line of a log read against the moment it happened. */
export function timeOfDay(at: number): string {
  return `${clockOf(at)}.${pad(new Date(at).getMilliseconds(), 3)}`;
}

/**
 * A fault found inside a field, named from the field: `''` (the value itself)
 * becomes the field, anything else is joined under it, null stays null.
 */
export function faultWithin(field: string, fault: string | null): string | null {
  if (fault === null) return null;
  return fault === '' ? field : `${field}.${fault}`;
}
