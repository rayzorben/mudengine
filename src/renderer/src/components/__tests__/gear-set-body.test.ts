import { createElement } from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import GearSetBody from '../GearSetBody';
import { mount } from '../../hooks/__tests__/mount';
import type { GearSet } from '@shared/gear';
import type { GearSetChoices } from '@shared/gearSetChoices';

/*
 * The equipment sets on the body (the user, 2026-12-04): a slot offers what
 * the character carries for it, and the set written is the first swap made.
 * Found by `data-*` and role, never by the wording.
 */
const CHOICES: GearSetChoices = {
  carried: [
    { name: 'sash of the learned', slot: 'Waist', worn: true },
    { name: 'trollskin belt', slot: 'Waist', worn: false },
    { name: 'padded boots', slot: 'Feet', worn: false }
  ],
  unplaced: [],
  // A saved set's item the pack no longer holds, placed by the realm.
  slots: { 'sash of the mage': 'Waist' }
};

const probe = mount();
afterEach(() => probe.unmount());

let saved: GearSet[] = [];
function draw(sets: GearSet[]): void {
  saved = sets;
  probe.render(
    createElement(GearSetBody, {
      sets,
      mobs: ['ice sorceress'],
      choices: CHOICES,
      namePrefix: 'gear-set',
      onChange: (next: GearSet[]) => draw(next)
    })
  );
}

const find = (test: (node: ReactTestInstance) => boolean): ReactTestInstance[] =>
  probe.root().findAll((node) => typeof node.type === 'string' && test(node));
const tile = (slot: string): ReactTestInstance => {
  const [found] = find((node) => node.props['data-slot'] === slot);
  if (found === undefined) throw new Error(`no ${slot} slot is drawn`);
  return found;
};
const situation = (when: string): ReactTestInstance => {
  const [found] = find((node) => node.props['data-when'] === when && node.type === 'button');
  if (found === undefined) throw new Error(`no ${when} situation is listed`);
  return found;
};
const field = (name: string): ReactTestInstance | undefined =>
  find((node) => node.type === 'input' && node.props['name'] === name)[0];
const press = (node: ReactTestInstance): void => {
  act(() => void node.props['onClick']());
};
const type = (node: ReactTestInstance, value: string): void => {
  act(() => void node.props['onChange']({ target: { value } }));
};

describe('the equipment sets on the body', () => {
  it('writes a set from the first swap, offering what is carried for the slot', () => {
    draw([]);
    press(situation('resting-hp'));
    expect(field('gear-set-item')).toBeUndefined();
    press(tile('Waist'));
    const item = field('gear-set-item');
    if (item === undefined) throw new Error('pressing a slot drew no item field');
    type(item, 'trollskin belt');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ when: 'resting-hp', mob: '', wear: ['trollskin belt'] });
    expect(saved[0]?.name.length).toBeGreaterThan(0);
    expect(tile('Waist').props['data-swap']).toBe(true);
  });

  it('keeps one set per situation and drops it with its last item', () => {
    draw([{ name: 'Moving', when: 'moving', mob: '', wear: ['padded boots'] }]);
    press(situation('moving'));
    expect(situation('moving').props['aria-pressed']).toBe(true);
    expect(tile('Feet').props['data-swap']).toBe(true);
    press(tile('Feet'));
    const item = field('gear-set-item');
    if (item === undefined) throw new Error('pressing a slot drew no item field');
    type(item, '');
    expect(saved).toEqual([]);
  });

  it('adds a fighting set for a named monster', () => {
    draw([]);
    const mob = field('gear-set-mob');
    if (mob === undefined) throw new Error('no monster field is drawn');
    type(mob, 'ice sorceress');
    const [add] = find(
      (node) => node.type === 'button' && node.props['className'] === 'quiet add-step'
    );
    if (add === undefined) throw new Error('no add button is drawn');
    press(add);
    expect(situation('monster').props['aria-pressed']).toBe(true);
    press(tile('Waist'));
    const item = field('gear-set-item');
    if (item === undefined) throw new Error('pressing a slot drew no item field');
    type(item, 'trollskin belt');
    expect(saved).toEqual([
      expect.objectContaining({ when: 'fighting', mob: 'ice sorceress', wear: ['trollskin belt'] })
    ]);
  });

  /* Default is the fighting kit and what is worn now in one (the user, 2026-12-15). */
  it('opens on Default with what is worn, and fills its empty slots from it', () => {
    draw([{ name: 'Moving', when: 'moving', mob: '', wear: ['padded boots'] }]);
    expect(situation('default').props['aria-pressed']).toBe(true);
    expect(tile('Waist').props['data-swap']).toBe(false);
    const fill = (): ReactTestInstance | undefined =>
      find((node) => node.type === 'button' && node.props['className'] === 'quiet gear-fill')[0];
    const button = fill();
    if (button === undefined) throw new Error('no fill button is drawn on Default');
    press(button);
    expect(saved).toEqual([
      { name: 'Moving', when: 'moving', mob: '', wear: ['padded boots'] },
      expect.objectContaining({ when: 'default', mob: '', wear: ['sash of the learned'] })
    ]);
    expect(tile('Waist').props['data-swap']).toBe(true);
    // Every worn slot is named now, so there is nothing left to fill.
    expect(fill()).toBeUndefined();
  });

  it('marks an item a set names and the inventory lacks, on its slot and the rail', () => {
    draw([{ name: 'Mana', when: 'resting-mana', mob: '', wear: ['sash of the mage'] }]);
    press(situation('resting-mana'));
    expect(tile('Waist').props['data-missing']).toBe(true);
    const [count] = find(
      (node) => node.props['className'] === 'gear-count' && node.props['data-missing'] === true
    );
    expect(count).toBeDefined();
    // The control: a carried item is not marked.
    draw([{ name: 'Mana', when: 'resting-mana', mob: '', wear: ['trollskin belt'] }]);
    expect(tile('Waist').props['data-missing']).toBe(false);
  });
});
