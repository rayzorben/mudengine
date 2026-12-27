import { createElement } from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type CharacterState } from '@shared/character';
import { stashKey, withHidden } from '@shared/stash';
import InventoryCard from '../InventoryCard';
import LeftBehindFace from '../LeftBehindFace';
import { mount } from '../../hooks/__tests__/mount';
import { useLeftBehind } from '../../hooks/useLeftBehind';
import { t } from '../../lib/i18n';
import type { LeftBehindActions } from '../../lib/leftBehind';

/* The Inventory card's Left Behind face: offered only with something on it, removed from, undone. */
const probe = mount();
afterEach(() => probe.unmount());

const STORE = { map: 1, room: 334, name: 'General Store' };
const holding = (stash: CharacterState['stash']): CharacterState => ({ ...EMPTY_CHARACTER, stash });
const hidden = holding(withHidden([], STORE, 'torch', 3, 1));

const labelled = (label: string): ReactTestInstance[] =>
  probe.root().findAll((node) => node.type === 'button' && node.props['aria-label'] === label);
const undos = (): ReactTestInstance[] =>
  probe.root().findAll((node) => node.props['data-action'] === 'left-undo');
const crumbs = (): unknown[] =>
  probe
    .root()
    .findAll((node) => node.type === 'button' && node.props['role'] === 'tab')
    .map((node) => node.children.join(''));

describe('the Left Behind face', () => {
  function Face({ left, actions }: { left: CharacterState; actions: LeftBehindActions }) {
    const desk = useLeftBehind(actions);
    return createElement(LeftBehindFace, { left, desk, inspect: undefined, goToRoom: null });
  }

  it('asks for the item or the room by its key, and offers the undo', async () => {
    const asked: unknown[] = [];
    const actions: LeftBehindActions = {
      remove: (key, item) => (asked.push([key, item]), Promise.resolve(null)),
      undo: (key, item) => (asked.push(['undo', key, item]), Promise.resolve(null))
    };
    probe.render(createElement(Face, { left: hidden, actions }));
    expect(undos()).toHaveLength(0);
    const [item] = labelled(t('cards.leftBehind.removeItem', { item: '3 torch' }));
    await act(async () => item?.props['onClick']());
    const [room] = labelled(t('cards.leftBehind.removeRoom', { room: STORE.name }));
    await act(async () => room?.props['onClick']());
    expect(undos()).toHaveLength(1);
    await act(async () => undos()[0]?.props['onClick']());
    expect(undos()).toHaveLength(0);
    expect(asked).toEqual([
      [stashKey(STORE), 'torch'],
      [stashKey(STORE), null],
      ['undo', stashKey(STORE), null]
    ]);
  });

  it('says a refusal and offers no undo for it', async () => {
    const actions: LeftBehindActions = {
      remove: () => Promise.resolve('no longer listed'),
      undo: () => Promise.resolve(null)
    };
    probe.render(createElement(Face, { left: hidden, actions }));
    const [room] = labelled(t('cards.leftBehind.removeRoom', { room: STORE.name }));
    await act(async () => room?.props['onClick']());
    expect(undos()).toHaveLength(0);
    const status = probe.root().find((node) => node.props['role'] === 'status');
    expect(status.findAll((node) => node.children.includes('no longer listed'))).not.toEqual([]);
  });

  it('keeps a later removal’s undo when an earlier one is refused late', async () => {
    const answers: Array<(why: string | null) => void> = [];
    const actions: LeftBehindActions = {
      remove: () => new Promise((answer) => answers.push(answer)),
      undo: () => Promise.resolve(null)
    };
    probe.render(createElement(Face, { left: hidden, actions }));
    const [room] = labelled(t('cards.leftBehind.removeRoom', { room: STORE.name }));
    act(() => room?.props['onClick']());
    act(() => room?.props['onClick']());
    await act(async () => answers[0]?.('no longer listed'));
    expect(undos()).toHaveLength(1);
    // The control: the refusal of the one shown does take its undo away.
    await act(async () => answers[1]?.('no longer listed'));
    expect(undos()).toHaveLength(0);
  });

  it('stays offered from the undo of its last block until the list has it back', async () => {
    const face = t('cards.leftBehind.face');
    const leftBehind: LeftBehindActions = {
      remove: () => Promise.resolve(null),
      undo: () => Promise.resolve(null)
    };
    const card = (character: CharacterState) =>
      createElement(InventoryCard, { character, session: 's', leftBehind });
    probe.render(card(hidden));
    const tab = probe
      .root()
      .find((node) => node.type === 'button' && node.children.join('') === face);
    act(() => tab.props['onClick']());
    const [room] = labelled(t('cards.leftBehind.removeRoom', { room: STORE.name }));
    await act(async () => room?.props['onClick']());
    probe.render(card(holding([])));
    await act(async () => undos()[0]?.props['onClick']());
    expect(undos()).toHaveLength(0);
    expect(crumbs()).toContain(face);
    probe.render(card(hidden));
    expect(labelled(t('cards.leftBehind.removeRoom', { room: STORE.name }))).toHaveLength(1);
  });

  it('is offered on the Inventory card only with something left behind', () => {
    const face = t('cards.leftBehind.face');
    probe.render(createElement(InventoryCard, { character: hidden, session: 's' }));
    expect(crumbs()).toContain(face);
    probe.render(createElement(InventoryCard, { character: holding([]), session: 's' }));
    expect(crumbs()).not.toContain(face);
  });
});
