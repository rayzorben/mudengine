import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { SupplyControl, type SupplyList } from '../SupplyControls';
import { mount } from '../../hooks/__tests__/mount';
import type { SellRow } from '@shared/packConfig';

/*
 * The item panel's Auto-sell switch: on writes the item keeping none, the
 * Keep field it discloses writes the count, and off takes the item off the
 * list. Auto-drop and Auto-sell turn each other off.
 */
const probe = mount();
afterEach(() => probe.unmount());

function list(sold: SellRow[], dropped: string[] = []) {
  const sales: Array<[string, number | null]> = [];
  const drops: Array<[string, boolean]> = [];
  const supplies: SupplyList = {
    items: [],
    edit: () => undefined,
    counters: () => new Promise(() => undefined),
    dropped,
    autoDrop: (name, on) => void drops.push([name, on]),
    sold,
    autoSell: (name, keep) => void sales.push([name, keep])
  };
  probe.render(
    createElement(SupplyControl, { name: 'rusty sword', shops: [], places: {}, supplies })
  );
  return { sales, drops };
}

const chip = (which: string) =>
  probe.root().find((node) => node.type === 'button' && node.props['data-automation'] === which);
const keepField = () =>
  probe
    .root()
    .findAll((node) => node.type === 'input' && node.props['name'] === 'sell-keep-rusty sword');

describe("the item panel's Auto-sell", () => {
  it('puts the item on the list keeping none, and shows no Keep field until it is on', () => {
    const { sales } = list([]);
    expect(chip('sell').props['aria-pressed']).toBe(false);
    expect(keepField()).toHaveLength(0);
    act(() => chip('sell').props['onClick']());
    expect(sales).toEqual([['rusty sword', 0]]);
  });

  it('writes a Keep typed, and takes the item off with a second press', () => {
    const { sales } = list([{ name: 'rusty sword', keep: 2 }]);
    expect(chip('sell').props['aria-pressed']).toBe(true);
    const [field] = keepField();
    expect(field?.props['value']).toBe('2');
    act(() => field?.props['onChange']({ target: { value: '5' } }));
    act(() => field?.props['onBlur']());
    act(() => chip('sell').props['onClick']());
    expect(sales).toEqual([
      ['rusty sword', 5],
      ['rusty sword', null]
    ]);
  });

  it('stays on when Auto-collect is pressed, so what is picked up is sold', () => {
    const { sales } = list([{ name: 'rusty sword', keep: 0 }]);
    act(() => chip('collect').props['onClick']());
    expect(sales).toEqual([]);
    expect(chip('sell').props['aria-pressed']).toBe(true);
  });

  it('reads as off where the drop list names the item too', () => {
    list([{ name: 'rusty sword', keep: 0 }], ['rusty sword']);
    expect(chip('sell').props['aria-pressed']).toBe(false);
    expect(chip('drop').props['aria-pressed']).toBe(true);
  });
});
