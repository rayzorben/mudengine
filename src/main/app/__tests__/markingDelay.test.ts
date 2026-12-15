import { describe, expect, it } from 'vitest';

import { markingDelayFlag, markingDelaySaid } from '../markingDelay';

describe('putting main’s marking off so V8’s helper threads mark first', () => {
  it('is the flag on the V8 it was measured on', () => {
    expect(markingDelayFlag('12.4.254.21-node.57', 5)).toBe(
      '--incremental-marking-task-delay-ms=5'
    );
    expect(markingDelayFlag('12.4.254.21-node.57', 4.6)).toBe(
      '--incremental-marking-task-delay-ms=5'
    );
  });

  /* V8 13 has no such flag, and prints an error for one it does not know. */
  it('leaves another V8 as it is', () => {
    expect(markingDelayFlag('13.6.233.17-node.48', 5)).toBeNull();
    expect(markingDelayFlag('13.0.245.25-electron.0', 5)).toBeNull();
    expect(markingDelayFlag('', 5)).toBeNull();
  });

  it('leaves V8 as it is at 0, and at what is no number of milliseconds', () => {
    expect(markingDelayFlag('12.4.254.21-node.57', 0)).toBeNull();
    expect(markingDelayFlag('12.4.254.21-node.57', -5)).toBeNull();
    expect(markingDelayFlag('12.4.254.21-node.57', Number.NaN)).toBeNull();
  });

  /* A stall read later has to be read knowing whether the delay was in force. */
  it('says which of the three it did', () => {
    const set = markingDelaySaid('--incremental-marking-task-delay-ms=5', '12.4.254.21-node.57', 5);
    const off = markingDelaySaid(null, '12.4.254.21-node.57', 0);
    const other = markingDelaySaid(null, '13.6.233.17-node.48', 5);
    expect(set).toContain('--incremental-marking-task-delay-ms=5');
    expect(off).toContain('web.markingDelayMs is 0');
    expect(other).toContain('13.6.233.17-node.48');
    expect(new Set([set, off, other]).size).toBe(3);
  });
});
