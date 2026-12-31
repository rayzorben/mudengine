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

/** `Dec 23`: the day something happened, where the full date is the hover's. */
const SHORT_DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

export function shortDay(at: number): string {
  return SHORT_DAY.format(at);
}

/** `9:49 AM` today, `Dec 23, 9:49 AM` on any other day. */
export function dayAndTime(at: number, now: number): string {
  const time = timeOfDay(at);
  return shortDay(at) === shortDay(now) ? time : `${shortDay(at)}, ${time}`;
}

/** A short wait counting up, `0:48` and `12:05`: the Party card's, where there is no room for `span`. */
export function counted(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** A span of time, `1h 02m` past an hour, `5m 12s` under it: the route card's clocks. Digits, so it stays in code. */
export function span(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}
