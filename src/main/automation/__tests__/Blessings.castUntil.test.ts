import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Blessings } from '../Blessings';
import { CommandQueue } from '../CommandQueue';
import { DEFAULT_CONFIG, type AutomationConfig, type SpellsConfig } from '../../../shared/config';
import type { BlessingConfig } from '../../../shared/blessings';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { WorldSpell } from '../../../shared/world';

/*
 * Cast Until (the user, 2026-12-11): Cretin's `mana flux` rolls `ManaRgn`
 * -89 to 179 at level 26 and rolled 71 on the one cast in the log (OCI,
 * 2026-12-12 03:22:31). A cast while the flux is up rolls again: five casts
 * from 05:15:14 read -84, 52, -22, 24 and 99 in the same day's log.
 */
const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

const flux: WorldSpell = {
  id: 406,
  name: 'mana flux',
  short: 'flux',
  mana: 20,
  duration: 70,
  abilities: [[145, 0]],
  power: [-115, 140],
  cap: 75,
  minGrowth: [1, 1],
  maxGrowth: [2, 3]
};

const row: BlessingConfig = {
  spell: 'mana flux',
  target: 'self',
  minMana: 0.6,
  prioritizeOverHeal: false,
  inCombat: false,
  whileResting: false,
  until: { ability: 145, atLeast: 100 }
};

const spells = (entry: BlessingConfig): SpellsConfig => ({
  ...DEFAULT_CONFIG.automation.spells,
  blessings: [entry]
});

function state(mana: number, over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Cretin',
    progress: { ...base.progress, level: 26 },
    vitals: { ...base.vitals, hp: 215, hpMax: 215, mana, manaMax: 270 },
    ...over
  };
}

/** The flux up since `appliedAt`, and the `abil` list read at `at` with the Spell effects at `rolled`. */
const up = (
  appliedAt: number,
  listed?: { at: number; rolled: number }
): Partial<CharacterState> => ({
  buffs: [{ spell: 'mana flux', by: null, appliedAt }],
  abilities:
    listed === undefined
      ? null
      : {
          sums: { 145: 90 + listed.rolled },
          spells: { 145: listed.rolled },
          complete: true,
          at: listed.at
        }
});

let sent: string[];
let said: string[];
let queue: CommandQueue;
let noAbil: boolean;
const build = (entry: BlessingConfig = row): Blessings =>
  new Blessings(spells(entry), true, queue, {
    onTheGround: () => false,
    realmSpell: (name) => (['flux', 'mana flux'].includes(name.toLowerCase()) ? flux : null),
    notice: (message) => said.push(message)
  });

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  said = [];
  noAbil = false;
  queue = new CommandQueue(automation, {
    send: (command) => sent.push(command),
    unavailable: (command) => noAbil && command.startsWith('abil')
  });
});
afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

describe('a bless row with Cast Until', () => {
  it('reads abil behind each cast and casts again until the roll is met', () => {
    const blessings = build();
    blessings.onCharacter(state(270));
    expect(sent).toEqual(['flux']);

    // The flux landed. Nothing read is newer than the cast, so the one ability
    // is asked at once, inside the casting pace, and nothing is cast.
    const landed = Date.now() + 500;
    vi.advanceTimersByTime(1000);
    blessings.onCharacter(state(250, up(landed)));
    expect(sent).toEqual(['flux', 'abil 145']);
    vi.advanceTimersByTime(26_000);
    expect(sent).toHaveLength(2);

    // 71 is short of 100: cast again though the flux is up, and the ability asked behind it.
    blessings.onCharacter(state(260, up(landed, { at: Date.now(), rolled: 71 })));
    expect(sent).toEqual(['flux', 'abil 145', 'flux']);
    expect(said.at(-1)).toContain('71');
    vi.advanceTimersByTime(1000);
    blessings.onCharacter(state(240, up(landed, { at: Date.now() - 2000, rolled: 71 })));
    expect(sent).toEqual(['flux', 'abil 145', 'flux', 'abil 145']);

    // The list read before the second cast still says 71 and is not its answer.
    vi.advanceTimersByTime(20_000);
    expect(sent).toHaveLength(4);

    // 131 is met: kept, and nothing more goes while it is up.
    blessings.onCharacter(state(250, up(landed, { at: Date.now(), rolled: 131 })));
    vi.advanceTimersByTime(20_000);
    expect(sent).toHaveLength(4);
    expect(said.at(-1)).toContain('Keeping it');
    blessings.dispose();
  });

  it("judges a cast by the ability's own spells row, and casts again inside the casting pace", () => {
    const blessings = build();
    blessings.onCharacter(state(270));
    const landed = Date.now() + 500;
    const listed = Date.now() - 60_000;
    vi.advanceTimersByTime(1000);
    // The whole list is a minute older than the cast and says 148: not this cast's roll.
    const old = up(landed, { at: listed, rolled: 148 });
    blessings.onCharacter(state(250, old));
    expect(sent).toEqual(['flux', 'abil 145']);

    // `spells:  ManaRegen(145)  -084` a second behind the cast, six seconds
    // inside `blessCooldownMs`: read as this cast's roll and cast again.
    vi.advanceTimersByTime(1000);
    const rows = (rolled: number): Partial<CharacterState> => ({
      ...old,
      abilities: {
        sums: { 145: 90 + rolled },
        spells: { 145: rolled },
        complete: true,
        at: listed,
        rowsAt: { 145: Date.now() }
      }
    });
    const short = rows(-84);
    blessings.onCharacter(state(250, short));
    expect(sent).toEqual(['flux', 'abil 145', 'flux']);
    expect(said.at(-1)).toContain('-84');

    // The same row is older than the second cast and says nothing of it.
    vi.advanceTimersByTime(1000);
    blessings.onCharacter(state(230, short));
    expect(sent).toEqual(['flux', 'abil 145', 'flux', 'abil 145']);
    vi.advanceTimersByTime(1000);
    blessings.onCharacter(state(230, rows(155)));
    vi.advanceTimersByTime(60_000);
    expect(sent).toHaveLength(4);
    expect(said.at(-1)).toContain('Keeping it');
    blessings.dispose();
  });

  it('asks the whole abil list once the one ability goes unanswered', () => {
    const blessings = build();
    blessings.onCharacter(state(270));
    const landed = Date.now() + 500;
    vi.advanceTimersByTime(1000);
    blessings.onCharacter(state(250, up(landed)));
    expect(sent).toEqual(['flux', 'abil 145']);

    // `blessRetryMs` on and nothing read: the realm did not answer the short form.
    vi.advanceTimersByTime(31_000);
    blessings.onCharacter(state(250, up(landed)));
    expect(sent).toEqual(['flux', 'abil 145', 'abil']);
    expect(said.at(-1)).toContain('whole abil list');

    // The list answers, short: the next cast is asked of the whole list too.
    vi.advanceTimersByTime(1000);
    blessings.onCharacter(state(250, up(landed, { at: Date.now(), rolled: 12 })));
    expect(sent.at(-1)).toBe('flux');
    vi.advanceTimersByTime(1000);
    blessings.onCharacter(state(230, up(landed, { at: Date.now() - 2000, rolled: 12 })));
    expect(sent.at(-1)).toBe('abil');
    blessings.dispose();
  });

  it('waits under the mana floor with a short roll, and says so once', () => {
    const blessings = build();
    const landed = Date.now();
    vi.advanceTimersByTime(1000);
    // 150 of 270 is under 60%.
    const short = state(150, up(landed, { at: Date.now(), rolled: 12 }));
    blessings.onCharacter(short);
    vi.advanceTimersByTime(20_000);
    expect(sent).toEqual([]);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('60%');

    blessings.onCharacter({ ...short, vitals: { ...short.vitals, mana: 200 } });
    expect(sent).toEqual(['flux']);
    blessings.dispose();
  });

  it('is not cast where it asks for more than the spell rolls at this level', () => {
    const blessings = build({ ...row, until: { ability: 145, atLeast: 200 } });
    blessings.onCharacter(state(270));
    vi.advanceTimersByTime(20_000);
    expect(sent).toEqual([]);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('179');
    blessings.dispose();
  });

  it('is cast once and kept on a realm with no abil', () => {
    noAbil = true;
    const blessings = build();
    blessings.onCharacter(state(270));
    const landed = Date.now() + 500;
    vi.advanceTimersByTime(1000);
    blessings.onCharacter(state(250, up(landed)));
    vi.advanceTimersByTime(60_000);
    expect(sent).toEqual(['flux']);
    expect(said).toHaveLength(1);
    blessings.dispose();
  });

  it('casts a row without Cast Until once, whatever the list says', () => {
    const { until: _until, ...plain } = row;
    const blessings = build(plain);
    blessings.onCharacter(state(270));
    const landed = Date.now() + 500;
    vi.advanceTimersByTime(1000);
    blessings.onCharacter(state(250, up(landed, { at: Date.now() + 1, rolled: -50 })));
    vi.advanceTimersByTime(20_000);
    expect(sent).toEqual(['flux']);
    blessings.dispose();
  });
});
