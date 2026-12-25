import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EMPTY_CHARACTER, partyMember, type CharacterState } from '@shared/character';
import { DEFAULT_CONFIG } from '@shared/config';
import { NO_PARTY_HOLD, type PartyHold } from '@shared/partyHold';
import { NO_PLAYERS } from '@shared/players';
import PartyCard from '../PartyCard';
import { mount } from '../../hooks/__tests__/mount';
import { t } from '../../lib/i18n';
import { partyRows, partyShown } from '../../lib/partyRows';

const probe = mount();
afterEach(() => probe.unmount());

const vitals = (hp: number, hpMax: number, mana: number, manaMax: number) => ({
  health: hp / hpMax,
  mana: mana / manaMax,
  vitals: { hp, hpMax, mana, manaMax }
});

const festus = (following: string | null = null): CharacterState => ({
  ...EMPTY_CHARACTER,
  name: 'Festus',
  party: {
    ...EMPTY_CHARACTER.party,
    following,
    members: [
      partyMember('Cretin', { rank: 'back', ...vitals(360, 387, 332, 461) }),
      partyMember('Zimmer', { rank: 'mid', ...vitals(1149, 1185, 49, 196) }),
      partyMember('Festus', { rank: 'front', ...vitals(742, 803, 134, 146) })
    ]
  }
});

/** Stopped for Cretin's mana and for Zooper, who hung up. */
const held = (over: Partial<PartyHold> = {}): PartyHold => ({
  ...NO_PARTY_HOLD,
  stoppedAt: Date.now(),
  waiting: [
    {
      who: 'Cretin',
      why: 'low',
      said: null,
      hungUp: true,
      at: Date.now(),
      until: { hp: null, mana: 0.9 }
    },
    {
      who: 'Zooper',
      why: 'away',
      said: null,
      hungUp: true,
      at: Date.now(),
      until: { hp: null, mana: null }
    }
  ],
  away: ['Zooper'],
  ...over
});

const draw = (character: CharacterState, hold: PartyHold) => {
  const removal = { remove: vi.fn(), undo: vi.fn() };
  probe.render(
    createElement(PartyCard, {
      character,
      hold,
      players: NO_PLAYERS,
      removal,
      thresholds: DEFAULT_CONFIG.ui.vitals
    })
  );
  return removal;
};

const byClass = (name: string) =>
  probe.root().findAll((node) => typeof node.type === 'string' && node.props.className === name);

describe('the Party card', () => {
  it('lists the formation front to back, then those no party list has', () => {
    const rows = partyRows(festus().party.members, held(), 'festus');
    expect(rows.map((row) => `${row.standing} ${row.kind}`)).toEqual([
      'front member',
      'mid member',
      'back member',
      'unranked away'
    ]);
  });

  it('says why each member is waited on, and marks where a bar’s wait ends', () => {
    draw(festus(), held());
    expect(byClass('party-why').map((node) => node.children.join(''))).toEqual([
      t('cards.party.wait.mana', { percent: 90 }),
      t('cards.party.wait.hungUp')
    ]);
    expect(byClass('party-until').map((node) => node.props.style)).toEqual([{ left: '90%' }]);
    expect(byClass('chip party-waiting')[0]?.children.join('')).toBe(
      t('cards.party.badge.waiting', { count: 2 })
    );
  });

  it('puts the button on every row but its own, and names whom it removes', () => {
    const removal = draw(festus(), held());
    const buttons = byClass('party-remove');
    expect(buttons.map((node) => node.props['aria-label'])).toEqual([
      t('cards.party.remove', { who: 'Zimmer' }),
      t('cards.party.remove', { who: 'Cretin' }),
      t('cards.party.forget', { who: 'Zooper' })
    ]);
    (buttons[1]!.props.onClick as () => void)();
    expect(removal.remove).toHaveBeenCalledWith('Cretin');
  });

  it('has no button while following: only the leader can remove anybody', () => {
    draw(festus('Zimmer'), NO_PARTY_HOLD);
    expect(byClass('party-meter hp')).toHaveLength(3);
    expect(byClass('party-remove')).toHaveLength(0);
  });

  it('keeps a removed member’s row, with the way back, until main drops it', () => {
    const removed = {
      who: 'Zimmer',
      how: 'uninvited',
      rank: 'mid',
      invited: false,
      index: 1
    } as const;
    const hold = { ...NO_PARTY_HOLD, removed: [removed] };
    const rows = partyRows(festus().party.members, hold, 'festus');
    expect(rows.map((row) => row.kind)).toEqual(['member', 'removed', 'member']);
    const removal = draw(festus(), hold);
    (byClass('party-undo')[0]!.props.onClick as () => void)();
    expect(removal.undo).toHaveBeenCalledWith('Zimmer');
  });

  it('stays while the last member removed can be taken back', () => {
    const removed = [
      { who: 'Zimmer', how: 'uninvited', rank: 'mid', invited: false, index: 1 }
    ] as const;
    expect(partyShown(EMPTY_CHARACTER, NO_PARTY_HOLD)).toBe(false);
    expect(partyShown(EMPTY_CHARACTER, { ...NO_PARTY_HOLD, removed })).toBe(true);
  });
});
