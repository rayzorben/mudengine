import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EMPTY_CHARACTER, type CharacterState } from '@shared/character';
import type { RoomBrief, WorldLair, WorldMob } from '@shared/world';
import ReferenceDetail from '../ReferenceDetail';
import RoomQuickView from '../RoomQuickView';
import TargetCard from '../game/TargetCard';
import { mount } from '../../hooks/__tests__/mount';

vi.mock('react-dom', async (actual) => ({
  ...(await actual<typeof import('react-dom')>()),
  // The test renderer has no document to portal into; the panel draws in place.
  createPortal: (children: unknown) => children
}));

/*
 * Todo 20261102-1523-01: a name printed in a panel or the game view is the
 * control that opens its card. Each case clicks the name and expects the
 * opener to hear it.
 */

const probe = mount();
afterEach(() => probe.unmount());

const buttonsNamed = (name: string) =>
  probe
    .root()
    .findAll((node) => node.type === 'button' && node.props['data-entity'] === 'realm')
    .filter((node) => node.children.join('') === name);

const ogre = {
  name: 'ogre',
  hp: 30,
  disposition: null,
  drops: ['club', 'ogre hide']
} as unknown as WorldMob;

describe('a monster’s drops in the reference panel', () => {
  it('opens each item it drops', () => {
    const onName = vi.fn();
    probe.render(
      createElement(ReferenceDetail, {
        entry: {
          kind: 'mob',
          name: 'ogre',
          mob: ogre,
          learned: null,
          fights: null,
          spells: {},
          verdict: null,
          places: null,
          peace: null
        },
        level: 10,
        onName
      })
    );
    // What it drops is on the Pays tab.
    const pays = probe
      .root()
      .find((node) => node.type === 'button' && node.props['data-tab'] === 'pays');
    act(() => pays.props.onClick());
    expect(buttonsNamed('ogre hide')).toHaveLength(1);
    buttonsNamed('club')[0]!.props.onClick({ currentTarget: 'anchor' });
    expect(onName).toHaveBeenCalledWith('club', 'anchor');
  });
});

describe('the spell an item casts, in its Effects row', () => {
  it('opens as a spell, since the item has the same name', () => {
    const onName = vi.fn();
    probe.render(
      createElement(ReferenceDetail, {
        entry: {
          kind: 'item',
          name: 'golden vial',
          // `CastsSp` (43) and the spell's row id.
          item: { id: 880, name: 'golden vial', abilities: [[43, 771]] },
          rarity: null,
          seen: [],
          beside: null,
          blocked: null
        },
        level: 10,
        referred: { spell: { 771: 'golden vial' }, mob: {}, item: {} },
        onName
      })
    );
    buttonsNamed('golden vial')[0]!.props.onClick({ currentTarget: 'anchor' });
    expect(onName).toHaveBeenCalledWith('golden vial', 'anchor', 'spell');
  });
});

describe('a lair in the room quick view', () => {
  it('opens the monster it spawns', async () => {
    // The panel listens on, and portals into, the document; the mock above draws it in place.
    const listens = { addEventListener: () => undefined, removeEventListener: () => undefined };
    vi.stubGlobal('document', { body: {}, ...listens });
    vi.stubGlobal('window', { ...listens, innerWidth: 1000, innerHeight: 800 });
    try {
      const inspect = vi.fn();
      const lair = { max: 2, mobs: [{ ...ogre, row: { id: 7 } }] } as unknown as WorldLair;
      const brief = { id: '1/2', name: 'Den', exits: [], lair } as unknown as RoomBrief;
      probe.render(
        createElement(RoomQuickView, {
          asked: {
            room: '1/2',
            anchor: { box: { left: 0, top: 0, right: 1, bottom: 1 }, within: {} as HTMLElement },
            settled: true,
            act: null,
            also: []
          },
          load: () => Promise.resolve(brief),
          standing: { alignment: null } as never,
          onDismiss: () => undefined,
          onPointerEnter: () => undefined,
          onPointerLeave: () => undefined,
          inspect
        })
      );
      // The brief lands on a later turn; the monster's button is the sign it did.
      await vi.waitFor(() => expect(buttonsNamed('ogre')).toHaveLength(1));
      buttonsNamed('ogre')[0]!.props.onClick({ currentTarget: 'anchor' });
      expect(inspect).toHaveBeenCalledWith('ogre', 'anchor');
      // Put down while the stubs stand: its effects clean up against them.
      probe.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the game view’s target card', () => {
  it('opens the monster being fought', () => {
    const inspect = vi.fn();
    const character: CharacterState = {
      ...EMPTY_CHARACTER,
      combat: { ...EMPTY_CHARACTER.combat, target: 'ogre' }
    };
    probe.render(createElement(TargetCard, { character, target: 'ogre', inspect }));
    buttonsNamed('ogre')[0]!.props.onClick({ currentTarget: 'anchor' });
    expect(inspect).toHaveBeenCalledWith('ogre', 'anchor');
  });
});
