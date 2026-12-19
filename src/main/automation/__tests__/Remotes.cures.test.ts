/*
 * Issue 22: MegaMUD's requests for a cure, `@held`, `@blind` and `@diseased`,
 * spoken by an afflicted party member and answered by any member who can cast
 * the cure (`idh_remotecontrol.htm`; `Saladin says "@blind"`, captures/120).
 */
import { describe, expect, it, vi } from 'vitest';
import { Remotes } from '../Remotes';
import { tuning } from '../../app/tuning';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  partyMember,
  type Afflictions,
  type CharacterState
} from '../../../shared/character';
import type { MemberWord } from '../../../shared/remotes';
import { afflicted } from '../../../shared/__tests__/sharedSheets';
import { config, drain, peers, queue, said, sent, useRemotesHarness, who } from './Remotes.harness';

useRemotesHarness();

const row = (name: string) => partyMember(name, { health: 1 });
const inParty = (
  afflictions: Afflictions,
  stealth: CharacterState['stealth'] = 'seen',
  ...others: string[]
): CharacterState =>
  who({
    stealth,
    afflictions,
    vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100 },
    party: { ...EMPTY_CHARACTER.party, members: [row('Vaelor'), ...others.map(row)] }
  });

describe('asking the party for a cure', () => {
  it('says @blind, @diseased and @held in the room while each lasts', () => {
    // Positive control: nothing while nothing afflicts the character.
    peers.onCharacter(inParty(afflicted(), 'seen', 'Soul'));
    drain();
    expect(sent).toEqual([]);
    peers.onCharacter(inParty(afflicted('blind', 'diseased', 'held'), 'seen', 'Soul'));
    drain();
    expect(sent).toEqual(['.@held', '.@blind', '.@diseased']);
  });

  it('asks again after the interval while it lasts, however often it comes and goes', () => {
    const blind = inParty(afflicted('blind'), 'seen', 'Soul');
    const again = tuning().remotes.cureAskAgainMs;
    peers.onCharacter(blind);
    drain();
    peers.onCharacter(inParty(afflicted(), 'seen', 'Soul'));
    vi.advanceTimersByTime(again / 2);
    peers.onCharacter(blind);
    drain();
    expect(sent).toEqual(['.@blind']);
    vi.advanceTimersByTime(again / 2);
    peers.onCharacter(blind);
    drain();
    expect(sent).toEqual(['.@blind', '.@blind']);
  });

  // A healer casts once a word, so the next word is the retry.
  it('asks again no later than a party cure is retried', () => {
    expect(tuning().remotes.cureAskAgainMs).toBeLessThanOrEqual(tuning().spells.partyCureRetryMs);
  });

  it('telepaths each member instead of saying it unless known to be seen', () => {
    peers.onCharacter(inParty(afflicted('diseased'), 'sneaking', 'Soul', 'Yang'));
    drain();
    expect(sent).toEqual(['/Soul @diseased', '/Yang @diseased']);
  });

  it('does not ask outside a party or with automation off', () => {
    peers.onCharacter(inParty(afflicted('blind'), 'seen'));
    peers.configure({ ...config, enabled: false });
    peers.onCharacter(inParty(afflicted('blind'), 'seen', 'Soul'));
    drain();
    expect(sent).toEqual([]);
    // Positive control: in a party, with it on.
    peers.configure(config);
    peers.onCharacter(inParty(afflicted('blind'), 'seen', 'Soul'));
    drain();
    expect(sent).toEqual(['.@blind']);
  });

  it('drops an ask the condition ended before it could go out', () => {
    queue.noteTyping(true);
    peers.onCharacter(inParty(afflicted('blind'), 'seen', 'Soul'));
    peers.onCharacter(inParty(afflicted(), 'seen', 'Soul'));
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual([]);
  });
});

describe("hearing a member's @blind and @diseased", () => {
  it('hands the word to whoever cures, on the shipped grants, and answers nothing', () => {
    const words: string[] = [];
    const shipped: AutomationConfig = {
      ...config,
      remotes: { ...DEFAULT_CONFIG.automation.remotes, enabled: true }
    };
    const healer = new Remotes(shipped, queue, {
      memberWord: (from, word: MemberWord) => words.push(`${from}:${word}`)
    });
    const party = inParty(afflicted(), 'seen', 'Soul');
    healer.onBlock(said('conversation-local', 'Soul', '@blind'), party);
    healer.onBlock(said('conversation-telepath', 'Soul', '@diseased'), party);
    // Somebody outside the party is not granted it.
    healer.onBlock(said('conversation-local', 'Rend', '@blind'), party);
    drain();
    expect(words).toEqual(['Soul:blind', 'Soul:diseased']);
    expect(sent.filter((line) => line.startsWith('/'))).toEqual([]);
  });
});
