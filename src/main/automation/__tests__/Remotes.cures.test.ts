/*
 * Issue 22: MegaMUD's requests for a cure, `@held`, `@blind` and `@diseased`,
 * spoken by an afflicted party member and answered by any member who can cast
 * the cure (`idh_remotecontrol.htm`; `Saladin says "@blind"`, captures/120).
 */
import { describe, expect, it, vi } from 'vitest';
import { Remotes } from '../Remotes';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  partyMember,
  type Afflictions,
  type CharacterState
} from '../../../shared/character';
import type { MemberWord } from '../../../shared/remotes';
import type { WorldSpell } from '../../../shared/world';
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

  /*
   * Soul led on OmniverseBBS, 2026-12-29: `@wait (poisoned)` goes to a leader
   * alone, so a poisoned leader said nothing with a cleric beside him.
   */
  it('says @poisoned leading a party or following in one', () => {
    const leading = inParty(afflicted('poisoned'), 'seen', 'Rayzor');
    peers.onCharacter(leading);
    drain();
    expect(sent).toEqual(['.@poisoned']);
    vi.advanceTimersByTime(tuning().remotes.cureAskAgainMs);
    sent.length = 0;
    peers.onCharacter({ ...leading, party: { ...leading.party, following: 'Rayzor' } });
    drain();
    expect(sent).toContain('.@poisoned');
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

/*
 * GitHub #28: the captain of the guard's darkness hits (443) is `Illu` -999
 * with no `BlindUser`, and `An unnatural darkness surrounds you!` could also
 * be infernal darkness or nightfall, neither with 107. Cadderly's cure
 * blindness (`DispellMagic` 107) left it up, and Alanon said `@blind` every
 * 15 s until it wore off. Blind globe (1033) carries 107.
 */
describe('asking for a blindness cure the realm says cannot end it', () => {
  const ROWS: Record<string, WorldSpell> = {
    'darkness hits': { id: 443, name: 'darkness hits', abilities: [[13, -999]] },
    'infernal darkness': { id: 1102, name: 'infernal darkness', abilities: [[13, -9999]] },
    nightfall: { id: 5114, name: 'nightfall', abilities: [[13, -500]] },
    'blind globe': { id: 1033, name: 'blind globe', abilities: [[107, 0]] }
  };
  const under = (spell: string, ...candidates: string[]): CharacterState => ({
    ...inParty(afflicted('blind'), 'seen', 'Cadderly'),
    buffs: [{ spell, by: null, appliedAt: 0, ...(candidates.length > 0 ? { candidates } : {}) }]
  });
  const clear = (): CharacterState => inParty(afflicted(), 'seen', 'Cadderly');
  let said: string[] = [];
  const asker = (): Remotes => {
    said = [];
    return new Remotes(config, queue, {
      notice: (message) => said.push(message),
      realmSpell: (name) => ROWS[name.toLowerCase()] ?? null
    });
  };
  const again = (): number => tuning().remotes.cureAskAgainMs;

  it('asks while it lasts where the cure ends what blinds', () => {
    const party = asker();
    party.onCharacter(under('blind globe'));
    drain();
    vi.advanceTimersByTime(again());
    party.onCharacter(under('blind globe'));
    drain();
    expect(sent).toEqual(['.@blind', '.@blind']);
    expect(said).toEqual([]);
  });

  it('never asks under darkness hits, and says so once an onset', () => {
    const party = asker();
    // Positive control: the same party asks for a blindness the cure ends.
    party.onCharacter(under('blind globe'));
    drain();
    expect(sent).toEqual(['.@blind']);
    party.onCharacter(clear());
    vi.advanceTimersByTime(again());
    const dark = under('darkness hits', 'infernal darkness', 'nightfall');
    party.onCharacter(dark);
    drain();
    vi.advanceTimersByTime(again());
    party.onCharacter(dark);
    drain();
    expect(sent).toEqual(['.@blind']);
    expect(said).toEqual([t('automation.remotes.notAskingBlind', { effects: 'darkness hits' })]);
  });

  it('asks once an onset where the sentence could be a spell the cure ends', () => {
    const party = asker();
    const either = under('darkness hits', 'blind globe');
    party.onCharacter(either);
    drain();
    for (let retry = 0; retry < 2; retry += 1) {
      vi.advanceTimersByTime(again());
      party.onCharacter(either);
      drain();
    }
    expect(sent).toEqual(['.@blind']);
    expect(said).toEqual([
      t('automation.remotes.notAskingBlindAgain', { effects: 'darkness hits' })
    ]);
    // A new onset is asked again.
    party.onCharacter(clear());
    party.onCharacter(either);
    drain();
    expect(sent).toEqual(['.@blind', '.@blind']);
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
