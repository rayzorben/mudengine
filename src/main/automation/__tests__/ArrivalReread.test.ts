import { describe, expect, it } from 'vitest';

import { ArrivalReread } from '../ArrivalReread';
import { domainOf, type Block, type BlockType } from '../../../shared/blocks';
import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';
import { REREAD_ROOM } from '../../../shared/commands';
import type { Intent } from '../CommandQueue';

const block = (type: BlockType, groups: Record<string, string>, text: string): Block => ({
  seq: 1,
  at: 1_700_000_000_000,
  type,
  domain: domainOf(type),
  groups,
  text,
  terminator: 'newline',
  confidence: 0.8
});

// The user's log, 2026-12-08.
const rubicant = block(
  'mob-arrives-room',
  { line: 'fat rubicant walks', direction: 'south' },
  'A fat rubicant walks in from the south!'
);
const brakkle = block(
  'player-arrives-room',
  { player: 'Brakkle', direction: 'south' },
  'Brakkle walks into the room from the south.'
);

const standing = (arrival: number): CharacterState => ({
  ...structuredClone(EMPTY_CHARACTER),
  phase: 'in-game',
  room: { ...structuredClone(EMPTY_CHARACTER.room), arrival }
});

function reread(): { module: ArrivalReread; sent: Intent[] } {
  const sent: Intent[] = [];
  const module = new ArrivalReread({ enqueue: (intent) => sent.push(intent) > 0 });
  return { module, sent };
}

describe('something walking into the room', () => {
  it('reprints the room with a bare Enter, above walking', () => {
    const { module, sent } = reread();
    module.onCharacter(standing(1));
    module.onBlock(rubicant);
    expect(sent.map((intent) => intent.command)).toEqual([REREAD_ROOM]);
    expect(sent[0]?.priority).toBe('look');
  });

  it('reprints it for a player too', () => {
    const { module, sent } = reread();
    module.onCharacter(standing(1));
    module.onBlock(brakkle);
    expect(sent).toHaveLength(1);
  });

  it('proposes every arrival under one key, so a burst is one Enter', () => {
    const { module, sent } = reread();
    module.onCharacter(standing(1));
    module.onBlock(rubicant);
    module.onBlock(brakkle);
    expect(new Set(sent.map((intent) => intent.coalesceKey)).size).toBe(1);
  });

  it('asks nothing for the party walking in behind its leader', () => {
    const { module, sent } = reread();
    const party = standing(1);
    module.onCharacter({ ...party, party: { ...party.party, members: [partyMember('Brakkle')] } });
    module.onBlock(brakkle);
    module.onCharacter({ ...party, party: { ...party.party, following: 'Brakkle' } });
    module.onBlock(brakkle);
    expect(sent).toEqual([]);
  });

  it('asks for someone only invited', () => {
    const { module, sent } = reread();
    const party = standing(1);
    module.onCharacter({
      ...party,
      party: { ...party.party, members: [partyMember('Brakkle', { invited: true })] }
    });
    module.onBlock(brakkle);
    expect(sent).toHaveLength(1);
  });

  it('asks nothing for any other line', () => {
    const { module, sent } = reread();
    module.onCharacter(standing(1));
    module.onBlock(block('player-leaves-room', { player: 'Brakkle' }, 'Brakkle left.'));
    expect(sent).toEqual([]);
  });

  it('asks nothing before a room is known', () => {
    const { module, sent } = reread();
    module.onBlock(rubicant);
    expect(sent).toEqual([]);
  });

  it('is no longer wanted once the character has moved on', () => {
    const { module, sent } = reread();
    module.onCharacter(standing(1));
    module.onBlock(rubicant);
    expect(sent[0]?.stillWanted?.()).toBe(true);
    module.onCharacter(standing(2));
    expect(sent[0]?.stillWanted?.()).toBe(false);
  });
});
