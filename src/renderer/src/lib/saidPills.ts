/**
 * The messages one console's window keeps as pills after they were said once:
 * every notice that main does not already show while it is true
 * (`MessagePills`). Each stays for a time counted only while the console is on
 * screen, so one said behind another tab is still there when its tab is
 * opened. A newer message on the same subject takes an older one's place; one
 * that says something failed or stopped is up long enough to read first. See
 * `mudengine-ui` › *Every message the client says is a pill*.
 */
import { byUrgency, type Pill } from '@shared/pills';
import { SaidLately } from '@shared/saidLately';
import type { ShortCopy } from '@shared/shortCopy';
import { pillTuning, tuning } from './tuning';

/** A pill as it is drawn, whoever keeps it. */
export interface DrawnPill extends Pick<Pill, 'look' | 'text' | 'full' | 'opens' | 'until'> {
  /** New for each message said, so a pill already opened is known. */
  key: string;
}

/** No pill up. */
export const NO_DRAWN: readonly DrawnPill[] = [];

/** Main's pills and the window's in one list, most urgent first and the window's newest before main's. */
export function drawnPills(kept: readonly Pill[], said: readonly DrawnPill[]): DrawnPill[] {
  const mains = kept.map((pill) => ({ ...pill, key: `main-${pill.id}` }));
  return [...said, ...mains].sort(byUrgency);
}

/** How long a message takes to read, so how long it is open at first. */
export const readMs = (full: string): number =>
  Math.max(tuning().pillOpenMs, full.length * tuning().pillReadMsPerChar);

interface Said {
  readonly pill: DrawnPill;
  /** What counts as the same message said again: see `shapeOf`. */
  readonly shape: string;
  /** The part of the client it is about (`session.walk.portalAsk`: `walk`), or null where no copy says. */
  readonly about: string | null;
  readonly at: number;
  /** How long it has been on screen. */
  seenMs: number;
}

/** Whether it says something failed or stopped, and is kept for a player who comes back to the desk. */
const urgent = ({ look }: Pick<Pill, 'look'>): boolean => look === 'trouble' || look === 'hold';

const keepMs = ({ pill }: Said): number =>
  urgent(pill) ? tuning().pillTroubleKeepMs : tuning().pillKeepMs;

/** A note said again with other names is the same note; a failure with another reason is news. */
const shapeOf = (full: string, short: ShortCopy): string =>
  short.key === null || urgent(short) ? full : short.key;

/**
 * Whether `newer` takes the place of `older`. What was said in one breath
 * stands together, and a failure stays until it has been up long enough to read.
 */
function replaces(newer: Said, older: Said): boolean {
  if (older.pill.full === newer.pill.full) return true;
  if (newer.at - older.at < tuning().pillBreathMs) return false;
  if (urgent(older.pill) && older.seenMs < readMs(older.pill.full)) return false;
  return older.about !== null && older.about === newer.about;
}

export class SaidPills {
  private said: Said[] = [];
  private readonly lately = new SaidLately(() => pillTuning().repeatMs);
  /** Since when the console is on screen, or null while it is not. */
  private since: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastId = 0;

  constructor(
    private readonly changed: (pills: readonly DrawnPill[]) => void,
    private readonly shortOf: (message: string) => ShortCopy,
    private readonly now: () => number = () => Date.now()
  ) {}

  say(full: string): void {
    this.charge();
    const at = this.now();
    const short = this.shortOf(full);
    const { look, text } = short;
    const about = short.key?.split('.')[1] ?? null;
    const shape = shapeOf(full, short);
    // One never on screen has not been read, nor have the same words still open: it opens again.
    const unread = this.said.some(
      (each) =>
        each.shape === shape &&
        (each.seenMs === 0 || (each.pill.full === full && each.seenMs < readMs(full)))
    );
    const opens = !this.lately.again(shape, at) || unread;
    this.lastId += 1;
    const pill = { key: `said-${this.lastId}`, look, text, full, opens, until: null };
    const newer: Said = { pill, shape, about, at, seenMs: 0 };
    const kept = this.said.filter((older) => !replaces(newer, older));
    this.said = [newer, ...kept].slice(0, tuning().pillsKept);
    this.publish();
  }

  /** Whether the console is on screen: nothing ages while it is not. */
  onScreen(yes: boolean): void {
    this.charge();
    this.since = yes ? this.now() : null;
    this.arm();
  }

  /** The player has read them and put them away. */
  putAway(): void {
    if (this.said.length === 0) return;
    this.said = [];
    this.publish();
  }

  /** Stops the clock; `onScreen` starts it again. */
  dispose(): void {
    this.onScreen(false);
  }

  /** Adds the time on screen since the last look to every message. */
  private charge(): void {
    if (this.since === null) return;
    const at = this.now();
    for (const each of this.said) each.seenMs += at - this.since;
    this.since = at;
  }

  private publish(): void {
    this.changed(this.said.map((each) => each.pill));
    this.arm();
  }

  private arm(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.since === null || this.said.length === 0) return;
    const left = Math.min(...this.said.map((each) => keepMs(each) - each.seenMs));
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.charge();
        this.said = this.said.filter((each) => each.seenMs < keepMs(each));
        this.publish();
      },
      Math.max(0, left)
    );
  }
}
