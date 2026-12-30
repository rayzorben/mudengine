/*
 * A cure for what the room shows landing on a party member (OmniverseBBS and
 * Paradigm, OCI logs, 2026-12-29), read through the real classifier, message
 * table and realm rows.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Classifier } from '../../parse/Classifier';
import { worldOf } from '../../world/__tests__/realmFile';
import { tuning } from '../../app/tuning';
import { CommandQueue } from '../CommandQueue';
import { PartyCures } from '../PartyCures';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  partyActivity,
  partyMember,
  type CharacterState
} from '../../../shared/character';
import { MessageBook, parseMessagesCsv } from '../../../shared/messages';

const messages = MessageBook.fromRows(
  parseMessagesCsv(fs.readFileSync(path.resolve('resources/world/messages.csv'), 'utf8'))
);
const world = worldOf([], {
  v: 43,
  spells: [
    { id: 318, n: 'knockdown', tg: 8, dur: 2, ab: [[74, 0]] },
    { id: 905, n: 'poison darts', tg: 8, dur: 60, ab: [[19, 0]] },
    { id: 19, n: 'cure poison', tg: 2, ab: [[20, 0]] }
  ]
});
const config: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  onPartyChange: 'party',
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 },
  spells: {
    ...DEFAULT_CONFIG.automation.spells,
    minMana: 0,
    healParty: true,
    cures: {
      ...DEFAULT_CONFIG.automation.spells.cures,
      poison: 'cure poison',
      freedom: 'cure paralysis'
    }
  }
};

let sent: string[];
let queue: CommandQueue;
let cures: PartyCures;
beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  queue = new CommandQueue(config, { send: (command) => sent.push(command) });
  cures = new PartyCures(config.spells, true, {
    queue,
    realmSpell: (name) => world.spellNamed(name),
    realm: () => world,
    settings: () => config
  });
});
afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

/** Rayzor in a room with Soul, whose party list row prints `flag`. */
function withSoul(flag: string | null = null): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    name: 'Rayzor',
    phase: 'in-game',
    vitals: { ...base.vitals, mana: 50, manaMax: 50 },
    room: {
      ...base.room,
      occupants: [{ name: 'Soul', kind: 'player' } as never]
    },
    party: {
      ...base.party,
      members: [
        partyMember('Soul', { activity: flag === null ? null : partyActivity(flag) }),
        partyMember('Rayzor', {})
      ]
    }
  };
}

function hears(text: string, state: CharacterState): void {
  const classifier = new Classifier(
    { present: () => ['Soul'], mob: () => undefined },
    () => null,
    undefined,
    undefined,
    (line) => messages.match(line)
  );
  const line = { seq: 1, at: Date.now(), text, plain: text, terminator: 'newline' as const };
  cures.onBlock(classifier.classify(line).block, state);
  cures.onCharacter(state);
}

const DARTS = 'A volley of blow darts sink into Soul!';

describe('a spell seen landing on a party member', () => {
  it('asks for the party list on the darts, and cures the P it prints', () => {
    hears(DARTS, withSoul());
    expect(sent).toEqual(['party']);
    cures.onCharacter(withSoul('P'));
    expect(sent).toEqual(['party', 'cure poison Soul']);
  });

  it('asks nothing for a member already listed P, or for somebody outside the party', () => {
    hears('A volley of blow darts sink into Brakkle!', withSoul());
    expect(sent).toEqual([]);
    hears(DARTS, withSoul('P'));
    expect(sent).toEqual(['cure poison Soul']);
  });

  // Rayzor on OmniverseBBS, 00:00:13 and 00:00:28: the second cure found no poison.
  it('casts once on a P its cure has landed on, and again when the list prints it anew', () => {
    const listed = withSoul('P');
    cures.onCharacter(listed);
    // Soul's word, sent before the cure reached him.
    cures.memberSaid('Soul', 'poisoned', null);
    hears('You cast cure poison on Soul!', listed);
    vi.advanceTimersByTime(tuning().spells.partyCureRetryMs * 2);
    cures.onCharacter(listed);
    expect(sent).toEqual(['cure poison Soul']);
    // Positive control: a new party list, still P.
    const again = withSoul('P');
    cures.onCharacter(again);
    expect(sent).toHaveLength(2);
    // A poison no cure ends backs off, however often the list is printed.
    hears('You cast cure poison on Soul!', again);
    vi.advanceTimersByTime(tuning().spells.partyCureRetryMs);
    cures.onCharacter(withSoul('P'));
    expect(sent).toHaveLength(2);
  });

  // Paradigm, 22:31:14: the line, the cast and the member's @held in one second.
  it('frees a held member once for the line and the @held that comes with it', () => {
    const state = withSoul();
    hears('Soul is knocked flat!', state);
    expect(sent).toEqual(['cure paralysis Soul']);
    cures.memberSaid('Soul', 'held', null);
    vi.advanceTimersByTime(tuning().spells.partyCureRetryMs);
    cures.onCharacter(state);
    expect(sent).toHaveLength(1);
    // Positive control: still held, they ask again.
    cures.memberSaid('Soul', 'held', null);
    cures.onCharacter(state);
    expect(sent).toHaveLength(2);
  });
});
