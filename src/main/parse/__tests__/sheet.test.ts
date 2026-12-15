import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { Block } from '../../../shared/blocks';
import { NO_BELONGINGS } from '../../../shared/belongings';
import { CharacterTracker } from '../CharacterTracker';
import { died, levelled, statSheet, StatusLine } from '../sheet';
import { blockOf } from '../../../shared/__tests__/blocks';

/*
 * The sheet's memories and when they are let go of. `StatusLine` asks `pro`
 * once per report, and the tracker hands the forgetting down — `reset` for a
 * new connection, `leaveRealm` for a closed socket — to the two owners it
 * composes. A replay of a whole session cannot see either: it never resets
 * in the middle, and a flag asked for twice reads the same as once.
 */

const T = 1_700_000_000_000;
const TEMPLATE = '[HP=%h/%H]:';
const prompt = (text: string, at: number): Block => blockOf('status-line', text, {}, at);

describe('the status line’s one ask per report', () => {
  it('arms once for a prompt the reported template refuses, and again after the next report', () => {
    const line = new StatusLine();
    const fresh = structuredClone(EMPTY_CHARACTER);
    let s = line.reported(fresh, TEMPLATE) ?? fresh;
    s = line.prompt(s, prompt('[HP=10/20]:', T)) ?? s;
    expect(line.takeStatlineRequest()).toBe(false);
    s = line.prompt(s, prompt('[HP=10/MA=5]:', T + 1)) ?? s;
    expect(s.vitals.hp).toBe(10);
    expect(line.takeStatlineRequest()).toBe(true);
    s = line.prompt(s, prompt('[HP=10/MA=5]:', T + 2)) ?? s;
    expect(line.takeStatlineRequest()).toBe(false);
    s = line.reported(s, '[HP=%h/%H ]:') ?? s;
    line.prompt(s, prompt('[HP=10/MA=5]:', T + 3));
    expect(line.takeStatlineRequest()).toBe(true);
  });

  it('does not re-arm on the same report twice, or `pro` would be asked in a loop', () => {
    const line = new StatusLine();
    const fresh = structuredClone(EMPTY_CHARACTER);
    const s = line.reported(fresh, TEMPLATE) ?? fresh;
    line.prompt(s, prompt('[HP=10/MA=5]:', T));
    expect(line.takeStatlineRequest()).toBe(true);
    expect(line.reported(s, TEMPLATE)).toBeNull();
    line.prompt(s, prompt('[HP=10/MA=5]:', T + 1));
    expect(line.takeStatlineRequest()).toBe(false);
  });
});

/*
 * Every prompt states the vitals, the experience and the purse, and each was a
 * new object for it: 97 to 99% of them saying what the last said (Festus,
 * 2026-12-14), so nothing kept by those parts was ever kept.
 */
describe('the parts of the state a prompt states again', () => {
  const said = (text: string): Block =>
    blockOf('status-line', text, { hp: '10', mana: '5', manaType: 'MA' }, T);

  it('are the objects they were where the prompt moves none of their figures', () => {
    const line = new StatusLine();
    const fresh = structuredClone(EMPTY_CHARACTER);
    const first = line.prompt(fresh, said('[HP=10/MA=5]:'))!;
    const again = line.prompt(first, { ...said('[HP=10/MA=5]:'), at: T + 1 })!;
    // Positive control: the prompt was read, and the state is a new one for it.
    expect(again).not.toBe(first);
    expect(again.lastStatusAt).toBe(T + 1);
    expect(again.vitals).toBe(first.vitals);
    expect(again.progress).toBe(first.progress);
    expect(again.inventory).toBe(first.inventory);
  });

  it('are new where a figure moved, and only the part it is in', () => {
    const line = new StatusLine();
    const fresh = structuredClone(EMPTY_CHARACTER);
    const first = line.prompt(fresh, said('[HP=10/MA=5]:'))!;
    const hurt = line.prompt(first, { ...said('[HP=9/MA=5]:'), at: T + 1 })!;
    expect(hurt.vitals).not.toBe(first.vitals);
    expect(hurt.vitals.hp).toBe(9);
    expect(hurt.progress).toBe(first.progress);
    expect(hurt.inventory).toBe(first.inventory);
  });
});

describe('which pool the status line states', () => {
  const kai = (): CharacterState => {
    const fresh = structuredClone(EMPTY_CHARACTER);
    return { ...fresh, vitals: { ...fresh.vitals, manaType: 'KAI' } };
  };

  it('takes the template’s `MA=` as the player’s text, not the pool', () => {
    const line = new StatusLine();
    const s = line.reported(kai(), '[HP=%h/%H,MA=%m/%M]:') ?? kai();
    const read = line.prompt(
      s,
      blockOf('status-line', '[HP=287/287,MA=12/29]:', { manaType: 'MA' }, T)
    );
    expect(read?.vitals.mana).toBe(12);
    expect(read?.vitals.manaType).toBe('KAI');
  });

  it('keeps the sheet’s kai under the template before `pro` has reported it', () => {
    const line = new StatusLine();
    const read = line.prompt(
      kai(),
      blockOf('status-line', '[HP=287/287,MA=12/29]:', { manaType: 'MA' }, T)
    );
    expect(read?.statline.exact).toBeNull();
    expect(read?.vitals.manaType).toBe('KAI');
  });

  it('reads the pool off the class default line', () => {
    const line = new StatusLine();
    const s = structuredClone(EMPTY_CHARACTER);
    const read = line.prompt(s, blockOf('status-line', '[HP=287/KAI=29]:', { manaType: 'KAI' }, T));
    expect(read?.vitals.manaType).toBe('KAI');
  });
});

describe('what the tracker forgets, and when', () => {
  /** A tracker that wants an `st`: a line nothing read, shaped like an effect. */
  const wanting = (tracker: CharacterTracker): CharacterTracker => {
    tracker.apply(blockOf('unknown', 'Your skin tingles.', {}, T));
    return tracker;
  };
  /** A tracker whose prompt `pro` has reported, and read by it. */
  const reported = (): CharacterTracker => {
    const tracker = new CharacterTracker();
    tracker.apply(blockOf('user-statline', `Statusline: ${TEMPLATE}`, { statline: TEMPLATE }, T));
    return tracker;
  };

  it('asks for the sheet while nothing has been forgotten', () => {
    expect(wanting(new CharacterTracker()).takeSheetRequest()).toBe(true);
  });

  it('lets a half-learned ending go when the socket closes', () => {
    const tracker = wanting(new CharacterTracker());
    tracker.leaveRealm(T + 1);
    expect(tracker.takeSheetRequest()).toBe(false);
  });

  it('lets it go at a new connection', () => {
    const tracker = wanting(new CharacterTracker());
    tracker.reset();
    expect(tracker.takeSheetRequest()).toBe(false);
  });

  it('keeps the matcher `pro` built through a closed socket, and drops it at a new connection', () => {
    const tracker = reported();
    expect(tracker.readPrompt('[HP=10/20]:')?.exact).toBe(true);
    tracker.leaveRealm(T + 1);
    expect(tracker.readPrompt('[HP=10/20]:')?.exact).toBe(true);
    tracker.reset();
    expect(tracker.readPrompt('[HP=10/20]:')?.exact).toBeNull();
  });
});

/* 2026-10-06: the armour class kept through a death read a stripped character as dressed, and no gear was gone back for. */
describe('a death', () => {
  it('leaves what the gear gave unknown until the stats say it', () => {
    const dressed: CharacterState = {
      ...EMPTY_CHARACTER,
      progress: { ...EMPTY_CHARACTER.progress, armourClass: 12, damageResist: 3, magicRes: 40 }
    };
    const after = died(dressed, T, null);
    expect(after.progress.armourClass).toBeNull();
    expect(after.progress.damageResist).toBeNull();
    expect(after.progress.magicRes).toBeNull();
  });

  /* 2026-10-19: the monster that killed Soul read as beside him in the temple. */
  it('leaves nobody in the room until the temple says who is there', () => {
    const killed: CharacterState = {
      ...EMPTY_CHARACTER,
      room: {
        ...EMPTY_CHARACTER.room,
        name: 'Darkwood Forest',
        occupants: [
          {
            name: 'orc',
            kind: 'mob',
            disposition: 'hostile',
            uncertain: false,
            costly: 'never',
            charmed: false,
            petrified: false,
            hidden: false,
            free: false
          }
        ]
      }
    };
    const after = died(killed, T, null);
    expect(after.room.occupants).toEqual([]);
    expect(after.room.name).toBe('Darkwood Forest');
  });
});

/*
 * 2026-10-10: Rayzor trained 10 to 11 by hand with `Exp needed for next
 * level: 0` read at level 10, the 0 was kept at 11, and the errand walked off
 * to the High Level Trainer for a level 12 not yet earned.
 */
describe('a new level', () => {
  const at10: CharacterState = {
    ...EMPTY_CHARACTER,
    progress: {
      ...EMPTY_CHARACTER.progress,
      level: 10,
      exp: 902_963,
      expNeeded: 0,
      expTable: {
        rows: [
          { level: 11, experience: 757_354, source: 'realm' },
          { level: 12, experience: 1_136_031, source: 'realm' }
        ]
      }
    }
  };

  it('says what the realm’s table prices for the next one', () => {
    expect(levelled(at10, '11')?.progress.expNeeded).toBe(233_068);
  });

  it('leaves what is needed unknown where only a derived row prices it', () => {
    const derived: CharacterState = {
      ...at10,
      progress: {
        ...at10.progress,
        expTable: { rows: [{ level: 12, experience: 1_136_031, source: 'database' }] }
      }
    };
    expect(levelled(derived, '11')?.progress.expNeeded).toBeNull();
  });

  it('leaves what is needed unknown where no row prices the next level', () => {
    const bare: CharacterState = { ...at10, progress: { ...at10.progress, expTable: null } };
    expect(levelled(bare, '11')?.progress.expNeeded).toBeNull();
  });

  it('reads the sheet’s level the same way', () => {
    expect(statSheet(at10, { level: '11' }, NO_BELONGINGS).progress.expNeeded).toBe(233_068);
    expect(statSheet(at10, { level: '10' }, NO_BELONGINGS).progress.expNeeded).toBe(0);
  });
});
