import { describe, expect, it } from 'vitest';

import { bossNotices, type BossWarning } from '../bossDue';
import { wanted, STARTER_ALERTS } from '../notifications';
import { warnAt } from '../respawn';
import { HOUR_MS } from '../values';

const t = (key: string, params?: Record<string, unknown>): string =>
  `${key}${params === undefined ? '' : JSON.stringify(params)}`;

const queen = (killed: number, at: number): BossWarning => ({
  name: 'dark-elf queen',
  rooms: ['1/1'],
  killed,
  due: killed + 17 * HOUR_MS,
  at
});

describe('a boss coming back', () => {
  it('warns 1% of a 17-hour clock ahead, about ten minutes', () => {
    expect((17 * HOUR_MS - (warnAt(0, 17, 0.99) - 0)) / 60_000).toBeCloseTo(10.2, 1);
  });

  it('raises one warning notice about the boss, with the time left', () => {
    const at = warnAt(0, 17, 0.99);
    const [notice, ...rest] = bossNotices(null, queen(0, at), t);
    expect(rest).toEqual([]);
    expect(notice).toMatchObject({
      severity: 'warning',
      channel: 'realm',
      event: 'boss-due',
      about: 'dark-elf queen',
      text: 'cards.alerts.boss.due{"name":"dark-elf queen","clock":"10m 12s"}'
    });
  });

  it('raises nothing for the same kill pushed again, and again for the next kill', () => {
    const first = queen(0, 1);
    expect(bossNotices(first, { ...first, at: 2 }, t)).toEqual([]);
    expect(bossNotices(first, queen(HOUR_MS * 20, HOUR_MS * 36), t)).toHaveLength(1);
  });

  it('is claimed by the shipped row, which sounds and notifies in front too', () => {
    const [notice] = bossNotices(null, queen(0, 1), t);
    const row = STARTER_ALERTS.find((rule) => rule.on === 'boss-due');
    expect(row).toMatchObject({ alert: true, notify: true, whileFocused: true, sound: true });
    expect(wanted({ rules: STARTER_ALERTS }, [notice ?? null], new Map())).toHaveLength(1);
  });
});
