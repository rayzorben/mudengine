import { createElement } from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mount } from '../../hooks/__tests__/mount';
import { t } from '../../lib/i18n';
import type { ReferenceEntry } from '../../lib/reference';
import ReferenceDetail from '../ReferenceDetail';
import type { FightSummary } from '@shared/fights';
import type { WorldMob, WorldSpell } from '@shared/world';

/*
 * The monster card (user, 2026-12-01): the regen time leads, the figures are
 * tiles, and the attacks and casts say which reach the room and which last.
 * The monster is the ancient gypsy woman's row, cut to what each case reads.
 */

const probe = mount();
// The band reads the clock as it draws, so each case holds it still.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
});
afterEach(() => {
  probe.unmount();
  vi.useRealTimers();
});

const HOUR = 3_600_000;

const spells: Record<number, WorldSpell> = {
  1215: {
    id: 1215,
    name: 'eldritch storm',
    targets: 12,
    abilities: [[17, 0]],
    power: [-30, -20],
    minGrowth: [1, 4],
    maxGrowth: [1, 10]
  },
  937: {
    id: 937,
    name: 'gruesome curse',
    targets: 8,
    duration: 10,
    abilities: [[1, 0]],
    power: [5, 15]
  }
};

const gypsy: WorldMob = {
  name: 'ancient gypsy woman',
  hp: 2700,
  disposition: 'passive',
  uncertain: false,
  costly: 'never',
  experience: 30000,
  regen: 250,
  regenHours: 8,
  gameLimit: 1,
  follows: 100,
  averageDamage: 322.1,
  coins: { runic: 0, platinum: 1, gold: 100, silver: 3000, copper: 0 },
  deathSpell: 4040,
  profiles: [
    {
      attacks: [{ kind: 'spell', chance: 1, spell: 1215, castChance: 1, level: 50, energy: 1000 }],
      casts: [{ spell: 937, chance: 0.1, level: 40 }]
    }
  ]
};

const fought = (latestKill: number | null): FightSummary => ({
  fights: 3,
  kills: latestKill === null ? 0 : 2,
  meanMine: 300,
  meanBlows: 6,
  meanMs: 5000,
  opened: 3,
  followed: 0,
  latest: Date.now() - 60_000,
  latestKill
});

const draw = (mob: WorldMob, fights: FightSummary | null = null): void => {
  const entry: ReferenceEntry = {
    kind: 'mob',
    name: mob.name,
    mob,
    learned: null,
    fights,
    spells,
    verdict: null,
    places: null,
    peace: null
  };
  probe.render(createElement(ReferenceDetail, { entry, level: 30 }));
};

const classed = (name: string): ReactTestInstance[] =>
  probe
    .root()
    .findAll(
      (node) => typeof node.type === 'string' && String(node.props.className).split(' ')[0] === name
    );
const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');

describe('the regen time at the head of a monster card', () => {
  it('states the clock and how many the realm keeps', () => {
    draw(gypsy);
    expect(textOf(classed('mob-clock-figure')[0]!)).toBe('8h');
    expect(textOf(classed('mob-clock-what')[0]!)).toContain(
      t('cards.reference.mob.clock.limit.one')
    );
    // Nothing to count from until this character has fought one.
    expect(classed('mob-clock-due')).toHaveLength(0);
  });

  it('counts from the last kill to when it is due', () => {
    draw(gypsy, fought(Date.now() - 3 * HOUR));
    const due = textOf(classed('mob-clock-due')[0]!);
    expect(due).toContain(t('cards.reference.mob.clock.back', { clock: '5h' }));
    expect(classed('mob-clock-bar')[0]!.props.style['--share']).toBeCloseTo(3 / 8, 2);
  });

  it('says it is due once the clock has run out', () => {
    draw(gypsy, fought(Date.now() - 9 * HOUR));
    expect(textOf(classed('mob-clock-due')[0]!)).toContain(t('cards.reference.mob.clock.due'));
  });

  it('gives no due time for a monster fought and never killed', () => {
    draw(gypsy, fought(null));
    expect(classed('mob-clock-bar')).toHaveLength(0);
    expect(textOf(classed('mob-clock-due')[0]!)).not.toContain(t('cards.reference.mob.clock.due'));
  });

  it('names the entries a clock belongs to where the rows disagree', () => {
    const { regenHours: _none, gameLimit: _limit, ...rest } = gypsy;
    draw({ ...rest, rowClocks: [{ id: 773, regenHours: 2 }] });
    expect(textOf(classed('mob-clock-figure')[0]!)).toBe('2h');
    expect(textOf(classed('mob-clock-what')[0]!)).toContain('773');
  });

  it('says a monster with no clock comes back with its room', () => {
    const { regenHours: _none, ...rest } = gypsy;
    draw(rest);
    expect(classed('mob-clock-figure')).toHaveLength(0);
    expect(textOf(classed('mob-clock-what')[0]!)).toContain(t('cards.reference.mob.clock.none'));
  });
});

describe('how a monster fights, on its card', () => {
  it('marks the spell that reaches the room and gives a lasting one its rounds', () => {
    draw(gypsy);
    const rows = classed('mob-act').map(textOf);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('eldritch storm');
    expect(rows[0]).toContain(t('cards.reference.mob.fight.room'));
    expect(rows[0]).toContain('170–480');
    expect(rows[1]).toContain(t('cards.reference.mob.fight.rounds.many', { rounds: 6 }));
    expect(rows[1]).not.toContain(t('cards.reference.mob.fight.room'));
  });

  it('names a spell the realm has no row for by its number, and claims nothing of it', () => {
    draw(gypsy);
    expect(classed('mob-act').map(textOf)[2]).toBe(
      t('cards.reference.mob.fight.unknownSpell', { id: 4040 })
    );
  });

  it('states the cash it is made with, highest coin first', () => {
    draw(gypsy);
    expect(textOf(probe.root())).toContain(
      t('cards.reference.mob.cashFigure', {
        coins: '1 platinum piece, 100 gold crowns, 3,000 silver nobles'
      })
    );
  });

  it('keeps no row for what the tiles state', () => {
    draw(gypsy, fought(Date.now()));
    const labels = probe.root().findAllByType('dt').map(textOf);
    for (const key of [
      'cards.reference.mob.defenceLabel',
      'cards.reference.mob.magicResistLabel',
      'cards.reference.mob.foughtLabel',
      'cards.reference.mob.learnedLabel'
    ] as const) {
      expect(labels).not.toContain(t(key));
    }
    expect(classed('kpi')).toHaveLength(8);
  });
});
