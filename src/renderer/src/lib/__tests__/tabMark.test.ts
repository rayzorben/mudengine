import { describe, expect, it } from 'vitest';

import { t } from '../i18n';
import { sideMarks, type TabMark } from '../tabMark';
import { EMPTY_UNSEEN } from '../unseen';
import { IDLE_CONNECTION, type ConnectionPhase } from '@shared/types';
import { IDLE_WALK } from '@shared/walk';

/* A row down a side says the connection beside whatever else is said (2026-12-27). */
const words = (
  mark: TabMark | null,
  phase: ConnectionPhase,
  walk = IDLE_WALK,
  unseen = EMPTY_UNSEEN
): string[] =>
  sideMarks(mark, { state: { ...IDLE_CONNECTION, phase }, walk, unseen }).map((each) => each.label);

const alerted = { ...EMPTY_UNSEEN, critical: 2, warning: 1 };
const alerts = t('tabs.tab.alertPlural', { count: 2 });
const held: TabMark = { level: 'info', label: 'held', kind: 'offline' };
const offline = t('tabs.tab.markOffline');
const connecting = t('tabs.tab.activityConnecting');

describe('sideMarks', () => {
  it('says a dial under way beside an alert, and in place of a lap held for the connection', () => {
    expect(words(null, 'connecting')).toEqual([connecting]);
    expect(words(null, 'connecting', IDLE_WALK, alerted)).toEqual([connecting, alerts]);
    expect(words(held, 'connecting')).toEqual([connecting]);
  });

  it('says offline once, for a character never connected too', () => {
    expect(words(null, 'idle')).toEqual([offline]);
    expect(words(null, 'closed', IDLE_WALK, alerted)).toEqual([offline, alerts]);
    expect(words(held, 'closed')).toEqual([offline]);
    expect(words({ level: 'warn', label: offline, kind: 'connection' }, 'closed')).toEqual([
      offline
    ]);
  });

  it('says what a character is doing beside its alerts (Ray, 2026-12-27)', () => {
    const fighting: TabMark = { level: 'info', label: 'fighting', kind: 'fighting' };
    expect(words(fighting, 'connected', IDLE_WALK, alerted)).toEqual(['fighting', alerts]);
    expect(words(fighting, 'connected', IDLE_WALK, { ...EMPTY_UNSEEN, warning: 1 })).toEqual([
      'fighting',
      t('tabs.tab.alertSingular')
    ]);
  });

  it('leaves a connected character its own mark, a walk with its steps', () => {
    expect(words(null, 'connected')).toEqual([]);
    expect(words(held, 'connected')).toEqual(['held']);
    const walk = { ...IDLE_WALK, status: 'walking' as const, done: 1, total: 7 };
    expect(words({ level: 'info', label: 'walking', kind: 'walking' }, 'connected', walk)).toEqual([
      t('tabs.tab.activityWalking', { done: 1, total: 7 })
    ]);
    // A fight on the way keeps its own word.
    expect(
      words({ level: 'info', label: 'fighting', kind: 'fighting' }, 'connected', walk)
    ).toEqual(['fighting']);
  });
});
