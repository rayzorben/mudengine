import { describe, expect, it } from 'vitest';

import type { SaneChange } from '@shared/saneDefaults';
import {
  changesOn,
  isPercent,
  pagesOf,
  settingOf,
  valueWords,
  type SeenField
} from '../sanePlaces';

const field = (
  setting: string,
  section: string,
  group: string,
  label: string,
  face: SeenField['face'] = 'figure',
  options: SeenField['options'] = [],
  typed = ''
): SeenField => ({
  setting: `automation.${setting}`,
  section: { id: section.toLowerCase(), label: section },
  group,
  label,
  face,
  typed,
  options
});

// In the order the page draws them: Combat, then Health's two fieldsets.
const FORM: SeenField[] = [
  field('combat.engage', 'Combat', 'Attack', 'Attack Target Selection', 'choice', [
    ['hostile', 'Hostile / Aggressive Only'],
    ['likely', 'Suspected Hostiles Only']
  ]),
  field('safety.retreat.belowHealth', 'Health', 'Auto-Run', 'Below Health %'),
  field('safety.hangUp.belowHealth', 'Health', 'Auto-Hangup', 'Below Health %'),
  field('health.meditateFirst', 'Health', 'Recover', 'Meditate Before Resting', 'switch'),
  field('health.restBelow', 'Health', 'Recover', 'Rest If Below HP %'),
  // Named twice on one page, as a switch and the count it discloses can be.
  field('health.restBelow', 'Health', 'Recover', 'Rest If Below HP % again'),
  field('spells.attackCasts', 'Spells', 'Attack Spells', 'Casts Per Target'),
  field('loot.coinKinds', 'Movement', 'Auto-Loot', 'Coins to Collect', 'list'),
  // A field whose words the page has not drawn yet is not a place to show a change.
  field('loot.coins', 'Movement', 'Auto-Loot', '', 'switch')
];

const change = (path: string, now: unknown, proposed: unknown): SaneChange => ({
  path,
  now,
  proposed
});

describe('where the page draws each change', () => {
  const changes = [
    change('health.restBelow', 0.8, 0.68),
    change('combat.engage', 'likely', 'hostile'),
    change('health.meditateFirst', false, true),
    change('safety.hangUp.belowHealth', 0.15, 0.25),
    change('health.autoRest', false, true),
    change('loot.coins', false, true)
  ];
  const pages = pagesOf(FORM, changes, 'Other', 'Player Permissions');

  it('groups by section then fieldset, in the page’s order and not the tree’s', () => {
    expect(pages.map((page) => [page.label, page.groups.map((group) => group.legend)])).toEqual([
      ['Combat', ['Attack']],
      ['Health', ['Auto-Hangup', 'Recover']],
      ['Other', ['']]
    ]);
    expect(changesOn(pages[1]!).map((c) => c.field?.label)).toEqual([
      'Below Health %',
      'Meditate Before Resting',
      'Rest If Below HP %'
    ]);
  });

  it('puts a change no field names, or whose field has no words yet, on the last page under its path', () => {
    const other = pages[pages.length - 1]!;
    expect(other.id).toBe('');
    expect(changesOn(other).map((c) => [c.path, c.field])).toEqual([
      ['health.autoRest', null],
      ['loot.coins', null]
    ]);
  });

  it('shows every change exactly once', () => {
    expect(
      pages
        .flatMap(changesOn)
        .map((c) => c.path)
        .sort()
    ).toEqual(changes.map((c) => c.path).sort());
  });

  it('has no pages for no changes', () => {
    expect(pagesOf(FORM, [], 'Other', 'Player Permissions')).toEqual([]);
  });

  it('names a setting as its field does', () => {
    expect(settingOf('health.restBelow')).toBe('automation.health.restBelow');
    expect(settingOf('remotes.players.soul')).toBe('automation.remotes.players');
  });

  it('puts every player’s permissions where the page edits them, each by name', () => {
    const form = [...FORM, field('remotes.players', 'Remote Control', 'Answering', 'Add a Player')];
    const grants = ['ardren', 'soul'].map((who) =>
      change(`remotes.players.${who}`, undefined, { allow: ['health'] })
    );
    const [page, ...rest] = pagesOf(form, grants, 'Other', 'Player Permissions');
    expect(rest).toEqual([]);
    expect([page!.label, page!.groups.map((group) => group.legend)]).toEqual([
      'Remote Control',
      ['Player Permissions']
    ]);
    expect(changesOn(page!).map((c) => [c.field?.label, c.field?.face])).toEqual([
      ['ardren', 'grant'],
      ['soul', 'grant']
    ]);
  });
});

describe('a value in the page’s words', () => {
  const figure = (label: string, typed: string): SeenField =>
    field('x.y', 'Health', 'Recover', label, 'figure', [], typed);
  const choice = FORM[0]!;
  const list = FORM.find((f) => f.face === 'list')!;

  it('types a share as a percent where the page’s own box holds the value now as one', () => {
    // Whatever the label says: the box is the page's own answer.
    const typedAsPercent = { field: figure('Low Health Weight', '35'), now: 0.35 };
    expect(isPercent(typedAsPercent)).toBe(true);
    expect(valueWords(typedAsPercent, 0.43)).toBe('43%');
    expect(valueWords(typedAsPercent, 0)).toBe('0%');
  });

  it('leaves a figure the page’s box holds as stored, even under a label with a percent sign', () => {
    const typedAsStored = { field: figure('Odds %', '0.35'), now: 0.35 };
    expect(isPercent(typedAsStored)).toBe(false);
    expect(valueWords(typedAsStored, 0.43)).toBe('0.43');
  });

  it('goes by the label only where the box cannot say: a value now of 0, or a box not drawn', () => {
    expect(isPercent({ field: figure('Below Mana %', '0'), now: 0 })).toBe(true);
    expect(valueWords({ field: figure('Below Mana %', '0'), now: 0 }, 0.1)).toBe('10%');
    expect(isPercent({ field: figure('Casts Per Target', '0'), now: 0 })).toBe(false);
    expect(valueWords({ field: figure('Casts Per Target', '1'), now: 1 }, 0)).toBe('0');
    expect(isPercent({ field: figure('Below Health %', ''), now: 0.35 })).toBe(true);
  });

  it('says a choice as its option reads, and a value with no option as it is', () => {
    expect(valueWords({ field: choice, now: 'likely' }, 'hostile')).toBe(
      'Hostile / Aggressive Only'
    );
    expect(valueWords({ field: choice, now: 'likely' }, 'all')).toBe('all');
  });

  it('joins a list, and leaves a switch, a blank and an empty list to the caller', () => {
    expect(valueWords({ field: list, now: [] }, ['runic', 'platinum'])).toBe('runic, platinum');
    expect(valueWords({ field: list, now: [] }, [])).toBeNull();
    expect(valueWords({ field: null, now: false }, true)).toBeNull();
    expect(valueWords({ field: null, now: '' }, '')).toBeNull();
  });

  it('shows a setting with no field as the options file spells it', () => {
    expect(valueWords({ field: null, now: 0.35 }, 0.43)).toBe('0.43');
  });
});
