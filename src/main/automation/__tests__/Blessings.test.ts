import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Blessings } from '../Blessings';
import { CastRound } from '../CastRound';
import { CommandQueue } from '../CommandQueue';
import { DEFAULT_CONFIG, type AutomationConfig, type SpellsConfig } from '../../../shared/config';
import { selfRow, type BlessingConfig, type SheetAsk } from '../../../shared/blessings';
import {
  EMPTY_CHARACTER,
  partyMember,
  type CharacterState,
  type RoomOccupant
} from '../../../shared/character';
import type { Block } from '../../../shared/blocks';
import { isPrinted, type DecisionKind } from '../../../shared/decisionSettings';
import type { WorldSpell } from '../../../shared/world';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

/** A character standing: the ground gate's answer when a test is not about it. */
const standing = { onTheGround: (): boolean => false };

const armour: BlessingConfig = {
  spell: 'protection',
  target: 'self',
  minMana: 0.3,
  prioritizeOverHeal: false,
  inCombat: true,
  whileResting: false
};

function spells(blessings: BlessingConfig[], notify = false): SpellsConfig {
  return {
    ...DEFAULT_CONFIG.automation.spells,
    blessings,
    notifyPartyOnWearOff: notify
  };
}

function state(over: Partial<CharacterState> = {}, vitals: Partial<CharacterState['vitals']> = {}) {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game' as const,
    name: 'Vaelor',
    vitals: { ...base.vitals, hp: 90, hpMax: 100, mana: 50, manaMax: 50, ...vitals },
    ...over
  };
}

const member = (name: string, invited = false) => partyMember(name, { health: 1, invited });

const party = (...names: string[]) => ({
  following: null,
  engaged: {},
  threatened: {},
  members: [member('Vaelor'), ...names.map((name) => member(name))]
});

function block(type: Block['type'], groups: Record<string, string>): Block {
  return { type, seq: 1, at: Date.now(), domain: 'game', groups } as unknown as Block;
}

let sent: string[];
/** The setting each sent command's decision files under, in send order. */
let kinds: (DecisionKind | undefined)[];
let queue: CommandQueue;
beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  kinds = [];
  queue = new CommandQueue(automation, {
    send: (command, intent) => {
      sent.push(command);
      kinds.push(intent.decision);
    }
  });
});
afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

describe('keeping a blessing up on this character', () => {
  it('casts on entering the realm, by name, and again when the wire says it wore off', () => {
    const blessings = new Blessings(spells([armour]), true, queue, standing);
    blessings.onCharacter(state());
    expect(sent).toEqual(['protection']);
    expect(kinds).toEqual(['bless']);

    // Confirmed on the wire: the buff is up, so nothing more goes out even
    // long past the proposal cooldown.
    const held = state({ buffs: [{ spell: 'protection', by: null, appliedAt: Date.now() }] });
    blessings.onCharacter(held);
    vi.advanceTimersByTime(30_000);
    expect(sent).toHaveLength(1);

    // The wear-off took it off the list; the very next state change recasts.
    blessings.onCharacter(state());
    expect(sent).toHaveLength(2);
    blessings.dispose();
  });

  /*
   * Yang and Rayzor on MajorBBS, 2027-01-01: holy armour and mageshield were
   * in the book and not on the list, and nothing cast them.
   */
  it('casts an armour spell of the book that is not listed, above its mana floor', () => {
    const shield: WorldSpell = {
      id: 132,
      name: 'mageshield',
      short: 'mshi',
      level: 9,
      mana: 10,
      duration: 60,
      targets: 1,
      power: [7, 7],
      abilities: [[2, 0]]
    };
    const known = (mana: number): CharacterState => {
      const base = state({}, { mana });
      return {
        ...base,
        progress: { ...base.progress, level: 40 },
        spellbook: [{ name: 'mageshield', short: 'mshi', level: 9, cost: 10 }]
      };
    };
    const realm = {
      ...standing,
      realmSpell: (name: string) => (name === 'mageshield' ? shield : null)
    };
    const blessings = new Blessings(spells([]), true, queue, realm);
    blessings.onCharacter(known(14));
    expect(sent).toEqual([]);
    blessings.onCharacter(known(15));
    expect(sent).toEqual(['mshi']);
    blessings.dispose();

    const off = new Blessings({ ...spells([]), armourSpells: false }, true, queue, realm);
    off.onCharacter(known(50));
    expect(sent).toEqual(['mshi']);
    off.dispose();

    // Beside a choice already made: its raised floor holds, and the switch still stops it.
    const source = {
      chosen: () => [],
      standing: () => [selfRow('mageshield', 0.6)],
      refresh: () => {},
      reset: () => {}
    };
    const auto = { ...spells([]), autoChooseBlessings: true };
    const chosen = new Blessings({ ...auto, armourSpells: false }, true, queue, {
      ...realm,
      source
    });
    chosen.onCharacter(known(50));
    expect(sent).toEqual(['mshi']);
    chosen.configure(auto, true);
    chosen.onCharacter(known(29));
    expect(sent).toEqual(['mshi']);
    chosen.onCharacter(known(30));
    expect(sent).toEqual(['mshi', 'mshi']);
    chosen.dispose();
  });

  /*
   * Festus, 2026-12-10: `grze` went into a stun, was held for the wear-off,
   * and was dropped on the fumble's own line because the round's cast was
   * spent. Its retry clock stayed spent, so nothing went for 30 seconds.
   */
  it('casts again once a stun that threw the cast away wears off', () => {
    let open = true;
    const castGate = { mayCast: () => open, noteCast: () => {}, noteFumbled: () => {} };
    const blessings = new Blessings(spells([armour]), true, queue, { ...standing, castGate });
    blessings.onCharacter(state());
    expect(sent).toEqual(['protection']);

    open = false;
    expect(queue.resendLast('protection', true)).toBe(true);
    // Held through the stun, and the clock's own proposals join it.
    vi.advanceTimersByTime(3000);
    expect(queue.snapshot.pending.map((intent) => intent.command)).toEqual(['protection']);
    // Released into a round already spent: dropped at the send, and due again.
    expect(queue.stunEnded()).toEqual(['protection']);
    vi.advanceTimersByTime(1500);
    expect(sent).toEqual(['protection']);

    open = true;
    vi.advanceTimersByTime(1500);
    expect(sent).toEqual(['protection', 'protection']);
    blessings.dispose();
  });

  /*
   * The clock recasts from the last state it was handed, and a character on
   * the ground is handed none, so it asks (todo 755): nothing goes out while
   * down, and the recast the clock owed goes once the character is up.
   */
  it('recasts nothing on the clock while the character is on the ground', () => {
    let down = false;
    const blessings = new Blessings(spells([armour]), true, queue, { onTheGround: () => down });
    blessings.onCharacter(state());
    expect(sent).toEqual(['protection']);
    down = true;
    vi.advanceTimersByTime(120_000);
    expect(sent).toHaveLength(1);
    down = false;
    vi.advanceTimersByTime(120_000);
    expect(sent.length).toBeGreaterThan(1);
    blessings.dispose();
  });

  /*
   * A cash run's token casts negate magic, which takes every spell off: out
   * of a fight nothing goes out while one is next, and the recast goes once
   * it has landed. Mid-fight the round's blessing still goes.
   */
  it('casts nothing out of a fight while a token that negates is next', () => {
    const due = { negateDue: true };
    const blessings = new Blessings(spells([armour]), true, queue, { ...standing, due });
    blessings.onCharacter(state());
    vi.advanceTimersByTime(120_000);
    expect(sent).toEqual([]);
    blessings.onCharacter(state({ inCombat: true }));
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });

  it('recasts once the token has landed', () => {
    const due = { negateDue: true };
    const blessings = new Blessings(spells([armour]), true, queue, { ...standing, due });
    blessings.onCharacter(state());
    expect(sent).toEqual([]);
    due.negateDue = false;
    blessings.onCharacter(state());
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });

  /*
   * `You feel lucky!` is five spells, and a buff established from that
   * sentence alone is named for one and carries the rest: a configured
   * blessing among the rest is up, and is not recast on the retry floor.
   */
  /* The buff a row is up as is kept by the buffs, the row's spell and the book its words are read from. */
  it('reads buffs it has read before against the book once the book is listed', () => {
    const blessings = new Blessings(spells([{ ...armour, spell: 'prot' }]), true, queue, standing);
    const buffs = [{ spell: 'protection', by: null, appliedAt: Date.now() }];
    blessings.onCharacter(state({ buffs }));
    // Positive control: with no book, nothing says `prot` is the protection that is up.
    expect(sent).toEqual(['prot']);
    blessings.onCharacter(
      state({ buffs, spellbook: [{ name: 'protection', short: 'prot', level: null, cost: null }] })
    );
    vi.advanceTimersByTime(30_000);
    expect(sent).toHaveLength(1);
    blessings.dispose();
  });

  it('is held by a buff that names the blessing only as a candidate', () => {
    const blessings = new Blessings(spells([armour]), true, queue, standing);
    blessings.onCharacter(
      state({
        buffs: [{ spell: 'chant', by: null, appliedAt: Date.now(), candidates: ['protection'] }]
      })
    );
    vi.advanceTimersByTime(60_000);
    expect(sent).toEqual([]);
    blessings.dispose();
  });

  /* Before anything has been measured, the shipped watchdog is the clock. */
  it('expires an unread ending by the shipped watchdog when nothing is measured', () => {
    const blessings = new Blessings(spells([armour]), true, queue, standing);
    const applied = Date.now();
    blessings.onCharacter(
      state({ buffs: [{ spell: 'protection', by: null, appliedAt: applied }] })
    );
    vi.advanceTimersByTime(299_000);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(2_000);
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });

  /*
   * A measured duration replaces the shipped watchdog, with slack on top so
   * the wear-off frame — the honest signal — always gets to speak first:
   * 60s measured fires at 75s, not at 60.
   */
  it('expires an unread ending by the measured duration plus slack', () => {
    const blessings = new Blessings(spells([armour]), true, queue, {
      ...standing,
      learnedDuration: (spell) => (spell === 'protection' ? 60 : null)
    });
    blessings.onCharacter(
      state({ buffs: [{ spell: 'protection', by: null, appliedAt: Date.now() }] })
    );
    vi.advanceTimersByTime(74_000);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(2_000);
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });

  it('waits out a fight unless the entry allows it, and waits under its own mana floor', () => {
    const patient = new Blessings(spells([{ ...armour, inCombat: false }]), true, queue, standing);
    patient.onCharacter(state({ inCombat: true }));
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual([]);
    patient.dispose();

    const fighter = new Blessings(spells([armour]), true, queue, standing);
    fighter.onCharacter(state({ inCombat: true }, { mana: 10 }));
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual([]);
    fighter.onCharacter(state({ inCombat: true }));
    expect(sent).toEqual(['protection']);
    fighter.dispose();
  });

  /* Todo 131: a heal's `*Combat Off*` drops the flag while the monster goes on swinging. */
  it('waits out a fight the flag no longer shows while a monster here swung lately', () => {
    let swung = true;
    const signs = { monsterSwung: () => swung, quarry: () => false };
    const room = {
      ...EMPTY_CHARACTER.room,
      occupants: [
        {
          name: 'big gravedigger',
          kind: 'mob' as const,
          disposition: null,
          uncertain: false,
          costly: 'never' as const,
          charmed: false,
          petrified: false,
          hidden: false,
          free: false
        }
      ]
    };
    const patient = new Blessings(spells([{ ...armour, inCombat: false }]), true, queue, {
      ...standing,
      signs
    });
    patient.onCharacter(state({ inCombat: false, room }));
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual([]);
    // The control: the blow lapses, and the same state casts.
    swung = false;
    patient.onCharacter(state({ inCombat: false, room }));
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual(['protection']);
    patient.dispose();
  });

  /* The user, 2026-12-21: a row without While Resting waits out a rest with nothing here to fight. */
  it('waits out a rest or meditation with no monster here unless the row allows it', () => {
    const said: string[] = [];
    const patient = new Blessings(spells([armour]), true, queue, {
      ...standing,
      notice: (message, decision) => {
        if (isPrinted(decision)) said.push(message);
      }
    });
    patient.onCharacter(state({}, { resting: true }));
    patient.onCharacter(state({}, { meditating: true }));
    vi.advanceTimersByTime(10_000);
    patient.onCharacter(state({}, { resting: true }));
    expect(sent).toEqual([]);
    expect(said).toHaveLength(1);
    // A monster walks in: the rest is no reason to wait.
    const room = {
      ...EMPTY_CHARACTER.room,
      occupants: [{ name: 'giant rat', kind: 'unknown' as const } as RoomOccupant]
    };
    patient.onCharacter(state({ room }, { resting: true }));
    expect(sent).toEqual(['protection']);
    patient.dispose();

    sent.length = 0;
    const allowed = new Blessings(
      spells([{ ...armour, whileResting: true }]),
      true,
      queue,
      standing
    );
    allowed.onCharacter(state({}, { resting: true }));
    expect(sent).toEqual(['protection']);
    allowed.dispose();
  });

  it('prints one line a rest for every bless spell that waits, and records each', () => {
    const said: string[] = [];
    const recorded: string[] = [];
    const rows = [
      armour,
      { ...armour, spell: 'greater zeal' },
      { ...armour, spell: 'bless', target: 'party' as const }
    ];
    const blessings = new Blessings(spells(rows), true, queue, {
      ...standing,
      notice: (message, decision) => (isPrinted(decision) ? said : recorded).push(message)
    });
    const roster = { party: party('Soul', 'Yang') };
    blessings.onCharacter(state(roster, { resting: true }));
    vi.advanceTimersByTime(10_000);
    blessings.onCharacter(state(roster, { meditating: true }));
    expect(said).toHaveLength(1);
    expect(recorded.map((line) => /^Not casting (.+) while resting/.exec(line)?.[1])).toEqual([
      'protection',
      'greater zeal',
      'bless Soul',
      'bless Yang'
    ]);
    expect(sent).toEqual([]);
    // The rest ends and the first row goes; the next rest says it again.
    blessings.onCharacter(state(roster));
    expect(sent).toEqual(['protection']);
    blessings.onCharacter(state(roster, { resting: true }));
    vi.advanceTimersByTime(10_000);
    expect(said).toHaveLength(2);
    blessings.dispose();
  });

  /*
   * Issue 33: a druid's regeneration kept up at full health spent 12 mana a
   * minute on nothing. Only Below HP % holds it over the line, recorded once
   * each time health climbs back over, and `selfDue` agrees.
   */
  it('casts a row with Only Below HP % under that health and holds it over', () => {
    const said: string[] = [];
    const recorded: string[] = [];
    const rgen = { ...armour, spell: 'regeneration', minMana: 0, belowHealth: 0.7 };
    const blessings = new Blessings(spells([rgen]), true, queue, {
      ...standing,
      notice: (message, decision) => (isPrinted(decision) ? said : recorded).push(message)
    });
    blessings.onCharacter(state({}, { hp: 80 }));
    blessings.onCharacter(state({}, { hp: 75 }));
    expect(sent).toEqual([]);
    expect(blessings.selfDue(state({}, { hp: 80 }))).toEqual([]);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toContain('regeneration');
    expect(said).toEqual([]);
    blessings.onCharacter(state({}, { hp: 60 }));
    expect(sent).toEqual(['regeneration']);
    const up = [{ spell: 'regeneration', by: null, appliedAt: Date.now() }];
    blessings.onCharacter(state({ buffs: up }, { hp: 65 }));
    vi.advanceTimersByTime(60_000);
    // Worn off back over the line: held, and recorded again.
    blessings.onCharacter(state({}, { hp: 90 }));
    expect(recorded).toHaveLength(2);
    expect(sent).toHaveLength(1);
    blessings.dispose();
  });

  it('casts a row with Only Below HP % at any health while the health is unread', () => {
    const rgen = { ...armour, spell: 'regeneration', minMana: 0, belowHealth: 0.7 };
    const blessings = new Blessings(spells([rgen]), true, queue, standing);
    blessings.onCharacter(state({}, { hp: null, hpMax: null }));
    expect(sent).toEqual(['regeneration']);
    blessings.dispose();
  });

  /* Unknown is not plenty: a caster whose sheet has not arrived waits for it. */
  it('waits for a mana maximum when the floor needs one', () => {
    const floored = new Blessings(spells([armour]), true, queue, standing);
    floored.onCharacter(state({}, { mana: null, manaMax: null }));
    expect(sent).toEqual([]);
    floored.dispose();

    const free = new Blessings(spells([{ ...armour, minMana: 0 }]), true, queue, standing);
    free.onCharacter(state({}, { mana: null, manaMax: null }));
    expect(sent).toEqual(['protection']);
    free.dispose();
  });

  /* What `AutoInvoke` waits for (`BlessingsDue`): the same test the cast makes. */
  it('names the self rows about to be cast: down or lapsed, above the mana floor, switch on', () => {
    const blessings = new Blessings(spells([armour]), true, queue, standing);
    expect(blessings.selfDue(state())).toEqual(['protection']);
    const up = { buffs: [{ spell: 'protection', by: null, appliedAt: Date.now() }] };
    expect(blessings.selfDue(state(up))).toEqual([]);
    expect(blessings.selfDue(state({}, { mana: 10 }))).toEqual([]);
    blessings.dispose();
    const off = new Blessings({ ...spells([armour]), autoBless: false }, true, queue, standing);
    expect(off.selfDue(state())).toEqual([]);
    off.dispose();
  });

  it('recasts one at a time, top of the list first', () => {
    const shield: BlessingConfig = { ...armour, spell: 'mage shield' };
    const blessings = new Blessings(spells([armour, shield]), true, queue, standing);
    blessings.onCharacter(state());
    // Both are down; one proposal per pass, highest priority first.
    expect(sent).toEqual(['protection']);
    // The next comes once the cooldown has passed and the first is up.
    vi.advanceTimersByTime(7_000);
    blessings.onCharacter(
      state({ buffs: [{ spell: 'protection', by: null, appliedAt: Date.now() }] })
    );
    expect(sent).toEqual(['protection', 'mage shield']);
    blessings.dispose();
  });

  it('proposes a prioritized entry from the urgent pass and not the normal one', () => {
    const first: BlessingConfig = { ...armour, prioritizeOverHeal: true };
    const blessings = new Blessings(spells([first]), true, queue, standing);
    blessings.onCharacter(state());
    expect(sent).toEqual([]);
    blessings.urgent(state());
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });

  /* The master switch gates every entry point, the urgent pass included. */
  it('never casts from the urgent pass with automation off', () => {
    const first: BlessingConfig = { ...armour, prioritizeOverHeal: true };
    const blessings = new Blessings(spells([first]), false, queue, standing);
    blessings.urgent(state());
    expect(sent).toEqual([]);
    blessings.dispose();
  });

  /* A self cast goes out bare, so it needs no name at all. */
  it('casts on itself before the character name has arrived', () => {
    const blessings = new Blessings(spells([armour]), true, queue, standing);
    blessings.onCharacter({ ...state(), name: null });
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });

  /* And the word is the realm's short name, when either source can say it. */
  it('casts by the short word when the spellbook can name it', () => {
    const blessings = new Blessings(spells([armour]), true, queue, standing);
    const listed = state();
    listed.spellbook = [{ name: 'protection', short: 'prot', level: null, cost: null }];
    blessings.onCharacter(listed);
    expect(sent).toEqual(['prot']);
    blessings.dispose();
  });

  /*
   * The realm accepts `bles` wherever it accepts `bless`, and the cast
   * confirmation prints the whole name — so a configured abbreviation must
   * still recognise the recorded buff, or it is recast on the retry clock
   * for ever.
   */
  it('matches a configured abbreviation against the recorded name through the realm table', () => {
    // One realm row under both spellings, which is what the realm's own table
    // is: `spellNamed` answers the same row for the name and the abbreviation.
    const row = { id: 7, name: 'bless', short: 'bles' };
    const short: BlessingConfig = { ...armour, spell: 'bles' };
    const blessings = new Blessings(spells([short]), true, queue, {
      ...standing,
      realmSpell: (name) => (['bles', 'bless'].includes(name.toLowerCase()) ? row : null)
    });
    blessings.onCharacter(state({ buffs: [{ spell: 'bless', by: null, appliedAt: Date.now() }] }));
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual([]);
    blessings.dispose();
  });

  it('stops its clock out of the realm and forgets on reset', () => {
    const blessings = new Blessings(spells([armour]), true, queue, standing);
    blessings.onCharacter(state());
    expect(sent).toHaveLength(1);
    blessings.onCharacter({ ...state(), phase: 'unknown' });
    vi.advanceTimersByTime(120_000);
    expect(sent).toHaveLength(1);
    blessings.reset();
    blessings.onCharacter(state());
    expect(sent).toHaveLength(2);
    blessings.dispose();
  });

  it('is off with automation off', () => {
    const blessings = new Blessings(spells([armour]), false, queue, standing);
    blessings.onCharacter(state());
    vi.advanceTimersByTime(120_000);
    expect(sent).toEqual([]);
    blessings.dispose();
  });

  /* The toolbar's own switch, under the master one (todo 04). */
  it('is off with auto-bless off, and comes back when it is turned on', () => {
    const first: BlessingConfig = { ...armour, prioritizeOverHeal: true };
    const blessings = new Blessings(
      { ...spells([first]), autoBless: false },
      true,
      queue,
      standing
    );
    blessings.onCharacter(state());
    blessings.urgent(state());
    vi.advanceTimersByTime(120_000);
    expect(sent).toEqual([]);
    blessings.configure(spells([first]), true);
    blessings.urgent(state());
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });
});

describe('blessing the party', () => {
  const bless: BlessingConfig = {
    spell: 'bless',
    target: 'party',
    minMana: 0,
    prioritizeOverHeal: false,
    inCombat: false,
    whileResting: false,
    fallbackSeconds: 60
  };

  it('casts on listed members but never itself or an invitee, one at a time', () => {
    const blessings = new Blessings(spells([bless]), true, queue, standing);
    const roster = state({
      party: {
        following: 'Soul',
        engaged: {},
        threatened: {},
        members: [member('Vaelor'), member('Soul'), member('Yang'), member('Rand', true)]
      }
    });
    blessings.onCharacter(roster);
    expect(sent).toEqual(['bless Soul']);
    blessings.onBlock(
      block('spell-cast', { caster: 'You', spell: 'bless', target: 'Soul' }),
      roster
    );
    vi.advanceTimersByTime(7_000);
    expect(sent).toEqual(['bless Soul', 'bless Yang']);
    blessings.onBlock(
      block('spell-cast', { caster: 'You', spell: 'bless', target: 'Yang' }),
      roster
    );
    // Both clocks now run from their confirmations; nothing more until one lapses.
    vi.advanceTimersByTime(30_000);
    expect(sent).toHaveLength(2);
    // Soul's clock (started at 0s) lapses at 60s; Yang's (7s) has not yet.
    vi.advanceTimersByTime(24_000);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toBe('bless Soul');
    blessings.dispose();
  });

  it('blesses a member while a token that negates is next: it lands on this character only', () => {
    const due = { negateDue: true };
    const self = { ...armour, inCombat: false };
    const blessings = new Blessings(spells([self, bless]), true, queue, { ...standing, due });
    blessings.onCharacter(state({ party: party('Soul') }));
    expect(sent).toEqual(['bless Soul']);
    blessings.dispose();
  });

  /*
   * `angelic halo`'s confirmation names nobody (MudPlay 3.157.4), so nothing
   * restarts a member's clock but the send. Timed only from a confirmation,
   * Soul was due again on every retry floor and Yang waited.
   */
  it('times a member from the cast when the confirmation names nobody', () => {
    const halo: BlessingConfig = { ...bless, spell: 'angelic halo' };
    const blessings = new Blessings(spells([halo]), true, queue, standing);
    blessings.onCharacter(state({ party: party('Soul', 'Yang') }));
    expect(sent).toEqual(['angelic halo Soul']);
    vi.advanceTimersByTime(7_000);
    expect(sent).toEqual(['angelic halo Soul', 'angelic halo Yang']);
    // Past the 30 s retry floor and short of the 60 s clock: nobody is due.
    vi.advanceTimersByTime(45_000);
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(10_000);
    expect(sent[2]).toBe('angelic halo Soul');
    blessings.dispose();
  });

  it('takes the clock back when the party cast fails', () => {
    const blessings = new Blessings(spells([bless]), true, queue, standing);
    const roster = state({ party: party('Soul') });
    blessings.onCharacter(roster);
    expect(sent).toEqual(['bless Soul']);
    blessings.onBlock(block('spell-failed', { spell: 'bless' }), roster);
    // Due again on the 30 s retry floor, not the 60 s clock.
    vi.advanceTimersByTime(31_000);
    expect(sent).toEqual(['bless Soul', 'bless Soul']);
    blessings.dispose();
  });

  /* 2026-12-11: a cast the game refused for the round is given back by the cast gate (`CastRound`). */
  it('casts a party blessing the game refused when the next round opens', () => {
    const castGate = new CastRound();
    const blessings = new Blessings(spells([bless]), true, queue, { ...standing, castGate });
    const roster = state({ party: party('Soul') });
    blessings.onCharacter(roster);
    expect(sent).toEqual(['bless Soul']);
    castGate.onBlock(block('spell-refused', {}));
    // A round and its slack on with no blow to open the next: well inside the 30 s retry floor.
    vi.advanceTimersByTime(7000);
    blessings.onCharacter(roster);
    expect(sent).toEqual(['bless Soul', 'bless Soul']);
    blessings.dispose();
  });

  // The reviewer's case: a later cast's refusal is not the landed blessing's.
  it('keeps the clock of a party cast that landed when a later cast is refused', () => {
    const castGate = new CastRound();
    const blessings = new Blessings(spells([bless]), true, queue, { ...standing, castGate });
    const roster = state({ party: party('Soul') });
    blessings.onCharacter(roster);
    expect(sent).toEqual(['bless Soul']);
    const landed = block('spell-cast', { caster: 'You', spell: 'bless', target: 'Soul' });
    castGate.onBlock(landed);
    blessings.onBlock(landed, roster);
    castGate.onBlock(block('spell-refused', {}));
    vi.advanceTimersByTime(31_000);
    blessings.onCharacter(roster);
    expect(sent).toEqual(['bless Soul']);
    blessings.dispose();
  });

  it('holds a party blessing during a fight unless the entry allows it', () => {
    const blessings = new Blessings(spells([bless]), true, queue, standing);
    blessings.onCharacter(state({ inCombat: true, party: party('Soul') }));
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual([]);
    blessings.dispose();
  });

  it('casts on nobody with no party', () => {
    const blessings = new Blessings(spells([bless]), true, queue, standing);
    blessings.onCharacter(state());
    vi.advanceTimersByTime(5_000);
    expect(sent).toEqual([]);
    blessings.dispose();
  });

  it('restarts a member clock from the confirmed cast, and recasts at once on @bless-expired', () => {
    const blessings = new Blessings(spells([bless]), true, queue, standing);
    blessings.onCharacter(state({ party: party('Soul') }));
    expect(sent).toEqual(['bless Soul']);

    // The confirmation restarts the clock; the fallback runs from here.
    blessings.onBlock(
      block('spell-cast', { caster: 'You', spell: 'bless', target: 'Soul' }),
      state({ party: party('Soul') })
    );
    vi.advanceTimersByTime(59_000);
    expect(sent).toHaveLength(1);

    // Soul's client says it wore off: due now, not at the clock.
    blessings.onPeerExpired('Soul', 'bless');
    expect(sent).toEqual(['bless Soul', 'bless Soul']);
    blessings.dispose();
  });

  /*
   * The peer's word arrives through `Remotes`, ahead of the session's ground
   * gate, and the last state this module holds is the one standing (todo 760).
   */
  it('casts nothing on a peer expiry while the character is on the ground', () => {
    let down = false;
    const blessings = new Blessings(spells([bless]), true, queue, { onTheGround: () => down });
    blessings.onCharacter(state({ party: party('Soul') }));
    expect(sent).toEqual(['bless Soul']);
    vi.advanceTimersByTime(10_000);
    down = true;
    blessings.onPeerExpired('Soul', 'bless');
    expect(sent).toEqual(['bless Soul']);
    // Positive control: the mark waits, and the first pass standing casts it.
    down = false;
    blessings.onCharacter(state({ party: party('Soul') }));
    expect(sent).toEqual(['bless Soul', 'bless Soul']);
    blessings.dispose();
  });

  /*
   * Automation off holds the cast, not the reading: a member's client saying
   * the spell wore off is a fact about the party, kept so the switch coming
   * back casts at once. The control is the same stretch with no expiry heard.
   */
  it('keeps a peer expiry heard with automation off, and casts on it when switched back on', () => {
    for (const expired of [false, true]) {
      sent.length = 0;
      const blessings = new Blessings(spells([bless]), true, queue, standing);
      blessings.onCharacter(state({ party: party('Soul') }));
      expect(sent).toEqual(['bless Soul']);
      blessings.configure(spells([bless]), false);
      vi.advanceTimersByTime(10_000);
      if (expired) blessings.onPeerExpired('Soul', 'bless');
      expect(sent).toEqual(['bless Soul']);
      blessings.configure(spells([bless]), true);
      blessings.onCharacter(state({ party: party('Soul') }));
      expect(sent).toEqual(expired ? ['bless Soul', 'bless Soul'] : ['bless Soul']);
      blessings.dispose();
    }
  });

  it('ignores a peer expiry naming no configured blessing', () => {
    const blessings = new Blessings(spells([bless]), true, queue, standing);
    blessings.onCharacter(state({ party: party('Soul') }));
    sent.length = 0;
    vi.advanceTimersByTime(10_000);
    blessings.onPeerExpired('Soul', 'sanctuary');
    expect(sent).toEqual([]);
    blessings.dispose();
  });
});

describe('telling the caster a blessing wore off', () => {
  const withBuff = (by: string) =>
    state({
      party: party('Soul'),
      buffs: [{ spell: 'bless', by, appliedAt: Date.now() }]
    });

  it('telepaths @bless-expired to a listed member who cast it, only with the switch on', () => {
    const quiet = new Blessings(spells([], false), true, queue, standing);
    quiet.onBlock(block('user-buff-expired', { spell: 'bless' }), withBuff('Soul'));
    expect(sent).toEqual([]);
    quiet.dispose();

    const telling = new Blessings(spells([], true), true, queue, standing);
    telling.onBlock(block('user-buff-expired', { spell: 'bless' }), withBuff('Soul'));
    expect(sent).toEqual(['/Soul @bless-expired bless']);
    expect(kinds.at(-1)).toBe('bless-expired-notify');
    telling.dispose();
  });

  // `You no longer feel safe from evil!` names no spell; the table's `spells` does.
  it('reads a wear-off sentence of the realm, which names its spells apart from the frame', () => {
    const telling = new Blessings(spells([], true), true, queue, standing);
    telling.onBlock(block('user-buff-expired', { spells: 'chant|bless' }), withBuff('Soul'));
    expect(sent).toEqual(['/Soul @bless-expired bless']);
    telling.dispose();
  });

  it('says nothing about its own casts or a caster who left the party', () => {
    const blessings = new Blessings(spells([], true), true, queue, standing);
    blessings.onBlock(
      block('user-buff-expired', { spell: 'bless' }),
      state({ party: party('Soul'), buffs: [{ spell: 'bless', by: null, appliedAt: Date.now() }] })
    );
    blessings.onBlock(block('user-buff-expired', { spell: 'bless' }), withBuff('Rend'));
    expect(sent).toEqual([]);
    blessings.dispose();
  });
});

/**
 * A cast that cannot be paid for is not sent.
 *
 * The captured failure (todo 10, a live session): `way of the owl` costs 2 kai
 * and the character was at `KAI=1`, so every time the recast clock came round
 * the server answered `You do not have enough mana to cast that spell.` — out
 * loud, in the room. The floor above it (`minMana`) is the *player's* policy
 * and a floor of zero lets this through; this is the realm's arithmetic.
 */
describe('a blessing the pool cannot pay for', () => {
  const owl: BlessingConfig = { ...armour, spell: 'way of the owl', minMana: 0 };
  const realm = { id: 37, name: 'way of the owl', short: 'owl', mana: 2, level: 3 };
  const table = (name: string) =>
    name.toLowerCase() === 'way of the owl' || name.toLowerCase() === 'owl' ? realm : null;

  it('is not proposed, and no clock is spent on it', () => {
    const blessings = new Blessings(spells([owl]), true, queue, { ...standing, realmSpell: table });
    blessings.onCharacter(state({}, { mana: 1, manaMax: 30 }));
    expect(sent).toEqual([]);

    /*
     * And the moment the pool can pay for it, without waiting out the retry
     * clock — which is what "no clock is spent" buys, and is why nothing here
     * needed a timer or a queued intent waiting on a number. The status line
     * is both where mana changes and where this is asked again.
     */
    blessings.onCharacter(state({}, { mana: 2, manaMax: 30 }));
    expect(sent).toEqual(['owl']);
    blessings.dispose();
  });

  /* Mana is one pool: a blessing this character cannot afford is one it cannot
     afford on anybody, so it stops rather than sending the same refusal once
     per member. */
  it('proposes for nobody in the party either', () => {
    const forParty: BlessingConfig = { ...owl, target: 'party' };
    const blessings = new Blessings(spells([forParty]), true, queue, {
      ...standing,
      realmSpell: table
    });
    blessings.onCharacter(state({ party: party('Soul', 'Yang') }, { mana: 1, manaMax: 30 }));
    expect(sent).toEqual([]);
    blessings.dispose();
  });

  /*
   * Unknown does not refuse. A cost nothing has stated is absence, and standing
   * every cast down for want of a lookup would leave a character on a realm
   * this client ships no data for unable to bless at all — the server's own
   * refusal is the honest failure there.
   */
  it('still casts a spell nothing has priced', () => {
    const unpriced: BlessingConfig = { ...armour, minMana: 0 };
    const blessings = new Blessings(spells([unpriced]), true, queue, {
      ...standing,
      realmSpell: () => null
    });
    blessings.onCharacter(state({}, { mana: 1, manaMax: 30 }));
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });

  /* The character's own listing outranks the realm table: it is the wire's
     word on what *this* character pays. */
  it("takes the cost from the character's own listing before the realm table", () => {
    const blessings = new Blessings(spells([owl]), true, queue, { ...standing, realmSpell: table });
    blessings.onCharacter(
      state(
        { spellbook: [{ name: 'way of the owl', short: 'owl', level: 3, cost: 9 }] },
        { mana: 5, manaMax: 30 }
      )
    );
    expect(sent).toEqual([]);
    blessings.dispose();
  });
});

describe("the server's own countdown", () => {
  /*
   * Paramud's `st` prints `You feel safe from evil! (90s)`; the tracker
   * attributes it to the buff and this trusts it outright. Before it existed
   * the only clock was the 300s watchdog, so a 90s shield was believed up for
   * three and a half minutes after it had gone.
   */
  it('recasts when the stated countdown runs out, not on the watchdog', () => {
    const blessings = new Blessings(spells([armour]), true, queue, standing);
    const applied = Date.now();
    blessings.onCharacter(
      state({
        buffs: [{ spell: 'protection', by: null, appliedAt: applied, expiresAt: applied + 90_000 }]
      })
    );
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(89_000);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(2_000);
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });

  /* A stated countdown outranks a measured duration, being the live answer. */
  it('outranks the measured duration', () => {
    const blessings = new Blessings(spells([armour]), true, queue, {
      ...standing,
      // Measured at ten minutes; the server says thirty seconds.
      learnedDuration: () => 600
    });
    const applied = Date.now();
    blessings.onCharacter(
      state({
        buffs: [{ spell: 'protection', by: null, appliedAt: applied, expiresAt: applied + 30_000 }]
      })
    );
    vi.advanceTimersByTime(31_000);
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });
});

describe('a cast that landed and then left the buff list', () => {
  /*
   * Festus on Paradigm, 2026-11-27: `You no longer feel safe from evil!` took
   * the buff off the list at 13:47:20 and the cast went at 13:47:51, held by a
   * clock run from the realm's duration. The list is the authority, so a cast
   * that landed holds nothing once the list has lost the buff.
   */
  it('is cast again at once, whatever the realm says the spell lasts', () => {
    const blessings = new Blessings(spells([armour]), true, queue, {
      ...standing,
      realmSpell: () => ({ duration: 20 }) as WorldSpell
    });
    const lit = state({ progress: { ...EMPTY_CHARACTER.progress, level: 10 } });
    blessings.onBlock(
      block('spell-cast', { spell: 'protection', caster: 'You', target: 'yourself' }),
      lit
    );
    blessings.onCharacter(lit);
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });
});

describe('a buff still listed past the time it lasts', () => {
  /*
   * Soul on themajorbbs, 2026-11-23 to 26: protection from evil was cast
   * every 45s on a kept duration too short for it, 995 casts in one session
   * and no wear-off, because each cast renewed the spell before a wear-off
   * could correct the figure. `st` lists the start of every spell that is up.
   */
  const listed = (appliedAt: number): CharacterState =>
    state({ buffs: [{ spell: 'protection', by: null, appliedAt }] });
  const rig = (
    answer: SheetAsk | (() => SheetAsk),
    lists = true
  ): { blessings: Blessings; asks: number[]; noticed: string[] } => {
    const asks: number[] = [];
    const noticed: string[] = [];
    const blessings = new Blessings(spells([armour]), true, queue, {
      ...standing,
      learnedDuration: () => 36,
      sheetLists: () => lists,
      askSheet: () => {
        const said = typeof answer === 'function' ? answer() : answer;
        if (said === 'asked') asks.push(Date.now());
        return said;
      },
      notice: (message) => noticed.push(message)
    });
    return { blessings, asks, noticed };
  };

  it('asks for the sheet in place of the cast, and again a watchdog later while it stays listed', () => {
    const { blessings, asks, noticed } = rig('asked');
    blessings.onCharacter(listed(Date.now()));
    vi.advanceTimersByTime(44_000);
    expect(asks).toEqual([]);
    expect(noticed).toEqual([]);
    vi.advanceTimersByTime(2_000);
    expect(asks).toHaveLength(1);
    vi.advanceTimersByTime(43_000);
    expect(asks).toHaveLength(1);
    vi.advanceTimersByTime(3_000);
    expect(asks).toHaveLength(2);
    expect(sent).toEqual([]);
    // Said once for the buff, however many sheets are asked for it.
    expect(noticed).toHaveLength(1);
    expect(noticed[0]).toContain('protection');
    blessings.dispose();
  });

  it('casts once the sheet has taken the buff off the list', () => {
    const { blessings, asks } = rig('asked');
    blessings.onCharacter(listed(Date.now()));
    vi.advanceTimersByTime(46_000);
    expect(asks).toHaveLength(1);
    expect(sent).toEqual([]);
    blessings.onCharacter(state());
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });

  it('casts again where the client is not asking for the sheet', () => {
    const { blessings } = rig('off');
    blessings.onCharacter(listed(Date.now()));
    vi.advanceTimersByTime(44_000);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(2_000);
    expect(sent).toEqual(['protection']);
    blessings.dispose();
  });

  it('asks each tick, without casting, until a sheet asked for a moment ago lets the next go', () => {
    let floor = true;
    const { blessings, asks } = rig(() => (floor ? 'soon' : 'asked'));
    blessings.onCharacter(listed(Date.now()));
    vi.advanceTimersByTime(50_000);
    expect(asks).toEqual([]);
    floor = false;
    vi.advanceTimersByTime(1_000);
    expect(asks).toHaveLength(1);
    expect(sent).toEqual([]);
    blessings.dispose();
  });

  it('casts again where the sheet does not print the start of the spell', () => {
    const { blessings, asks } = rig('asked', false);
    blessings.onCharacter(listed(Date.now()));
    vi.advanceTimersByTime(46_000);
    expect(sent).toEqual(['protection']);
    expect(asks).toEqual([]);
    blessings.dispose();
  });

  it('casts on a countdown that ran out without asking', () => {
    const { blessings, asks } = rig('asked');
    const applied = Date.now();
    blessings.onCharacter(
      state({
        buffs: [{ spell: 'protection', by: null, appliedAt: applied, expiresAt: applied + 20_000 }]
      })
    );
    vi.advanceTimersByTime(21_000);
    expect(sent).toEqual(['protection']);
    expect(asks).toEqual([]);
    blessings.dispose();
  });

  it('starts the wait again from a new cast', () => {
    const { blessings, asks } = rig('asked');
    blessings.onCharacter(listed(Date.now()));
    vi.advanceTimersByTime(46_000);
    expect(asks).toHaveLength(1);
    blessings.onCharacter(listed(Date.now()));
    vi.advanceTimersByTime(44_000);
    expect(asks).toHaveLength(1);
    vi.advanceTimersByTime(2_000);
    expect(asks).toHaveLength(2);
    blessings.dispose();
  });
});

describe('a cast that failed', () => {
  /*
   * `You attempt to cast protection, but fail.` — nothing landed, so the
   * shield is still down. Without this the recast waited out `blessRetryMs`
   * (30s) as though the cast might still be in flight.
   */
  it('is retried on the next round rather than after the retry floor', () => {
    const blessings = new Blessings(spells([armour]), true, queue, standing);
    blessings.onCharacter(state());
    expect(sent).toEqual(['protection']);

    // Nothing on the list: the cast failed. Without the block, the next pass
    // is held by the retry floor.
    blessings.onCharacter(state());
    vi.advanceTimersByTime(7000);
    blessings.onCharacter(state());
    expect(sent).toHaveLength(1);

    blessings.onBlock(block('spell-failed', { spell: 'protection' }), state());
    blessings.onCharacter(state());
    expect(sent).toEqual(['protection', 'protection']);
    blessings.dispose();
  });

  /* An offensive cast that failed names its target and is not a blessing. */
  it('ignores a failure that names a target', () => {
    const blessings = new Blessings(spells([armour]), true, queue, standing);
    blessings.onCharacter(state());
    vi.advanceTimersByTime(7000);
    blessings.onBlock(block('spell-failed', { spell: 'protection', target: 'Covenant' }), state());
    blessings.onCharacter(state());
    expect(sent).toHaveLength(1);
    blessings.dispose();
  });
});

/*
 * Todo 10: under `autoChooseBlessings` the self rows kept up are the ones the
 * choice made, the list's party rows as they are; off, or with no choice made,
 * the list.
 */
describe('casting what the choice chose', () => {
  const tiger: BlessingConfig = { ...armour, spell: 'way of the tiger', minMana: 0 };
  const shield: BlessingConfig = { ...armour, spell: 'shield', target: 'party', inCombat: false };
  const source = (rows: readonly BlessingConfig[] | null) => {
    const refreshed: CharacterState[] = [];
    let resets = 0;
    return {
      refreshed,
      resets: () => resets,
      port: {
        chosen: () => rows,
        standing: () => [],
        refresh: (each: CharacterState) => refreshed.push(each),
        reset: () => {
          resets += 1;
        }
      }
    };
  };
  const auto = (blessings: BlessingConfig[]): SpellsConfig => ({
    ...spells(blessings),
    autoChooseBlessings: true
  });

  it('casts the chosen rows in place of the list’s self rows, and keeps its party rows', () => {
    const chosen = source([tiger]);
    const blessings = new Blessings(auto([armour, shield]), true, queue, {
      ...standing,
      source: chosen.port
    });
    expect(blessings.entries()).toEqual([tiger, shield]);
    blessings.onCharacter(state());
    expect(sent).toEqual(['way of the tiger']);
    expect(chosen.refreshed).toHaveLength(1);
  });

  it('arms its clock from the chosen rows when the list is empty', () => {
    const blessings = new Blessings(auto([]), true, queue, {
      ...standing,
      source: source([tiger]).port
    });
    blessings.onCharacter(state());
    expect(sent).toEqual(['way of the tiger']);
    // Up and lapsed on the watchdog: the tick recasts it with no state change.
    blessings.onCharacter(
      state({ buffs: [{ spell: 'way of the tiger', by: null, appliedAt: Date.now() }] })
    );
    vi.advanceTimersByTime(301_000);
    expect(sent).toEqual(['way of the tiger', 'way of the tiger']);
  });

  it('keeps the list while nothing is chosen, and with the switch off', () => {
    expect(
      new Blessings(auto([armour]), true, queue, {
        ...standing,
        source: source(null).port
      }).entries()
    ).toEqual([armour]);
    expect(
      new Blessings(spells([armour]), true, queue, {
        ...standing,
        source: source([tiger]).port
      }).entries()
    ).toEqual([armour]);
  });

  it('puts the choice down with itself', () => {
    const chosen = source([tiger]);
    const blessings = new Blessings(auto([]), true, queue, { ...standing, source: chosen.port });
    blessings.reset();
    blessings.dispose();
    expect(chosen.resets()).toBe(2);
  });
});

/* Todo 10, 2026-10-05: a simulated fight recasts only what this character would. */
describe('what a fight recasts', () => {
  it('is a self row kept up that may be cast in combat, above its mana floor, with the switch on', () => {
    const kept = new Blessings(spells([armour]), true, queue, standing);
    expect(kept.recastFloor('protection')).toBe(0.3);
    expect(kept.recastFloor('bless')).toBeNull();
    const waits = new Blessings(spells([{ ...armour, inCombat: false }]), true, queue, standing);
    expect(waits.recastFloor('protection')).toBeNull();
    const party = new Blessings(spells([{ ...armour, target: 'party' }]), true, queue, standing);
    expect(party.recastFloor('protection')).toBeNull();
    const off = new Blessings(spells([armour]), false, queue, standing);
    expect(off.recastFloor('protection')).toBeNull();
    for (const each of [kept, waits, party, off]) each.dispose();
  });
});
