import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG } from '../config';
import {
  DECISION_KINDS,
  DECISION_SETTINGS,
  isPrinted,
  settingsOf,
  type DecisionSettings
} from '../decisionSettings';

/** The value at a dotted path in the shipped options, or undefined. */
function at(path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        node !== null && typeof node === 'object'
          ? (node as Record<string, unknown>)[key]
          : undefined,
      DEFAULT_CONFIG
    );
}

const rows: ReadonlyArray<[string, DecisionSettings]> = Object.entries(DECISION_SETTINGS);

describe('every automated decision has a setting (todo 118)', () => {
  it('names at least one setting for each decision, or why it has none', () => {
    const bare = rows
      .filter(([, row]) => Array.isArray(row) && row.length === 0)
      .map(([kind]) => kind);
    expect(bare).toEqual([]);
  });

  it('says why, and since when, a decision has no setting of its own', () => {
    const bare = rows
      .filter(([, row]) => 'exempt' in row)
      .filter(([, row]) => {
        const { exempt, since } = row as { exempt: string; since: string };
        return exempt.trim().length === 0 || !/^\d{4}-\d{2}-\d{2}$/.test(since);
      })
      .map(([kind]) => kind);
    expect(bare).toEqual([]);
  });

  it('leaves no decision awaiting a setting', () => {
    const awaiting = rows.filter(([, row]) => 'awaiting' in row).map(([kind]) => kind);
    expect(awaiting).toEqual([]);
  });

  it('names options paths the shipped options hold', () => {
    const missing = DECISION_KINDS.flatMap((kind) => settingsOf(kind))
      .filter(
        (path) =>
          path.startsWith('automation.') || path.startsWith('connection.') || path === 'extensions'
      )
      .filter((path) => at(path) === undefined);
    expect(missing).toEqual([]);
  });

  it('never names the master switch, which stands behind every decision', () => {
    const named = DECISION_KINDS.filter((kind) => settingsOf(kind).includes('automation.enabled'));
    expect(named).toEqual([]);
  });
});

describe('a decision recorded and not printed (the user, 2026-12-08)', () => {
  it("keeps the leader's wait for a sneaking member out of the console", () => {
    expect(isPrinted('walk-sneak-after-fight')).toBe(false);
  });

  it("keeps a room passed over for the art server's limit out of the console", () => {
    expect(isPrinted('room-art-held')).toBe(false);
  });

  it('keeps a line a filter left out, one a minute on a board with WorldLink, out of the console', () => {
    expect(isPrinted('line-filtered')).toBe(false);
  });

  it('keeps the Enter not sent for an arrival during a step, most steps into a lair, out of the console', () => {
    expect(isPrinted('arrival-reread-held')).toBe(false);
  });

  it('keeps an Enter answered by the one already sent, one a kill on MajorMUD, out of the console', () => {
    expect(isPrinted('reread-shared')).toBe(false);
    expect(isPrinted('unread-lapsed')).toBe(false);
  });

  it("keeps a refusal heard while the walk's own step waits, and a rest step back not taken, out of the console", () => {
    expect(isPrinted('walk-refusal-unsent')).toBe(false);
    expect(isPrinted('rest-away-back-dropped')).toBe(false);
  });

  it('keeps a lever fetched before its way on a loop’s leg, once a lap, out of the console', () => {
    expect(isPrinted('lever-ahead')).toBe(false);
    expect(isPrinted('lever-pull')).toBe(true);
  });

  it('keeps an sn not sent while monsters follow, one a room in a chase, out of the console', () => {
    expect(isPrinted('sneak-followed')).toBe(false);
  });

  it('keeps the record of each bless spell that waits out a rest out of the console', () => {
    expect(isPrinted('bless-waits-rest')).toBe(false);
    expect(isPrinted('bless')).toBe(true);
  });

  it('prints every other notice, with a decision or without', () => {
    expect(isPrinted(undefined)).toBe(true);
    const unprinted = DECISION_KINDS.filter((kind) => !isPrinted(kind));
    expect(unprinted).toEqual([
      'combat-off-read',
      'search-unseen',
      'rest-away-back-dropped',
      'heal-over-time',
      'bless-armour',
      'bless-waits-rest',
      'bless-waits-health',
      'gear-swap-dropped',
      'sneak-followed',
      'walk-sneak-after-fight',
      'walk-teleport-hold',
      'walk-step-overtaken',
      'walk-refusal-unsent',
      'lever-ahead',
      'loop-refill-leg',
      'loop-vitals-back',
      'look-ahead-unseen',
      'party-removal-refused',
      'left-behind',
      'held-loot',
      'room-art-held',
      'line-filtered',
      'gear-swap-row',
      'gear-habit',
      'arrival-reread-held',
      'reread-shared',
      'unread-lapsed'
    ]);
  });
});
