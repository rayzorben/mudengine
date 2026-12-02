/**
 * `hh:mm:ss`, for a record read against when something happened: the Alerts
 * card's rows and the Automation card's traces.
 *
 * One formatter for the window: `toLocaleTimeString` builds a new one per
 * call, and a table calls this per row for every sort and find (todo 744:
 * 975ms of a fight's main thread). The same fields `toLocaleTimeString` fills
 * in, so the text is unchanged.
 */
const CLOCK = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
  hour12: false
});

export function clock(at: number): string {
  return CLOCK.format(at);
}

/** `hh:mm`, for a span of minutes: the Combat Stats graph's bins. */
const MINUTES = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: 'numeric',
  hour12: false
});

export function clockMinutes(at: number): string {
  return MINUTES.format(at);
}

/** The time of day as the reader's own clock writes it, with no seconds: a sentence's "at 9:49 AM". */
const TIME_OF_DAY = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

export function timeOfDay(at: number): string {
  return TIME_OF_DAY.format(at);
}
