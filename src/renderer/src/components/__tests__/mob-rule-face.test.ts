import { createElement } from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mount } from '../../hooks/__tests__/mount';
import type { MonsterRuleState } from '../../hooks/useMonsterRule';
import { t } from '../../lib/i18n';
import { TREATMENT_NAME } from '../../lib/mobRuleWords';
import MobRuleFace from '../MobRuleFace';
import NameCombo, { type NameComboProps } from '../NameCombo';
import Select from '../Select';
import type { MobRule, MobRuleScope, MonsterRuleRows } from '@shared/mobRules';

/*
 * The monster card's Settings face (user, 2026-12-02): one monster's row of
 * the monster rules, in the list it is saved for. Each case hands the face
 * the rows as main would answer and reads what it draws and writes.
 */

const probe = mount();
afterEach(() => probe.unmount());

const NONE: MonsterRuleRows = { megamud: null, global: null, realm: null, character: null };

function draw(rows: MonsterRuleRows | undefined, weapons: readonly string[] = []) {
  const write = vi.fn<(scope: MobRuleScope, row: MobRule | null) => void>();
  const rule: MonsterRuleState = { rows, refused: null, weapons, write };
  probe.render(createElement(MobRuleFace, { mob: 'Drunken Brawler', rule }));
  return write;
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
const treat = (): ReactTestInstance['props'] => probe.root().findByType(Select).props;
const scopePill = (scope: MobRuleScope): ReactTestInstance =>
  probe.root().find((node) => node.type === 'button' && node.props['data-scope'] === scope);
const remove = (): ReactTestInstance[] =>
  probe
    .root()
    .findAll((node) => node.type === 'button' && node.props.className?.includes('remove'));
const inherited = (): boolean =>
  probe.root().findAll((node) => node.props['data-inherited'] === '').length > 0;
/** The settings drawn as tiles, in order. */
const tiles = (): string[] =>
  probe
    .root()
    .findAll((node) => node.type === 'span' && node.props['data-rule-setting'] !== undefined)
    .map((node) => String(node.props['data-rule-setting']));

describe("a monster's rule on its card", () => {
  it('says the rules are being read until they arrive', () => {
    draw(undefined);
    expect(textOf(probe.root())).toBe(t('cards.reference.mob.rule.loading'));
  });

  it('opens on the character with no rule, showing the normal rules', () => {
    const write = draw(NONE);
    expect(scopePill('character').props['data-active']).toBe('true');
    expect(treat().value).toBe('default');
    expect(remove()).toHaveLength(0);

    treat().onChange('first');
    expect(write).toHaveBeenCalledWith('character', { mob: 'drunken brawler', treat: 'first' });
  });

  it('shows the row beneath a list that has none, and copies it on the first change', () => {
    const megamud: MobRule = { mob: 'drunken brawler', treat: 'low', noBackstab: true };
    const write = draw({ ...NONE, megamud });
    expect(treat().value).toBe('low');
    expect(inherited()).toBe(true);
    treat().onChange('high');
    expect(write).toHaveBeenCalledWith('character', { ...megamud, treat: 'high' });
  });

  it('opens on the narrowest list that names the monster, and takes its row out', () => {
    const realm: MobRule = { mob: 'drunken brawler', treat: 'first' };
    const write = draw({ ...NONE, megamud: { mob: 'drunken brawler', treat: 'low' }, realm });
    expect(scopePill('realm').props['data-active']).toBe('true');
    expect(scopePill('realm').props['title']).toContain(TREATMENT_NAME.first());
    expect(inherited()).toBe(false);
    remove()[0]!.props.onClick();
    expect(write).toHaveBeenCalledWith('realm', null);
  });

  it('drops how a monster is fought when it is no longer attacked', () => {
    const character: MobRule = {
      mob: 'drunken brawler',
      treat: 'first',
      cast: { spell: 'mmis', times: 2 }
    };
    const write = draw({ ...NONE, character });
    treat().onChange('never');
    expect(write).toHaveBeenCalledWith('character', { mob: 'drunken brawler', treat: 'never' });
  });

  it("takes a mana floor for the row's spell, blank until stated and gone once cleared", () => {
    const floor = (): ReactTestInstance['props'] =>
      probe
        .root()
        .find((node) => node.type === 'input' && /-min-mana$/.test(String(node.props.name))).props;
    const cast = { spell: 'mmis', times: 2 };
    const row: MobRule = { mob: 'drunken brawler', treat: 'first', cast };
    let write = draw({ ...NONE, character: row });
    expect(floor()).toMatchObject({ value: '', disabled: false });
    floor().onChange({ target: { value: '0' } });
    expect(write).toHaveBeenCalledWith('character', { ...row, cast: { ...cast, minMana: 0 } });

    write = draw({ ...NONE, character: { ...row, cast: { ...cast, minMana: 0 } } });
    expect(floor().value).toBe(0);
    floor().onChange({ target: { value: '' } });
    expect(write.mock.calls[0]?.[1]).toStrictEqual(row);
  });

  it('writes into the list picked', () => {
    const write = draw(NONE);
    scopePill('global').props.onClick();
    probe.render(
      createElement(MobRuleFace, {
        mob: 'Drunken Brawler',
        rule: { rows: NONE, refused: null, weapons: [], write }
      })
    );
    treat().onChange('avoid');
    expect(write).toHaveBeenCalledWith('global', { mob: 'drunken brawler', treat: 'avoid' });
  });

  it('offers the attacks and the weapons carried, and drops the key once cleared', () => {
    const field = (name: RegExp): NameComboProps =>
      probe.root().find((node) => node.type === NameCombo && name.test(String(node.props.name)))
        .props as NameComboProps;
    const row: MobRule = {
      mob: 'drunken brawler',
      treat: 'high',
      attack: 'smash',
      wield: 'ethereal dagger'
    };
    const write = draw({ ...NONE, character: row }, ['ethereal dagger', 'wicked bone scythe']);
    expect(field(/-attack$/).options).toContain('smash');
    expect(field(/-wield$/).options).toEqual(['ethereal dagger', 'wicked bone scythe']);
    field(/-wield$/).onChange('wicked bone scythe');
    expect(write).toHaveBeenCalledWith('character', { ...row, wield: 'wicked bone scythe' });
    field(/-attack$/).onChange('');
    expect(write).toHaveBeenLastCalledWith('character', {
      mob: 'drunken brawler',
      treat: 'high',
      wield: 'ethereal dagger'
    });
    // A field cleared to type again stays on screen; the rest are behind the plus.
    expect(tiles()).toEqual(['attack', 'wield']);
  });
});
