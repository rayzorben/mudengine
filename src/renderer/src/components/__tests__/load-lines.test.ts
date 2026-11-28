import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import LoadLines from '../LoadLines';
import { mount } from '../../hooks/__tests__/mount';
import { EMPTY_CHARACTER } from '@shared/character';

/*
 * The Loop card's load lines (OCI, 2026-11-27): Rayzor at 1681/2904 with a
 * 1.80s step and a 5.05s round, three of whose legs take two rounds.
 */

const probe = mount();
afterEach(() => probe.unmount());

const inventory = {
  ...EMPTY_CHARACTER.inventory,
  encumbrance: 1681,
  encumbranceMax: 2904,
  coins: { runic: 0, platinum: 1, gold: 2000, silver: 0, copper: 0 }
};
const rounds = { periodMs: 5046, nextInMs: 1000, offRoundMs: 1350, stepMs: 1798 };

const lines = (): number =>
  probe
    .root()
    .findAll((node) => node.props.className === 'walk-reason from-medium')
    .reduce((count, node) => count + node.children.length, 0);

describe('what the load costs, on the Loop card', () => {
  it('draws the step, the legs a lighter pack would shorten and the coins', () => {
    probe.render(createElement(LoadLines, { inventory, legSteps: [2, 3, 3, 3, 1], rounds }));
    expect(lines()).toBe(3);
  });

  it('draws the step alone when every leg already takes one round', () => {
    probe.render(createElement(LoadLines, { inventory, legSteps: [1, 2], rounds }));
    expect(lines()).toBe(1);
  });

  it('draws nothing while no round has been seen', () => {
    probe.render(createElement(LoadLines, { inventory, legSteps: [3], rounds: null }));
    expect(lines()).toBe(0);
    // Positive control: the same legs with the round known are drawn.
    probe.render(createElement(LoadLines, { inventory, legSteps: [3], rounds }));
    expect(lines()).toBe(3);
  });
});
