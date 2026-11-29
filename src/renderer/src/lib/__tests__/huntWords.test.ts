import { describe, expect, it } from 'vitest';

import { character, data, KOBOLDS, paced } from './fixtures/hunt';
import { attackLine, backIn, every, fmt, pct, reasonText, refillLong, whoLine } from '../huntWords';
import { t } from '../i18n';
import { compact } from '../rates';

const D = data();

describe('how the hunting card says a figure', () => {
  it('writes exp in the form every card does, and what is not a figure as unknown', () => {
    expect(fmt(725_400)).toBe(compact(725_400));
    expect(fmt(-20_000)).toBe(compact(-20_000));
    // Never 0, and never a figure made of Infinity.
    expect(fmt(Number.NaN)).toBe('?');
    expect(fmt(Number.POSITIVE_INFINITY)).toBe('?');
  });

  it('writes a share as a whole percent', () => {
    expect(pct(0.204)).toBe('20%');
  });

  it('has a room back half a minute inside its delay', () => {
    expect(backIn(5)).toBe(t('cards.hunting.time.minutes', { count: '4.5' }));
    expect(backIn(2.5)).toBe(t('cards.hunting.time.minutes', { count: 2 }));
    expect(backIn(1)).toBe(t('cards.hunting.time.seconds', { count: 30 }));
    // A monster's own clock is whole hours: one, two, and three days.
    expect(backIn(60)).toBe(t('cards.hunting.time.hours', { count: 1 }));
    expect(backIn(30)).toBe(t('cards.hunting.time.minutes', { count: '29.5' }));
    expect(backIn(120)).toBe(t('cards.hunting.time.hours', { count: 2 }));
    expect(backIn(4320)).toBe(t('cards.hunting.time.hours', { count: 72 }));
    expect(refillLong(KOBOLDS)).toBe(t('cards.hunting.refill.each', { time: backIn(2) }));
  });

  it('says how often a lair kills', () => {
    expect(every(0)).toBe(t('cards.hunting.every.never'));
    expect(every(4)).toBe(t('cards.hunting.every.minutes', { count: 15 }));
    expect(every(0.5)).toBe(t('cards.hunting.every.hours', { count: '2.0' }));
    expect(every(0.001)).toBe(t('cards.hunting.every.over'));
  });

  it('says why a lair pays nothing, with what walks in where that is what kills', () => {
    expect(reasonText('immune', undefined)).toBe(t('cards.hunting.reason.immune'));
    expect(reasonText('', undefined)).toBe(t('cards.hunting.reason.noExp'));
    const risk = {
      hp0: 76,
      perLair: 0.1,
      wanderP: 0.3,
      walkIn: [{ n: 9, name: 'bloodbear', p: 0.4, from: 'Ironwood Forest' }],
      own: 0.1,
      wander: 0.9,
      deathsPerHour: 1
    };
    expect(reasonText('deadly', risk)).toBe(
      t('cards.hunting.reason.diesWalkIn', { often: every(1), name: 'bloodbear' })
    );
    expect(reasonText('deadly', { ...risk, wander: 0 })).toBe(
      t('cards.hunting.reason.dies', { often: every(1) })
    );
  });

  it('says what to attack with', () => {
    const a = paced(D, KOBOLDS, 1000, { method: 'bash' });
    const bash = t('cards.hunting.method.bash');
    expect(attackLine(D, a, false)).toBe(t('cards.hunting.attack.with', { method: bash }));
    expect(attackLine(D, { ...a, area: true }, false)).toBe(
      t('cards.hunting.attack.wholeRoom', {
        attack: t('cards.hunting.attack.with', { method: bash })
      })
    );
  });

  it('names a character by the realm class and race', () => {
    expect(whoLine(D, character())).toBe(
      t('cards.hunting.who', { level: 20, race: 'Human', cls: 'Warrior' })
    );
    expect(whoLine(D, character({ cls: 99 }))).toContain('?');
  });
});
