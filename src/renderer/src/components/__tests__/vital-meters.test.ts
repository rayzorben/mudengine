import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER } from '@shared/character';
import VitalMeters from '../game/VitalMeters';
import { mount } from '../../hooks/__tests__/mount';

const probe = mount();
afterEach(() => probe.unmount());

const meters = () =>
  probe.root().findAll((node) => node.type === 'div' && node.props.className === 'gv-meter');

describe('the vital meters', () => {
  it('shows an unknown maximum as unknown, with no fill and no marks', () => {
    probe.render(
      createElement(VitalMeters, {
        vitals: { ...EMPTY_CHARACTER.vitals, hp: 40, hpMax: null },
        runBelow: null,
        restBelow: null
      })
    );
    const [hp] = meters();
    expect(hp!.props['data-unknown']).toBe('true');
    expect(hp!.findByProps({ className: 'gv-meter-fill' }).props.style).toEqual({ width: '0%' });
    expect(hp!.findAllByProps({ className: 'gv-meter-mark' })).toEqual([]);
    // No pool read yet: no mana bar at all.
    expect(meters()).toHaveLength(1);
  });

  it('marks Run and Rest on health, and draws the mana bar once a pool is known', () => {
    probe.render(
      createElement(VitalMeters, {
        vitals: {
          ...EMPTY_CHARACTER.vitals,
          hp: 50,
          hpMax: 100,
          mana: 10,
          manaMax: 20,
          manaType: 'MA'
        },
        runBelow: 0.3,
        restBelow: 0.6
      })
    );
    const [hp, mana] = meters();
    expect(hp!.findByProps({ className: 'gv-meter-fill' }).props.style).toEqual({ width: '50%' });
    expect(
      hp!.findAllByProps({ className: 'gv-meter-mark' }).map((mark) => mark.props['data-tone'])
    ).toEqual(['rest', 'run']);
    expect(mana!.props['data-tone']).toBe('mana');
  });
});
