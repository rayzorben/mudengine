import { describe, expect, it } from 'vitest';

import { AutoRank, rankCommand } from '../AutoRank';
import type { Intent, Offered } from '../CommandQueue';
import type { BlockType } from '../../../shared/blocks';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import type { PartyRankChoice } from '../../../shared/partyRank';
import {
  EMPTY_CHARACTER,
  NO_AFFLICTIONS,
  type CharacterState,
  type PartyMember
} from '../../../shared/character';

const member = (name: string, rank: PartyMember['rank'], invited = false): PartyMember => ({
  name,
  className: null,
  health: 100,
  mana: null,
  pool: null,
  rank,
  activity: null,
  invited,
  vitals: null,
  sheet: null,
  afflictions: NO_AFFLICTIONS
});

function state(rows: PartyMember[]): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return { ...base, phase: 'in-game', name: 'Vaelor', party: { ...base.party, members: rows } };
}

const joined = (own: PartyMember['rank']) =>
  state([member('Baby', 'front'), member('Vaelor', own)]);

const configured = (rank: PartyRankChoice): AutomationConfig => ({
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  party: { ...DEFAULT_CONFIG.automation.party, rank }
});

function rig(wanted: PartyRankChoice, answer: Offered = 'queued') {
  const offered: Intent[] = [];
  const notices: string[] = [];
  let reply: Offered = answer;
  const rank = new AutoRank(
    configured(wanted),
    {
      offer: (intent) => {
        offered.push(intent);
        return reply;
      }
    },
    { notice: (message) => notices.push(message) }
  );
  const commands = (): string[] => offered.map((intent) => intent.command);
  /** The queue writes the last command taken. */
  const send = (): void => offered.at(-1)?.onSent?.();
  return { rank, offered, commands, notices, send, answer: (next: Offered) => (reply = next) };
}

/** One line off the wire, as `AutoRank.onBlock` reads it. */
const line = (type: BlockType, groups: Record<string, string> = {}) => ({ type, groups });
const prompt = line('status-line');
/** `You have moved to the back ranks of your group.`, which names nobody (captures/112:51). */
const moved = line('party-rank-changed', { rank: 'back' });

describe('AutoRank', () => {
  it('names the server commands', () => {
    expect(rankCommand('front')).toBe('frontrank');
    expect(rankCommand('mid')).toBe('midrank');
    expect(rankCommand('back')).toBe('backrank');
  });

  it('sends backrank once when the own row says mid', () => {
    const { rank, offered } = rig('back');
    rank.onCharacter(joined('mid'));
    rank.onCharacter(joined('mid'));
    expect(offered.map((intent) => intent.command)).toEqual(['backrank']);
    expect(offered[0]?.decision).toBe('party-rank');
  });

  it('sends midrank for mid, and nothing for none, whatever the row says', () => {
    const mid = rig('mid');
    mid.rank.onCharacter(joined('front'));
    expect(mid.commands()).toEqual(['midrank']);
    const none = rig('none');
    none.rank.onCharacter(joined('front'));
    expect(none.offered).toEqual([]);
  });

  it('stands in a rank chosen while in the party', () => {
    const { rank, commands } = rig('none');
    rank.onCharacter(joined('front'));
    rank.configure(configured('back'));
    rank.onCharacter(joined('front'));
    // Another setting saved changes nothing: the join's one command is spent.
    rank.configure(configured('back'));
    rank.onCharacter(joined('front'));
    expect(commands()).toEqual(['backrank']);
  });

  it('sends midrank when backrank is answered without the move', () => {
    const { rank, commands, notices, send } = rig('back');
    rank.onCharacter(joined('front'));
    send();
    // The prompts of commands sent before it answer those, not this.
    rank.onBlock(prompt, 'par');
    rank.onBlock(prompt, null);
    rank.onCharacter(joined('front'));
    expect(notices).toEqual([]);
    // Its echo, a line that is not the move, the prompt that ends it, and the next prompt.
    rank.onBlock(line('unknown'), 'backrank');
    rank.onBlock(prompt, 'backrank');
    expect(notices).toEqual([]);
    rank.onBlock(prompt, null);
    expect(notices).toHaveLength(1);
    rank.onCharacter(joined('front'));
    rank.onCharacter(joined('front'));
    rank.onBlock(prompt, 'midrank');
    rank.onBlock(prompt, null);
    expect(commands()).toEqual(['backrank', 'midrank']);
    expect(notices).toHaveLength(1);
  });

  it('sends nothing more when the move is read, or when the mid rank is already held', () => {
    const taken = rig('back');
    taken.rank.onCharacter(joined('front'));
    taken.send();
    taken.rank.onBlock(moved, 'backrank');
    taken.rank.onBlock(prompt, 'backrank');
    taken.rank.onBlock(prompt, null);
    taken.rank.onCharacter(joined('back'));
    expect(taken.notices).toEqual([]);
    expect(taken.commands()).toEqual(['backrank']);

    const full = rig('back');
    full.rank.onCharacter(joined('mid'));
    full.send();
    full.rank.onBlock(prompt, 'backrank');
    full.rank.onBlock(line('command-echo'), null);
    expect(full.notices).toHaveLength(1);
    full.rank.onCharacter(joined('mid'));
    expect(full.commands()).toEqual(['backrank']);
  });

  it("reads a member's move as theirs", () => {
    const { rank, notices, send } = rig('back');
    rank.onCharacter(joined('front'));
    send();
    rank.onBlock(line('party-rank-changed', { player: 'Baby', rank: 'back' }), 'backrank');
    rank.onBlock(prompt, 'backrank');
    rank.onBlock(prompt, null);
    expect(notices).toHaveLength(1);
  });

  it('waits while its own rank is unknown, then sends', () => {
    const { rank, offered } = rig('front');
    rank.onCharacter(joined(null));
    expect(offered).toEqual([]);
    rank.onCharacter(joined('mid'));
    expect(offered.map((intent) => intent.command)).toEqual(['frontrank']);
  });

  it('sends nothing when the row already holds the rank', () => {
    const { rank, offered } = rig('back');
    rank.onCharacter(joined('back'));
    rank.onCharacter(joined('mid'));
    expect(offered).toEqual([]);
  });

  it('sends nothing for an invitation still out, and again after a new join', () => {
    const { rank, offered } = rig('back');
    rank.onCharacter(state([member('Baby', 'front'), member('Vaelor', 'mid', true)]));
    expect(offered).toEqual([]);
    rank.onCharacter(joined('mid'));
    rank.onCharacter(state([]));
    rank.onCharacter(joined('mid'));
    expect(offered.map((intent) => intent.command)).toEqual(['backrank', 'backrank']);
  });

  it('does not spend the join on a refusal, and says it once', () => {
    const { rank, offered, notices, answer } = rig('back', 'switched-off');
    rank.onCharacter(joined('mid'));
    rank.onCharacter(joined('mid'));
    expect(offered).toHaveLength(2);
    expect(notices).toHaveLength(1);
    answer('queued');
    rank.onCharacter(joined('mid'));
    rank.onCharacter(joined('mid'));
    expect(offered).toHaveLength(3);
  });
});
