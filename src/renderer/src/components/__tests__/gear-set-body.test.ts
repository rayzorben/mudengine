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
  slots: {}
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
    // Opens on the first set written.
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

  it('shows what is worn with no situation chosen, and no slot takes a press', () => {
    draw([{ name: 'Moving', when: 'moving', mob: '', wear: ['padded boots'] }]);
    // The control: a slot takes a press while a situation is chosen.
    expect(tile('Waist').props['disabled']).toBe(false);
    const [wornNow] = find(
      (node) =>
        node.type === 'button' &&
        node.props['data-when'] === undefined &&
        node.props['className'] === 'gear-situation'
    );
    if (wornNow === undefined) throw new Error('Worn Now is not listed');
    press(wornNow);
    expect(tile('Waist').props['disabled']).toBe(true);
    expect(tile('Feet').props['data-swap']).toBe(false);
  });
});
