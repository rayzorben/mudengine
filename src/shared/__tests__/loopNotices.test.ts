import { describe, expect, it } from 'vitest';

import { loopNotices } from '../loopNotices';
import { NO_LOOP, type LoopProgress } from '../loops';
import { STARTER_ALERTS, wanted, type AlertRule } from '../notifications';

const t = (key: string, params?: Record<string, unknown>): string =>
  `${key}${params === undefined ? '' : JSON.stringify(params)}`;

const stopped: LoopProgress = {
  ...NO_LOOP,
  status: 'stopped',
  name: 'Ocean: Coral Lobsters',
  reason: 'could not reach Lagoon, Reef'
};
const gaveUp: LoopProgress = { ...stopped, gaveUp: true };

/* Todo 20261105-1440-02: a loop that will not be tried again says so as an alert. */
describe('a loop that gave up', () => {
  it('is raised once, on the crossing, naming the loop and the reason', () => {
    // Positive control: a stop that is still tried again raises nothing.
    expect(loopNotices(NO_LOOP, stopped, 4, t)).toEqual([]);
    const raised = loopNotices(stopped, gaveUp, 5, t);
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({
      severity: 'warning',
      channel: 'movement',
      event: 'loop-gave-up',
      text: t('cards.alerts.loop.gaveUp', { loopName: stopped.name, reason: stopped.reason })
    });
    expect(loopNotices(gaveUp, gaveUp, 6, t)).toEqual([]);
  });

  it('shows with no row for it, and takes a row’s level where there is one', () => {
    const raised = loopNotices(stopped, gaveUp, 5, t);
    expect(wanted({ rules: STARTER_ALERTS }, raised)).toEqual(raised);
    const row: AlertRule = { ...STARTER_ALERTS[0]!, on: 'loop-gave-up', level: 'critical' };
    expect(wanted({ rules: [row] }, raised)[0]?.severity).toBe('critical');
  });
});
