import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';
import { formatStats } from '../../../shared/remotes';
import { t } from '../../app/i18n';
import { SheetReports } from '../SheetReports';

/** Leading Rand, at `level` with a full sheet. */
const leading = (level: number, inParty = true): CharacterState => {
  const state = structuredClone(EMPTY_CHARACTER);
  state.name = 'Vaelor';
  state.progress = {
    ...state.progress,
    strength: 50,
    intellect: 40,
    willpower: 40,
    agility: 60,
    health: 50,
    charm: 30,
    level,
    traps: 40,
    picklocks: 35
  };
  state.party = {
    ...state.party,
    following: null,
    members: inParty ? [partyMember('Rand', { health: 1 })] : []
  };
  return state;
};

/* Todo 86: `@stats` sent on when the sheet changes, to a member who asked. */
describe('sending a changed sheet on', () => {
  const unit = (): { sheets: SheetReports; sent: string[]; notices: string[] } => {
    const sent: string[] = [];
    const notices: string[] = [];
    const sheets = new SheetReports(
      {
        enqueue: (intent) => {
          sent.push(intent.command);
          return true;
        }
      },
      (message) => notices.push(message)
    );
    return { sheets, sent, notices };
  };

  it('says so when a member still owed the sheet has left the party', () => {
    const { sheets, sent, notices } = unit();
    sheets.asked('Rand', null);
    sheets.onCharacter(leading(10, false));
    sheets.onCharacter(leading(10));
    expect(sent).toEqual([]);
    expect(notices).toEqual([t('automation.remotes.statsOwedDropped', { who: 'Rand' })]);
  });

  it('sends the new sheet once after a level, and nothing while it holds', () => {
    const { sheets, sent } = unit();
    sheets.asked('Rand', formatStats(leading(10).progress));
    sheets.onCharacter(leading(10));
    expect(sent).toEqual([]);
    sheets.onCharacter(leading(11));
    sheets.onCharacter(leading(11));
    expect(sent).toEqual([`/Rand ${formatStats(leading(11).progress)}`]);
  });

  /* The positive control is the test above: in the party, the same change is sent. */
  it('sends nothing to a member who left the party, and forgets them', () => {
    const { sheets, sent } = unit();
    sheets.asked('Rand', formatStats(leading(10).progress));
    sheets.onCharacter(leading(11, false));
    sheets.onCharacter(leading(12));
    expect(sent).toEqual([]);
  });
});
