import { createElement } from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mount } from '../../hooks/__tests__/mount';
import { t } from '../../lib/i18n';
import { ago } from '../../lib/players';
import type { ReferenceEntry } from '../../lib/reference';
import { tuning } from '../../lib/tuning';
import ReferenceDetail from '../ReferenceDetail';
import { clockText } from '@shared/clockText';
import type { FightSummary } from '@shared/fights';
import { STATIONARY_TYPE, UNCHARMABLE_LEVEL } from '@shared/mobs';
import { STARTER_ALERTS, type AlertRule } from '@shared/notifications';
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

const draw = (
  mob: WorldMob,
  fights: FightSummary | null = null,
  alertRules: readonly AlertRule[] | null = null
): void => {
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
  probe.render(createElement(ReferenceDetail, { entry, level: 30, alertRules }));
};

/** The tabs offered, in order, by their ids. */
const tabs = (): string[] =>
  probe
    .root()
    .findAll((node) => node.type === 'button' && node.props.role === 'tab')
    .map((node) => String(node.props['data-tab']));

const openTab = (tab: string): void => {
  const button = probe
    .root()
    .find((node) => node.type === 'button' && node.props['data-tab'] === tab);
  act(() => button.props.onClick());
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
    expect(classed('mob-clock-ring')).toHaveLength(0);
  });

  it('counts from the last kill to when it is due', () => {
    draw(gypsy, fought(Date.now() - 3 * HOUR));
    const due = textOf(classed('mob-clock-due')[0]!);
    expect(due).toContain('5h');
    expect(due).toContain(t('cards.reference.mob.clock.untilBack'));
    expect(classed('mob-clock-ring')[0]!.props['data-share']).toBe((3 / 8).toFixed(2));
    // The clock itself moves to the line under the time left.
    expect(textOf(classed('mob-clock-what')[0]!)).toContain(
      `8h ${t('cards.reference.mob.clock.after')}`
    );
  });

  it('says it is due once the clock has run out', () => {
    draw(gypsy, fought(Date.now() - 9 * HOUR));
    expect(textOf(classed('mob-clock-due')[0]!)).toContain(t('cards.reference.mob.clock.due'));
  });

  it('gives no due time for a monster fought and never killed', () => {
    draw(gypsy, fought(null));
    expect(classed('mob-clock-ring')).toHaveLength(0);
    expect(textOf(classed('mob-clock-due')[0]!)).not.toContain(t('cards.reference.mob.clock.due'));
    expect(textOf(classed('mob-clock-what')[0]!)).toContain(
      t('cards.reference.mob.clock.notKilled', { agoText: ago(Date.now() - 60_000, Date.now()) })
    );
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

describe('the bell on a boss regen time', () => {
  // About 1% of the clock: 8 hours at the shipped share.
  const early = (): string => clockText(8 * 3600 * (1 - tuning().bossWarnShare));

  it('says how early the boss alert rings while its row is on', () => {
    draw(gypsy, null, STARTER_ALERTS);
    const bell = classed('mob-bell')[0]!;
    expect(bell.props['data-on']).toBe('true');
    expect(textOf(bell)).toContain(t('cards.reference.mob.bell.on', { clock: early() }));
  });

  it('says it is off while no enabled row claims the boss alert', () => {
    draw(
      gypsy,
      null,
      STARTER_ALERTS.map((rule) => (rule.on === 'boss-due' ? { ...rule, enabled: false } : rule))
    );
    expect(classed('mob-bell')[0]!.props['data-on']).toBe('false');
  });

  it('has none for a monster that comes back with its room, or with no rows to read', () => {
    const { regenHours: _none, ...rest } = gypsy;
    draw(rest, null, STARTER_ALERTS);
    expect(classed('mob-clock')).toHaveLength(1);
    expect(classed('mob-bell')).toHaveLength(0);
    draw(gypsy);
    expect(classed('mob-clock')).toHaveLength(1);
    expect(classed('mob-bell')).toHaveLength(0);
  });
});

describe('the tabs under the regen time', () => {
  it('offers a tab only where it has something, each with how many rows it holds', () => {
    draw(gypsy);
    // No places and no fights: no Where, no Record; no rules door: no Settings.
    expect(tabs()).toEqual(['fight', 'traits', 'pays']);
    draw(gypsy, fought(Date.now()));
    expect(tabs()).toEqual(['fight', 'traits', 'pays', 'record']);
    const fight = probe
      .root()
      .find((node) => node.type === 'button' && node.props['data-tab'] === 'fight');
    // One attack, one cast and the death spell.
    expect(textOf(fight)).toContain('3');
  });

  const countOn = (tab: string): string =>
    textOf(
      probe.root().find((node) => node.type === 'button' && node.props['data-tab'] === tab)
    ).replace(/\D/g, '');

  it('counts every chip the Traits tab draws, stationary and uncharmable included', () => {
    draw({ ...gypsy, realmTypes: [STATIONARY_TYPE], charmLevel: UNCHARMABLE_LEVEL });
    // The temper word, stationary and cannot be charmed; the gypsy has no effects.
    expect(countOn('traits')).toBe('3');
    openTab('traits');
    expect(classed('mob-traits')[0]!.children).toHaveLength(3);
  });

  it('counts what the Pays tab lists, and offers it with only an unknown experience', () => {
    draw(gypsy);
    // The cash row; the gypsy has no drops and asks nothing.
    expect(countOn('pays')).toBe('1');
    const { experience: _none, coins: _coins, ...bare } = gypsy;
    draw(bare);
    expect(tabs()).toContain('pays');
    openTab('pays');
    expect(classed('kpi')).toHaveLength(2);
  });

  it("states this character's fights on the Record tab", () => {
    draw(gypsy, fought(Date.now() - HOUR));
    openTab('record');
    expect(classed('mob-record-lines')).toHaveLength(1);
    expect(textOf(classed('mob-record-lines')[0]!)).toContain(t('cards.reference.mob.foughtLabel'));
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

  it('states the cash it is made with, highest coin first, on the Pays tab', () => {
    draw(gypsy);
    openTab('pays');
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
    // Health, defence, magic resist, damage, regen, pursuit and blows a round.
    expect(classed('kpi')).toHaveLength(7);
  });
});
