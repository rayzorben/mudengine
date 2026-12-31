/**
 * CharacterTracker: spells, effects on the character, and the spellbook.
 * Helpers and hooks: `CharacterTracker.harness.ts`.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WorldGraph } from '../../world/WorldGraph';
import type { Stash } from '../../../shared/stash';
import type { Corpses } from '../../../shared/corpses';
import type { DeathPiles } from '../../../shared/deathPile';
import { CharacterTracker } from '../CharacterTracker';
import { Classifier } from '../Classifier';
import { type AbilitySums } from '../../../shared/character';
import { NO_BELONGINGS, type KeptRoom, type StatsRecord } from '../../../shared/belongings';
import {
  effectKey,
  SpellMessageBook,
  spellLoreOf,
  type EffectLedger,
  type LearnedEffect,
  type SpellLore,
  type SpellMessageKind
} from '../../../shared/spell-messages';
import { NO_TALLY, type CombatTally } from '../../../shared/tally';
import { statedNow } from '../../../shared/stated';
import { play, realm, shipped } from './CharacterTracker.harness';
import { rested } from '../sheet';

/*
 * A condition is what the server has said, three ways: nobody has said,
 * on, off. Only the two sentences move it, and leaving the realm forgets it.
 */
describe('what the server has said is wrong with the character', () => {
  it('starts unknown, goes on with the onset and off with the ending', () => {
    const tracker = play([
      '[HP=34]:',
      'Poison burns through your veins!',
      'Your legs are paralyzed!',
      'You are blind.'
    ]);
    expect(tracker.current.afflictions).toEqual({
      blind: 'yes',
      poisoned: 'yes',
      diseased: 'unknown',
      held: 'yes',
      confused: 'unknown',
      afraid: 'unknown'
    });
    const later = play([
      '[HP=34]:',
      'Poison burns through your veins!',
      'The dizzying poison runs its course.',
      'You can see again!',
      'You can move again!'
    ]);
    expect(later.current.afflictions).toEqual({
      blind: 'no',
      poisoned: 'no',
      diseased: 'unknown',
      held: 'no',
      confused: 'unknown',
      afraid: 'unknown'
    });
  });

  /*
   * The hold family, reported live 2026-09-11: `ne`, and the server answered
   * `You are flat on your back!` and nothing else. Eight seconds later the
   * walk stopped with *nothing came back after ne* and the expectation queue
   * gave the step up — a journey ended by a knockdown the client did not know
   * was a knockdown.
   *
   * The realm states which spells hold (`HoldPerson`, ability 74 — 60 of the
   * shipped realm's spells) and the message table states their sentences
   * (twenty distinct ones), so neither is written down here. `holdsMovement`
   * is the join.
   */
  describe('being held, in the realm’s own words', () => {
    /** A realm that states `knockdown` the way the shipped one does. */
    function holdRealm(): WorldGraph {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-holds-'));
      const file = path.join(dir, 'rooms.jsonl.gz');
      const header = {
        v: 32,
        source: 'test',
        rooms: 0,
        generatedAt: 'x',
        spells: [
          // `HoldPerson` is 74; the value is the realm's own and decides nothing.
          { id: 318, n: 'knockdown', dur: 4, ab: [[74, 1]] },
          // A duration spell that does *not* hold, to keep the test honest.
          { id: 8, n: 'bless', dur: 90, ab: [[3, 10]] }
        ]
      };
      fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(header) + '\n'));
      const graph = WorldGraph.load(file);
      fs.rmSync(dir, { recursive: true, force: true });
      return graph;
    }

    /** The two sentences `spell-messages.csv` pairs with `knockdown`. */
    function knockdownLore(): SpellLore {
      return spellLoreOf(
        SpellMessageBook.fromRows([
          {
            spell: 'knockdown',
            start: 'You are flat on your back!',
            stop: 'You get back on your feet.'
          },
          { spell: 'bless', start: 'You feel lucky!', stop: 'The effects of bless wear off!' }
        ]),
        new SpellMessageBook()
      );
    }

    it('holds on the spell the realm marks, and lets go on its wear-off', () => {
      const down = play(
        ['[HP=143/MA=29]:', 'You are flat on your back!'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        knockdownLore()
      );
      expect(down.current.afflictions.held).toBe('yes');

      const up = play(
        ['[HP=143/MA=29]:', 'You are flat on your back!', 'You get back on your feet.'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        knockdownLore()
      );
      expect(up.current.afflictions.held).toBe('no');
    });

    /* 2026-10-07: Soul knocked down, killed, and held in the temple until somebody looked. */
    it('lets go of every condition at a death', () => {
      const lore = knockdownLore();
      const down = play(
        ['[HP=143/MA=29]:', 'You are flat on your back!'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        lore
      );
      expect(down.current.afflictions.held).toBe('yes');
      const dead = play(
        ['[HP=143/MA=29]:', 'You are flat on your back!', '[HP=-35/MA=29]:You have been killed!'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        lore
      );
      expect(dead.current.afflictions).toEqual({
        blind: 'no',
        poisoned: 'no',
        diseased: 'no',
        held: 'no',
        confused: 'no',
        afraid: 'no'
      });
      expect(dead.current.buffs).toEqual([]);
    });

    /*
     * The whole of the reported failure: `Exits.Move` calls
     * `CheckForHoldPerson()` and returns before anybody moves, so no room is
     * coming. Left queued, the step gated the escape, the walk, the lap and
     * retaliation until it went stale — the failure the toll refusal and `You
     * are blind.` have each already shipped once.
     */
    it('consumes the step the hold refused, so nothing waits for a room', () => {
      const tracker = play(
        ['[HP=143/MA=29]:', { send: 'ne' }, 'You are flat on your back!'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        knockdownLore()
      );
      expect(tracker.current.afflictions.held).toBe('yes');
      expect(tracker.pendingMoves).toBe(0);
    });

    /*
     * A buff landing mid-step refuses nothing, and taking its move would hand
     * the room that *is* coming to the wrong expectation — the one position
     * loss in 113 recorded sessions was exactly that.
     */
    it('leaves the step alone for an onset the realm does not call a hold', () => {
      const tracker = play(
        ['[HP=143/MA=29]:', { send: 'ne' }, 'You feel lucky!'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        knockdownLore()
      );
      expect(tracker.current.afflictions.held).toBe('unknown');
      expect(tracker.pendingMoves).toBe(1);
    });

    /*
     * `You are held!` is the literal `CheckForHoldPerson` falls back to when
     * the ability is on the character but no active effect carries a sentence
     * to print. Fixed in the server's code, so it is a pattern and needs no
     * realm at all.
     */
    it('reads the server’s own fallback sentence with no realm loaded', () => {
      const tracker = play(['[HP=143/MA=29]:', 'You are held!']);
      expect(tracker.current.afflictions.held).toBe('yes');
    });

    /*
     * Stock MajorMUD answers a held move in a sentence of its own (yang's
     * wire, 2026-11-18). Unread, the run's `ne` stayed pending and the
     * teleport waited behind it.
     */
    it('consumes the step `You can’t seem to move anywhere!` refused', () => {
      const tracker = play(['[HP=49/KAI=16]:', { send: 'ne' }, "You can't seem to move anywhere!"]);
      expect(tracker.current.afflictions.held).toBe('yes');
      expect(tracker.pendingMoves).toBe(0);
    });

    /*
     * The release that needs no sentence, for the realm that ships a
     * twenty-first hold the table does not pair. A held character is refused
     * before it moves, so a step that *landed* is proof the hold was over.
     */
    it('lets go on a step that landed, whatever the wire said', () => {
      const tracker = play(
        [
          '[HP=143/MA=29]:',
          'You are flat on your back!',
          { send: 'ne' },
          'Dragon\u2019s Teeth Hills',
          'Obvious exits: west, northeast',
          '[HP=144/MA=25]:'
        ],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        knockdownLore()
      );
      expect(tracker.current.afflictions.held).toBe('no');
    });
  });

  it('reads the disease, and not somebody else’s', () => {
    const tracker = play([
      '[HP=34]:',
      'SandTiger is inflicted with a hideous rotting disease!',
      'You are inflicted with a hideous rotting disease!',
      'The disease dies down.'
    ]);
    expect(tracker.current.afflictions.diseased).toBe('no');
  });

  /*
   * todo 02's second half: *"blind is also kind of a special case, if you get
   * a room you know you can see, so likely blind can be removed."*
   *
   * The server does not describe a room to a blind character — a look, a peek
   * and a move are all answered with `You are blind.` and no room, which is
   * what `room-unseen` above reads. So a completed room block is the wire
   * stating sight, and it is the backstop for every ending the client cannot
   * read: a stop sentence no table holds, somebody else's cure, a condition
   * that lapsed while the socket was down.
   */
  it('reads a room it could see as proof the blindness is over', () => {
    const tracker = play([
      '[HP=148/MA=24]:',
      'You are blind!',
      '[HP=148/MA=24]:',
      'Crypt, Shadowed Hall',
      'Obvious exits: north, east, west'
    ]);
    expect(tracker.current.afflictions.blind).toBe('no');
  });

  /* And a room says nothing about a condition nobody stated: `unknown` is not
     moved, or the first room of every session would change the flag for every
     character nobody has ever blinded. */
  it('leaves an unstated blindness unknown', () => {
    const tracker = play([
      '[HP=148/MA=24]:',
      'Crypt, Shadowed Hall',
      'Obvious exits: north, east, west'
    ]);
    expect(tracker.current.afflictions.blind).toBe('unknown');
  });

  it('forgets on leaving the realm', () => {
    const tracker = play(['[HP=34]:', 'You are blind.']);
    expect(tracker.current.afflictions.blind).toBe('yes');
    tracker.leaveRealm();
    expect(tracker.current.afflictions.blind).toBe('unknown');
  });
});

/*
 * The duration spells the wire has confirmed on this character. The cast
 * confirmation is the one onset signal the wire frames and names — the
 * per-spell onset sentences are unenumerable realm message data — and the
 * wear-off frames end it.
 */
describe('the duration spells confirmed on this character', () => {
  /** A realm that knows one duration spell and one instant one. */
  function spellWorld(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-spells-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 5,
      source: 'test',
      rooms: 0,
      generatedAt: 'x',
      spells: [
        { id: 1, n: 'bless', short: 'bls', mana: 5, dur: 100 },
        { id: 2, n: 'minor healing', short: 'mihe', mana: 4 }
      ]
    });
    fs.writeFileSync(file, zlib.gzipSync(header + '\n'));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  it('is established by the cast confirmation and ended by the wear-off', () => {
    const tracker = play(['[HP=34]:', 'You cast bless on yourself!']);
    expect(tracker.current.buffs).toHaveLength(1);
    expect(tracker.current.buffs[0]).toMatchObject({ spell: 'bless', by: null });
    const gone = play([
      '[HP=34]:',
      'You cast bless on yourself!',
      'The effects of bless wear off!'
    ]);
    expect(gone.current.buffs).toEqual([]);
  });

  /*
   * The kai vocabulary: no `cast`, no target, and the ending names the power.
   * Both powers sat off this list for a whole session while `Blessings`
   * recast them every thirty seconds (2026-09-04).
   */
  it("is established by a kai power's own confirmation and ended by its stop", () => {
    const up = play([
      '[HP=334/KAI=9]:',
      'You use your knowledge of pressure points!',
      'You are using pressure points!',
      'You invoke the way of the tiger.',
      'You feel ferocious!'
    ]);
    expect(up.current.buffs.map((buff) => buff.spell)).toEqual([
      'pressure points',
      'way of the tiger'
    ]);
    // The ending is the power's own sentence, read from the table rather than a frame.
    const table = spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'pressure points',
          start: 'You are using pressure points!',
          stop: 'You stop using pressure points.'
        }
      ]),
      new SpellMessageBook()
    );
    const down = play(
      [
        '[HP=334/KAI=9]:',
        'You use your knowledge of pressure points!',
        'You invoke the way of the tiger.',
        'You stop using pressure points.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      table
    );
    expect(down.current.buffs.map((buff) => buff.spell)).toEqual(['way of the tiger']);
  });

  /*
   * todo 02, 2026-09-06: *"it doesnt detect blind wearing off ... in this case
   * it is the mummys curse that causes blind and it wore off but it didnt
   * remove blind."*
   *
   * The mummy's breath is spell 84 of `spell-messages.csv`: it **starts** with
   * `You are blind!` and **stops** with a sentence naming the breath and not
   * the condition. So the onset reached `afflictions.blind` through
   * `user-blinded` and the ending reached the buff case, where nothing on
   * `buffs` matched — and the flag stayed `yes` for the session, holding a
   * seventeen-step route with *Blind; waiting here until you can see again.*
   */
  it("clears the condition a wear-off's own start turned on", () => {
    const table = spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'breathes',
          start: 'You are blind!',
          stop: "The effects of the mummy's breath wears off!"
        }
      ]),
      new SpellMessageBook()
    );
    const blind = play(
      ['[HP=148/MA=24]:', 'The small mummy breathes on you!', 'You are blind!'],
      undefined,
      undefined,
      undefined,
      undefined,
      table
    );
    expect(blind.current.afflictions.blind).toBe('yes');

    const over = play(
      [
        '[HP=148/MA=24]:',
        'The small mummy breathes on you!',
        'You are blind!',
        "The effects of the mummy's breath wears off!"
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      table
    );
    expect(over.current.afflictions.blind).toBe('no');
  });

  /*
   * And it does not read every wear-off as a cure. An ordinary blessing's
   * start is flavour text that turns nothing on, so the condition is left
   * exactly where it was — which is the positive control for the case above:
   * a reducer that cleared `blind` on any wear-off at all would pass that one
   * perfectly.
   */
  it('leaves a condition alone when the wear-off starts nothing', () => {
    const table = spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'protection from evil',
          start: 'You feel safe from evil!',
          stop: 'You no longer feel safe from evil!'
        }
      ]),
      new SpellMessageBook()
    );
    const still = play(
      [
        '[HP=148/MA=24]:',
        'You are blind!',
        'You cast protection from evil, and Festus is surrounded in a white glow!',
        'You no longer feel safe from evil!'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      table
    );
    expect(still.current.afflictions.blind).toBe('yes');
    expect(still.current.buffs).toEqual([]);
  });

  it('records who blessed this character, for the wear-off notification', () => {
    const tracker = play(['[HP=34]:', 'Naji casts bless on you!']);
    expect(tracker.current.buffs[0]).toMatchObject({ spell: 'bless', by: 'Naji' });
  });

  it('tracks neither an instant amount nor a cast on somebody else', () => {
    const tracker = play([
      '[HP=34]:',
      'You cast major healing on yourself, healing 16 damage!',
      'Naji casts mend on Naji!',
      'You cast bless on Sir!'
    ]);
    expect(tracker.current.buffs).toEqual([]);
  });

  /*
   * The pre-cast announcement is not the confirmation: the cast can still
   * fizzle, and a buff recorded from it is a shield believed up for the whole
   * fallback clock while it may never have landed.
   */
  it('does not establish a buff from a moves-to-cast announcement', () => {
    const tracker = play([
      '[HP=34]:',
      'Name: Vaelor    Lives/CP: 3/12',
      '[HP=34]:',
      'Naji moves to cast bless upon Vaelor.'
    ]);
    expect(tracker.current.name).toBe('Vaelor');
    expect(tracker.current.buffs).toEqual([]);
  });

  it('refreshes a recast rather than listing it twice', () => {
    const tracker = play([
      '[HP=34]:',
      'You cast bless on yourself!',
      'You cast bless on yourself!'
    ]);
    expect(tracker.current.buffs).toHaveLength(1);
  });

  it('asks the realm whether the spell lasts, where the realm can say', () => {
    // The realm states a duration: tracked.
    expect(
      play(['[HP=34]:', 'You cast bless on yourself!'], spellWorld()).current.buffs
    ).toHaveLength(1);
    // The realm knows the spell and states none: an instant, not a buff.
    expect(
      play(['[HP=34]:', 'You cast minor healing on yourself!'], spellWorld()).current.buffs
    ).toEqual([]);
    // A spell the realm cannot name is kept — a derivative realm's buff is
    // still a buff, and the fallback clock bounds its life.
    expect(
      play(['[HP=34]:', 'You cast strange glow on yourself!'], spellWorld()).current.buffs
    ).toHaveLength(1);
  });

  it('matches a wear-off through the realm table, so two spellings are one spell', () => {
    const tracker = play(
      ['[HP=34]:', 'You cast bls on yourself!', 'The effects of bless wear off!'],
      spellWorld()
    );
    expect(tracker.current.buffs).toEqual([]);
  });

  it('leaves the list alone for a wear-off naming nothing on it', () => {
    const tracker = play([
      '[HP=34]:',
      'You cast bless on yourself!',
      "The effects of the mummy's curse wears off!"
    ]);
    expect(tracker.current.buffs).toHaveLength(1);
  });

  it('dies with the character, and does not survive leaving the realm', () => {
    const dead = play(['[HP=34]:', 'You cast bless on yourself!', 'You have been killed!']);
    expect(dead.current.buffs).toEqual([]);
    const left = play(['[HP=34]:', 'You cast bless on yourself!']);
    expect(left.current.buffs).toHaveLength(1);
    left.leaveRealm();
    expect(left.current.buffs).toEqual([]);
  });
});

/*
 * The spell message table: the server's own sentence for each effect landing
 * and ending, keyed by spell, and what the wire teaches where the table is
 * silent. Reported 2026-09-04 as two kai powers recast every thirty seconds:
 * the powers' sentences matched no frame, so nothing put them on this list
 * or took them off it.
 */
describe('the spell message table and what it teaches', () => {
  const SHEET = [
    'Name: Vaelor                           Lives/CP:     41/0',
    'Race: Half-Ogre   Exp: 40077160        Perception:     68',
    'Class: Mystic     Level: 28            Stealth:       101',
    'Hits:   334/334   Armour Class:   0/32 Thievery:        0',
    'Kai:      2/27                         Traps:           0',
    '                                       Picklocks:       0',
    'Strength:  100    Agility: 80          Tracking:        0',
    'Intellect: 60     Health:  85          Martial Arts:  166',
    'Willpower: 30     Charm:   60          MagicRes:       52'
  ];
  /** The `st` sheet with the given effect lines at its foot, terminated by the prompt. */
  const sheet = (...tail: string[]): string[] => [...SHEET, ...tail, '[HP=334/KAI=2]:'];

  /** An effect ledger that remembers, as `RealmLore`'s does, without a file. */
  function ledger(): EffectLedger & { rows: Map<string, LearnedEffect> } {
    const rows = new Map<string, LearnedEffect>();
    return {
      rows,
      seen: (text) => rows.get(effectKey(text)) ?? null,
      lasting: (text, lasting, at) => {
        const held = rows.get(effectKey(text));
        rows.set(effectKey(text), { ...held, text: text.trim(), at: held?.at ?? at, lasting });
      },
      causes: (text, condition, verdict) => {
        const held = rows.get(effectKey(text));
        if (!held || held.lasting !== 'yes') return;
        const causes = { ...held.causes };
        if (verdict === null) delete causes[condition];
        else if (causes[condition] !== 'confirmed') causes[condition] = verdict;
        const next: LearnedEffect = { ...held };
        if (Object.keys(causes).length > 0) next.causes = causes;
        else delete next.causes;
        rows.set(effectKey(text), next);
      }
    };
  }

  function table(): {
    lore: SpellLore;
    effects: ReturnType<typeof ledger>;
    taught: Array<{ spell: string; kind: SpellMessageKind; text: string }>;
    forgot: Array<{ spell: string; kind: SpellMessageKind }>;
  } {
    const taught: Array<{ spell: string; kind: SpellMessageKind; text: string }> = [];
    const forgot: Array<{ spell: string; kind: SpellMessageKind }> = [];
    const effects = ledger();
    const shipped = SpellMessageBook.fromRows([
      {
        spell: 'way of the tiger',
        start: 'You feel ferocious!',
        stop: 'The effects of way of the tiger wear off!'
      },
      {
        spell: 'pressure points',
        start: 'You are using pressure points!',
        stop: 'You stop using pressure points.'
      },
      { spell: 'speed', start: 'You feel fast!', stop: 'You slow down.' },
      { spell: 'way of the mantis', start: 'You feel fast!', stop: 'You slow down.' },
      { spell: 'bless', start: 'You feel lucky!', stop: 'The effects of bless wear off!' },
      { spell: 'chant', start: 'You feel lucky!', stop: 'The effects of bless wear off!' }
    ]);
    const lore = spellLoreOf(shipped, new SpellMessageBook(), {
      learned: (spell, kind, text) => taught.push({ spell, kind, text }),
      unlearned: (spell, kind) => forgot.push({ spell, kind }),
      effects
    });
    return { lore, effects, taught, forgot };
  }
  const names = (tracker: CharacterTracker): string[] =>
    tracker.current.buffs.map((buff) => buff.spell);

  it('establishes a buff from the table’s own sentence, with no cast in front of it', () => {
    const { lore } = table();
    const tracker = play(
      ['[HP=34]:', 'You are using pressure points!'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(names(tracker)).toEqual(['pressure points']);
    // The sheet restating it a minute later changes nothing, least of all when it was applied.
    const restated = play(
      [
        '[HP=34]:',
        'You are using pressure points!',
        { wait: 60_000 },
        'You are using pressure points!'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(restated.current.buffs).toHaveLength(1);
    expect(restated.current.buffs[0]!.appliedAt).toBe(tracker.current.buffs[0]!.appliedAt);
  });

  it('ends a buff by its own sentence, whatever shape the sentence has', () => {
    const { lore } = table();
    const tracker = play(
      ['[HP=34]:', 'You cast speed on yourself!', { wait: 30_000 }, 'You slow down.'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(tracker.current.buffs).toEqual([]);
  });

  it('keeps every spell a shared sentence could mean as candidates', () => {
    const { lore } = table();
    const tracker = play(
      ['[HP=34]:', 'You feel lucky!'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(tracker.current.buffs).toHaveLength(1);
    expect(tracker.current.buffs[0]).toMatchObject({ spell: 'bless', candidates: ['chant'] });
    // The cast a moment before names which, and no candidates are kept.
    const cast = play(
      ['[HP=34]:', 'You cast chant on yourself!', 'You feel lucky!'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(cast.current.buffs).toHaveLength(1);
    expect(cast.current.buffs[0]!.spell).toBe('chant');
    expect(cast.current.buffs[0]!.candidates).toBeUndefined();
    // And the shared ending ends it under either name.
    const gone = play(
      ['[HP=34]:', 'You feel lucky!', 'The effects of bless wear off!'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(gone.current.buffs).toEqual([]);
  });

  it('reads the stat sheet as the listing of what is up', () => {
    const { lore } = table();
    const tracker = play(
      [
        '[HP=34]:',
        'You cast bless on yourself!',
        'You feel lucky!',
        'You cast strange glow on yourself!',
        { wait: 120_000 },
        ...sheet('You feel ferocious!')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    // bless: its start is known and the sheet did not print it — gone.
    // strange glow: nothing knows its start, so the sheet cannot judge it — kept.
    // way of the tiger: on the sheet, on the list.
    expect(names(tracker).sort()).toEqual(['strange glow', 'way of the tiger']);
  });

  it('learns the start of a spell the table lacks from the cast it follows', () => {
    const { lore, taught } = table();
    play(
      ['[HP=34]:', 'You cast strange glow on yourself!', 'You shimmer with a strange light.'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(taught).toEqual([
      { spell: 'strange glow', kind: 'start', text: 'You shimmer with a strange light.' }
    ]);
    // Learned, the sentence establishes the buff on its own — and the sheet can now judge it.
    const later = play(
      ['[HP=34]:', 'You shimmer with a strange light.', { wait: 60_000 }, ...sheet()],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(later.current.buffs).toEqual([]);
  });

  /*
   * The line naming the thug is nobody's lesson, and a line ten seconds after
   * the cast is not its onset — it is, by the single-suspect rule, taken for
   * the ending of the one buff whose ending nobody knows, which is what the
   * next `st` sheet exists to confirm or take back.
   */
  it('does not learn a start from a line that arrives long after the cast, or that names somebody', () => {
    const { lore, taught } = table();
    play(
      [
        'Town Square',
        'Also here: thug.',
        'Obvious exits: north',
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'The thug nods.',
        { wait: 10_000 },
        'You shimmer with a strange light.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(taught.filter((lesson) => lesson.kind === 'start')).toEqual([]);
    expect(taught.map((lesson) => lesson.text)).not.toContain('The thug nods.');
  });

  it('learns the one unknown ending when one such buff is up, and acts on it', () => {
    const { lore, taught } = table();
    const tracker = play(
      [
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 60_000 },
        'The strange light fades.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(taught.map((lesson) => `${lesson.kind}: ${lesson.text}`)).toEqual([
      'start: You shimmer with a strange light.',
      'stop: The strange light fades.'
    ]);
    expect(tracker.current.buffs).toEqual([]);
  });

  it('holds an ending against several suspects until the sheet says which', () => {
    const { lore, taught } = table();
    const tracker = play(
      [
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 5_000 },
        'You cast odd hum on yourself!',
        'You hum oddly.',
        { wait: 60_000 },
        'The strange light fades.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    // Two buffs with unknown endings: nothing is concluded yet.
    expect(names(tracker).sort()).toEqual(['odd hum', 'strange glow']);
    expect(taught.filter((lesson) => lesson.kind === 'stop')).toEqual([]);

    const settled = play(
      [
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 5_000 },
        'You cast odd hum on yourself!',
        'You hum oddly.',
        { wait: 60_000 },
        'The strange light fades.',
        { wait: 2_000 },
        ...sheet('You hum oddly.')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    // The sheet still lists odd hum, so the sentence was not its ending; it has
    // stopped listing strange glow, whose start it knows — that is the one.
    expect(names(settled)).toEqual(['odd hum']);
    expect(taught.filter((lesson) => lesson.kind === 'stop')).toEqual([
      { spell: 'strange glow', kind: 'stop', text: 'The strange light fades.' }
    ]);
  });

  it('takes back a learned ending the sheet contradicts', () => {
    const { lore, taught, forgot } = table();
    const tracker = play(
      [
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 60_000 },
        'The room grows quiet.',
        { wait: 5_000 },
        ...sheet('You shimmer with a strange light.')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(taught.some((lesson) => lesson.text === 'The room grows quiet.')).toBe(true);
    expect(forgot).toEqual([{ spell: 'strange glow', kind: 'stop' }]);
    expect(lore.stopOf('strange glow')).toBeNull();
    expect(names(tracker)).toEqual(['strange glow']);
  });

  /*
   * An effect somebody *else* landed, which the learning here could never see
   * before (todo 00, 2026-09-12): it matches no frame, follows no cast of this
   * character's, and names no spell any table on disk holds. The stat sheet is
   * what answers for it — the server prints every timed effect's own landing
   * line on the sheet, friend or foe alike — so the sentence is the identity
   * and the sheet is the listing that maintains it.
   */
  it('learns an effect nobody cast on the sheet that reprints it', () => {
    const { lore, effects } = table();
    const tracker = play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(effects.seen('You are enveloped in a green jelly!')?.lasting).toBe('yes');
    expect(names(tracker)).toEqual(['effect: You are enveloped in a green jelly!']);
    // And it is the realm's from now on: the sentence reads as that effect's
    // start without a sheet in front of it.
    expect(lore.match('You are enveloped in a green jelly!')?.starts).toEqual([
      'effect: you are enveloped in a green jelly!'
    ]);
  });

  /*
   * Brackle's `st` on 2026-12-23: the party rank printed among the effects was
   * kept as one and suspected of poisoning him. The jelly is the control.
   */
  it('takes the party rank on the sheet for a rank and never an effect', () => {
    const { lore, effects } = table();
    const rank = 'You are in the front rank of your group.';
    const tracker = play(
      [
        '[HP=334/KAI=2]:',
        'You feel ill.',
        ...sheet(),
        'The following people are in your travel party:',
        '  Vaelor                        (Mystic)    [K: 7%]  [H:100%]  - Backrank',
        '  Soul                          (Paladin)   [M:100%] [H:100%]  - Backrank',
        '[HP=334/KAI=2]:',
        ...sheet(rank, 'You are enveloped in a green jelly!')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(names(tracker)).toEqual(['effect: You are enveloped in a green jelly!']);
    expect(effects.seen(rank)).toBeNull();
    expect(tracker.current.party.members.map((member) => member.rank)).toEqual(['front', 'back']);
  });

  it('learns its ending from the one sentence left unclaimed while it is up', () => {
    const { lore, taught } = table();
    const tracker = play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!'),
        { wait: 60_000 },
        'The green jelly dissolves.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(names(tracker)).toEqual([]);
    expect(taught).toContainEqual({
      spell: 'effect: You are enveloped in a green jelly!',
      kind: 'stop',
      text: 'The green jelly dissolves.'
    });
  });

  /*
   * What the effect *does*, deduced — the whole of the evidence, and the bar
   * for acting on it. A suspicion is written down; only the effect and the
   * condition ending together turns it into the verdict that clears a flag.
   */
  it('suspects an unnameable effect of the condition nothing else explains', () => {
    const { lore, effects } = table();
    play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!'),
        'Poison burns through your veins!'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(effects.seen('You are enveloped in a green jelly!')?.causes).toEqual({
      poisoned: 'suspected'
    });
  });

  it('confirms it when the effect and the condition end together, and clears the flag after', () => {
    const { lore, effects } = table();
    const first = play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!'),
        'Poison burns through your veins!',
        { wait: 60_000 },
        'The green jelly dissolves.',
        'The dizzying poison runs its course.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(first.current.afflictions.poisoned).toBe('no');
    expect(effects.seen('You are enveloped in a green jelly!')?.causes).toEqual({
      poisoned: 'confirmed'
    });

    /*
     * And the next time, the ending alone is enough — which is the deadlock
     * this exists to break: the poison flag came off on the effect's own
     * sentence, with nothing else said about it.
     */
    const second = play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        'Poison burns through your veins!',
        { wait: 60_000 },
        'The green jelly dissolves.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(second.current.afflictions.poisoned).toBe('no');
  });

  it('drops the suspicion when the condition ends while the effect is still up', () => {
    const { lore, effects } = table();
    play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!'),
        'Poison burns through your veins!',
        { wait: 10_000 },
        'The dizzying poison runs its course.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    // The jelly is still on the list and the poison has gone: the two are
    // unrelated, and a suspicion the wire contradicted is not a weaker one.
    expect(effects.seen('You are enveloped in a green jelly!')?.causes).toBeUndefined();
  });

  it('suspects nothing while a named spell already explains the condition', () => {
    const { lore, effects } = table();
    play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!'),
        'You are blind!'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    // Blindness is not poison and nothing named is up for it either, so the
    // jelly is suspected of that one instead — the deduction is per condition.
    expect(effects.seen('You are enveloped in a green jelly!')?.causes).toEqual({
      blind: 'suspected'
    });
  });

  it('never reads a line of the sheet as an ending', () => {
    const { lore } = table();
    /*
     * The sheet's lines arrive twice — once each as their own block, then
     * again as the batch — and one of them saying an effect is up must not be
     * read as the end of the one buff whose ending nobody knows.
     */
    const tracker = play(
      [
        '[HP=334/KAI=2]:',
        'You cast odd hum on yourself!',
        ...sheet('You are enveloped in a green jelly!')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(names(tracker)).toContain('odd hum');
  });

  /*
   * Todo 33: `ar mace` on orohost printed the heavy line after the equip and
   * the client spent an `st` on it, then wrote it down as no lasting effect.
   * The control is an unclaimed sentence in the same place, which does ask.
   */
  it('wants no stat sheet for the equip reply’s heavy line', () => {
    const { lore } = table();
    const opening = [
      '[HP=34]:',
      'You cast strange glow on yourself!',
      'You shimmer with a strange light.',
      { wait: 60_000 },
      'You are now holding platinum mace.'
    ];
    const heavy = play(
      [...opening, 'This weapon feels heavy in your hands.'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(heavy.takeSheetRequest()).toBe(false);
    const control = play(
      [...opening, 'The strange light fades.'],
      undefined,
      undefined,
      undefined,
      undefined,
      table().lore
    );
    expect(control.takeSheetRequest()).toBe(true);
  });

  it('wants the stat sheet only when a sheet could settle the question', () => {
    const { lore } = table();
    // A learned start means the sheet would print it: one buff, one unknown ending — ask.
    const single = play(
      [
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 60_000 },
        'The strange light fades.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(single.takeSheetRequest()).toBe(true);
    // Taken once.
    expect(single.takeSheetRequest()).toBe(false);

    /*
     * Nothing knows this buff's start, so no sheet could say whether *it* is
     * gone — but the sheet can still say whether the sentence that arrived is
     * an effect of its own, which is a question nothing else answers (todo
     * 00). So it is asked, and then it is settled for good: the sheet comes
     * back without the sentence, the realm writes down that it is no lasting
     * effect, and the next sighting asks nothing.
     */
    const { lore: second, effects } = table();
    const blind = play(
      [
        '[HP=34]:',
        'You cast odd hum on yourself!',
        { wait: 60_000 },
        'The hum dies away.',
        ...sheet()
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      second
    );
    expect(blind.takeSheetRequest()).toBe(true);
    expect(effects.seen('The hum dies away.')?.lasting).toBe('no');

    // Same realm, same sentence, a session later: the question is answered.
    const again = play(
      ['[HP=34]:', 'You cast odd hum on yourself!', { wait: 60_000 }, 'The hum dies away.'],
      undefined,
      undefined,
      undefined,
      undefined,
      second
    );
    expect(again.takeSheetRequest()).toBe(false);

    // A line naming somebody in the room is nobody's question.
    const emote = play(
      [
        'Town Square',
        'Also here: thug.',
        'Obvious exits: north',
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 60_000 },
        'The thug nods.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(emote.takeSheetRequest()).toBe(false);
  });

  /*
   * A line inside a listing is nobody's question either (2026-09-12). The `i`
   * listing's keys row and the `pro` listing's last line both have the shape,
   * both reach the tracker typed `unknown` — every line of a batch does — and
   * both were suspected, spent one `st` between them (`src: automation` in the
   * capture) and were written down as no lasting effect, out loud. The same
   * sentence on its own, with nothing collecting, is still the question.
   */
  /*
   * `You giggle loudly!` fits the effect shape exactly, and did cost a sheet
   * (live, 2026-09-12). With the action table shipped it is conversation and
   * asks for nothing; without it the sheet is still the question, which is
   * the control.
   */
  it('does not take an emote for an effect, nor an aimed one for a swing', () => {
    const lines = [
      '[HP=34]:',
      'You giggle loudly!',
      'Soul giggles loudly at you!',
      'You giggle at Soul!',
      'Galen winks at angry chimera!'
    ];
    const bare = play(lines);
    expect(bare.takeSheetRequest()).toBe(true);
    // The aimed forms fit the miss frames: this character was fighting a
    // *player*, and a wink put two names in the room.
    expect(bare.current.combat.target).toBe('Soul');
    const present = (tracker: CharacterTracker): string[] =>
      tracker.current.room.occupants.map((who) => who.name);
    expect(present(bare)).toEqual(['Galen', 'angry chimera']);

    const read = play(lines, undefined, undefined, undefined, undefined, undefined, shipped());
    expect(read.takeSheetRequest()).toBe(false);
    expect(read.current.combat.target).toBeNull();
    expect(present(read)).toEqual([]);
  });

  it('does not take a line inside a listing for an effect', () => {
    const { lore } = table();
    const inventory = play(
      [
        '[HP=34]:',
        'You are carrying 1 runic coin, visored greathelm (Head), shimmering longsword (Weapon Hand)',
        'You have no keys.',
        'Wealth: 1081100 copper farthings',
        'Encumbrance: 2525/4800 - Medium [52%]',
        '[HP=34]:'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(inventory.takeSheetRequest()).toBe(false);

    const profile = play(
      [
        '[HP=34]:',
        'Player ID:           187',
        'Location:            9,719',
        'Recover Password:    Off',
        'You do not have a suicide password set.',
        'Recent Deaths:',
        '9/9/2026 9:55 PM - Festus - 1/2372',
        '[HP=34]:'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(profile.takeSheetRequest()).toBe(false);

    // The control: the same sentence with nothing collecting is a candidate.
    const alone = play(
      ['[HP=34]:', 'You do not have a suicide password set.'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(alone.takeSheetRequest()).toBe(true);
  });

  it('measures a duration only from an ending it recognised', () => {
    const { lore } = table();
    const durations: Record<string, number> = {};
    const tracker = new CharacterTracker(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    tracker.useBelongings({
      ...NO_BELONGINGS,
      rememberSpellDuration: (spell, seconds) => {
        durations[spell] = seconds;
      }
    });
    const classifier = new Classifier(undefined, (text) => lore.match(text));
    let at = 1_700_000_000_000;
    const feed = (plain: string, after = 1): void => {
      at += after;
      const { block, batch } = classifier.classify({
        seq: at,
        at,
        text: plain,
        plain,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    };
    feed('[HP=34]:');
    feed('You cast speed on yourself!');
    feed('You cast strange glow on yourself!');
    feed('You shimmer with a strange light.');
    feed('You slow down.', 60_000);
    feed('The strange light fades.', 10_000);
    expect(Object.keys(durations)).toEqual(['speed']);
    expect(durations['speed']).toBeCloseTo(60, 0);
  });

  /*
   * MajorMUD's `st` prints `You feel safe from evil!` with no countdown
   * (rayzormajor, OCI, 2026-12-23), so the client counts one from its own
   * cast and the duration measured from the last. Asked before each line is
   * applied, as `Marks` asks on a line's way to the console.
   */
  describe("a sheet line's time left", () => {
    function sheetPlay() {
      const { lore } = table();
      const durations: Record<string, number> = {};
      const tracker = new CharacterTracker(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        lore
      );
      tracker.useBelongings({
        ...NO_BELONGINGS,
        rememberSpellDuration: (spell, seconds) => {
          durations[spell.toLowerCase()] = seconds;
        },
        recallSpellDuration: (spell) => durations[spell.toLowerCase()] ?? null
      });
      const classifier = new Classifier(undefined, (text) => lore.match(text));
      let at = 1_700_000_000_000;
      /** Applies a line and answers the time left asked just before it. */
      const feed = (plain: string, after = 1): number | null => {
        at += after;
        const left = tracker.sheetTimeLeft(plain, at)?.seconds ?? null;
        const { block, batch } = classifier.classify({
          seq: at,
          at,
          text: plain,
          plain,
          terminator: 'newline'
        });
        tracker.apply(block);
        if (batch) tracker.apply(batch, batch.rows);
        return left;
      };
      /** The sheet, the first line `after` ms on, answering each effect line's time left. */
      const st = (effects: string[], after: number): Array<number | null> => {
        feed(SHEET[0] ?? '', after);
        for (const line of SHEET.slice(1)) feed(line);
        const lefts = effects.map((line) => feed(line));
        feed('[HP=334/KAI=2]:');
        return lefts;
      };
      return { feed, st, durations };
    }

    it('is counted from the cast and the measured duration, as left when the line came', () => {
      const { feed, st, durations } = sheetPlay();
      feed('[HP=334/KAI=2]:');
      feed('You cast pressure points on yourself!');
      feed('You stop using pressure points.', 150_000);
      expect(durations['pressure points']).toBeCloseTo(150, 0);
      feed('You cast pressure points on yourself!');
      const [left] = st(['You are using pressure points!'], 40_000);
      expect(left).toBeCloseTo(110, 0);
      // Outside the sheet the same sentence is the spell landing, and gets none.
      expect(feed('You are using pressure points!')).toBeNull();
    });

    it('is not counted without a measurement, or for a party member’s cast', () => {
      const unmeasured = sheetPlay();
      unmeasured.feed('[HP=334/KAI=2]:');
      unmeasured.feed('You cast pressure points on yourself!');
      expect(unmeasured.st(['You are using pressure points!'], 40_000)).toEqual([null]);

      const theirs = sheetPlay();
      theirs.feed('[HP=334/KAI=2]:');
      theirs.feed('You cast pressure points on yourself!');
      theirs.feed('You stop using pressure points.', 150_000);
      // The positive control: this character's own cast is counted.
      theirs.feed('You cast pressure points on yourself!');
      expect(theirs.st(['You are using pressure points!'], 40_000)[0]).toBeCloseTo(110, 0);
      theirs.feed('Naji casts pressure points on you!');
      expect(theirs.st(['You are using pressure points!'], 1_000)).toEqual([null]);
    });

    it('is not counted past the measured duration, or where the server printed its own', () => {
      const { feed, st } = sheetPlay();
      feed('[HP=334/KAI=2]:');
      feed('You cast pressure points on yourself!');
      feed('You stop using pressure points.', 150_000);
      feed('You cast pressure points on yourself!');
      expect(st(['You are using pressure points! (90s)'], 40_000)).toEqual([null]);
      expect(st(['You are using pressure points!'], 200_000)).toEqual([null]);
    });
  });
});

/*
 * The spellbook: what the `sp` / `pow` listing said this character knows.
 * Wire shapes from `npm run probe:spellbook` (2026-09-01). The listing is
 * authoritative — it replaces the whole book — and null is *never read*,
 * which is not the same as knowing nothing.
 */
describe('the spellbook', () => {
  const powers = [
    '[HP=334/KAI=27]:',
    'You have the following powers:',
    'Level Kai  Short Spell Name',
    '  2   1    swan  way of the swan',
    ' 10   6    mant  way of the mantis',
    '[HP=334/KAI=27]:'
  ];

  it('starts unread, and unread is not empty', () => {
    expect(play(['[HP=34]:']).current.spellbook).toBeNull();
  });

  /*
   * And the other half of that distinction, which is the whole of todo 15:
   * `You have no spells.` is the *answer* a Warrior or a Ninja gets, printed
   * by the same command as the listing (`SpellsCommand.cs:40` is the `else` of
   * the branch that prints it). Read as nothing, the client was left saying it
   * had never asked — a false statement rather than a missing one, and the one
   * state `Belongings` keeps null to mean.
   */
  it('reads an empty book as empty, not as unread', () => {
    const tracker = play(['[HP=34]:', 'You have no spells.']);
    expect(tracker.current.spellbook).toEqual([]);
    expect(tracker.current.spellbook).not.toBeNull();
  });

  it('takes the resource word off the empty answer too', () => {
    expect(play(['[HP=334]:', 'You have no powers.']).current.vitals.manaType).toBe('KAI');
    expect(play(['[HP=34]:', 'You have no spells.']).current.vitals.manaType).toBe('MA');
  });

  /* And a later listing fills an empty book, as it replaces a full one. */
  it('is replaced by a listing that arrives after an empty answer', () => {
    const tracker = play(['[HP=34]:', 'You have no spells.', ...powers]);
    expect(tracker.current.spellbook).toHaveLength(2);
  });

  it('is read whole from the listing, and the header restates the resource', () => {
    const tracker = play(powers);
    expect(tracker.current.spellbook).toEqual([
      { name: 'way of the swan', short: 'swan', level: 2, cost: 1 },
      { name: 'way of the mantis', short: 'mant', level: 10, cost: 6 }
    ]);
    expect(tracker.current.vitals.manaType).toBe('KAI');
  });

  /*
   * A row is anchored by its three leading columns and the name is the rest of
   * the line. `lower portal (uninvited)` is in both shipped realms and its
   * bracket was refused by the old name class, which dropped the row whole.
   */
  it.each(["god's wrath", "banshee's wail", 'thunderstaff-lbol', 'lower portal (uninvited)'])(
    'keeps a spell named %s',
    (name) => {
      const tracker = play([
        'You have the following spells:',
        'Level Mana Short Spell Name',
        '  8   3    agon  agony',
        ` 25   12   gwra  ${name}`,
        '[HP=33/MA=22]:'
      ]);
      expect(tracker.current.spellbook?.map((spell) => spell.name)).toEqual(['agony', name]);
    }
  );

  it.each(['majormud', 'paradigm'])('keeps every castable spell name of %s', (realmName) => {
    const file = path.resolve(`resources/world/${realmName}.jsonl.gz`);
    if (!fs.existsSync(file)) return;
    const names = WorldGraph.load(file)
      .castableSpells()
      .map((spell) => spell.name);
    expect(names.length).toBeGreaterThan(0);
    // The listing's own cap is 64 rows, so a long book is read in pages.
    for (let at = 0; at < names.length; at += 60) {
      const page = names.slice(at, at + 60);
      const tracker = play([
        'You have the following spells:',
        'Level Mana Short Spell Name',
        ...page.map((name, i) => `  ${i + 1}   ${i + 1}    s${i}  ${name}`),
        '[HP=33/MA=22]:'
      ]);
      expect(tracker.current.spellbook?.map((spell) => spell.name)).toEqual(page);
    }
  });

  it('is replaced by the next listing, never merged', () => {
    const tracker = play([
      ...powers,
      'You have the following spells:',
      'Level Mana Short Spell Name',
      '  1   1    harm  harm',
      '[HP=33/MA=22]:'
    ]);
    expect(tracker.current.spellbook).toEqual([{ name: 'harm', short: 'harm', level: 1, cost: 1 }]);
  });

  it('appends a learned power onto a read book, once, and never onto an unread one', () => {
    const learned = play([...powers, 'You have learned a new power way of the owl!']);
    expect(learned.current.spellbook?.at(-1)).toEqual({
      name: 'way of the owl',
      short: null,
      level: null,
      cost: null
    });
    const again = play([
      ...powers,
      'You have learned a new power way of the owl!',
      'You have learned a new power way of the owl!'
    ]);
    expect(again.current.spellbook).toHaveLength(3);
    /*
     * A learn with no listing behind it stays off the state: a book of one
     * would read as "knows nothing else" to everything downstream. The
     * asking routine re-asks instead, and the listing that answers is whole.
     */
    expect(
      play(['[HP=34]:', 'You have learned a new power way of the owl!']).current.spellbook
    ).toBeNull();
  });

  it('reads the resource word off the stat sheet, even where the prompt omits it', () => {
    const tracker = play([
      'Name:   Daytona             Lives/CP: 3/12',
      'Race:   Human      Exp:      1500   Perception:  20',
      'Class:  Mystic     Level:    4      Stealth:     10',
      'Hits:   58/72      Armour Class: 12/3   Thievery:    5',
      'Kai:    27/27      Spellcasting: 0      Traps:       0',
      '[HP=58]: '
    ]);
    expect(tracker.current.vitals.manaType).toBe('KAI');
    expect(tracker.current.vitals.manaMax).toBe(27);
  });
});

/*
 * `stat all`: the server's own arithmetic, kept with what it was computed
 * from. The user's own sheet (Festus on Paradigm, 2026-09-18), typed at a
 * prompt as it was.
 */
describe('the stat all sheet', () => {
  const sheet = [
    '[HP=259/259,MA=49/49]:stat all',
    'Name: Festus                                     Illu:           25',
    'HP Regen:   6/18       AC vs Evil:  68           Cold Resist:     0',
    'MA Regen:   3/3        Shadow:       0           Water Resist:    0',
    'Max HP:    45          Party:        0           Fire Resist:    10',
    'Max Mana:   5          Prev:        10           Stone Resist:    0',
    'Encum:      0          Prgd:         0           Lit Resist:      0',
    '                       vs Good:     58           Dodge:          13',
    '                                                 Crits:           3',
    '                                                 Spell Damage:    0',
    'Attacks:',
    'Type        Swings   Accy   Min   Max   QnD(Total)   Avg/Rnd(+xtra)',
    'Attack       3.584    105     8    25     0(3)            65(67)  ',
    'Bash         1.792    105    22    82                     93(94)  ',
    '[HP=259/259,MA=49/49]:'
  ];

  it('starts unread', () => {
    expect(play(['[HP=34]:']).current.stated).toBeNull();
  });

  it('keeps the figures, and they hold while nothing has moved', () => {
    const state = play(sheet).current;
    expect(state.stated?.[0]).toMatchObject({ healthRegen: 6, restingRegen: 18, manaRegen: 3 });
    expect(statedNow(state)).toMatchObject({
      health: 6,
      attacks: {
        attack: { accuracy: 105, swings: 3.584, crits: 3 },
        bash: { accuracy: 105, swings: 1.792, damage: { min: 22, max: 82 } }
      }
    });
  });
});

/*
 * `abil`: the ability sums, and the only statement of a quest counter that
 * exists on any of the three realms. Wire from this client's own recorded
 * session (2026-09-07, orohost, `2026-09-07_14-46-24_festus.log`).
 */
describe('the ability listing', () => {
  const abil = [
    '[HP=156/MA=4]:',
    'Race',
    'ImmuPoison(21)             100',
    'AC(2)                      50',
    '',
    'Class',
    'Bash(31)                   0',
    '',
    'Worn Items',
    'AC(2)                      510',
    'Stealth(27)                -17',
    '',
    'Spell effects',
    'NotEvil(111)               10',
    '',
    'GrantedAbilities',
    'GoodQuest(126)             4',
    '',
    '[HP=156/MA=4]:'
  ];

  it('starts unread, and unread is not a character with no abilities', () => {
    expect(play(['[HP=34]:']).current.abilities).toBeNull();
  });

  it('states the quest counter the realm gates on', () => {
    const tracker = play(abil);
    expect(tracker.current.abilities?.sums[126]).toBe(4);
  });

  it('sums an id across the sources, as the realm does', () => {
    /*
     * `checkability`, `checkabilityexact` and `testability` each read
     * `Player.GetAbility(id).Sum`, which adds all five containers together —
     * so 50 from the race and 510 from the kit is the 560 the server answers,
     * and reading one section alone would be a different number.
     */
    expect(play(abil).current.abilities?.sums[2]).toBe(560);
  });

  it('keeps the Spell effects section beside the sums, for a rolled spell', () => {
    // Cast Until reads what the spells alone add (`spellEffectSum`), not the 560-style sum.
    expect(play(abil).current.abilities?.spells).toEqual({ 111: 10 });
  });

  /*
   * `abil 145`, the whole answer, from Cretin on Paradigm (OCI,
   * `2026-12-12_03-15-26_cretin.log`, 03:22 UTC).
   */
  const abilOne = [
    'granted: ManaRegen(145)             0005',
    'worn:    ManaRegen(145)             0075',
    'spells:  ManaRegen(145)             0071',
    'race:    ManaRegen(145)             0010',
    '[HP=156/MA=4]:'
  ];
  const listedFlux = [
    ...abil.slice(0, 13),
    'NotEvil(111)               10',
    'ManaRegen(145)             -84',
    ...abil.slice(14)
  ];

  it("takes one ability's spells row over the list's figure, and moves the sum by the difference", () => {
    const tracker = play([...listedFlux, ...abilOne]);
    const abilities = tracker.current.abilities;
    expect(abilities?.spells).toEqual({ 111: 10, 145: 71 });
    // The list summed 145 to -84 from the spells alone: 71 in its place is 71.
    expect(abilities?.sums[145]).toBe(71);
    expect(abilities?.rowsAt?.[145]).toBeGreaterThanOrEqual(abilities?.at ?? Infinity);
    // The list's other rows are as the list left them.
    expect(abilities?.sums[2]).toBe(560);
    expect(abilities?.complete).toBe(true);
  });

  it("keeps one ability's spells row where no list was read, and enumerates nothing else", () => {
    const abilities = play(['[HP=156/MA=4]:', ...abilOne]).current.abilities;
    expect(abilities?.spells).toEqual({ 145: 71 });
    expect(abilities?.sums).toEqual({});
    expect(abilities?.complete).toBe(false);
  });

  /*
   * `abil 94` on Paradigm Game 1 PVE answers the total alone, behind a
   * repaint: Brackle's debug report, 2026-12-22 04:21:44 UTC. His list had
   * JumpKDmg 10 under Worn Items and viper form's roll under Spell effects.
   */
  const wearing = [
    '[HP=978/KAI=63]:',
    'You are carrying padded helm (Head), silver ring (Finger)',
    'You have no keys.',
    'Wealth: 0 copper farthings',
    'Encumbrance: 500/3360 - None [14%]'
  ];
  const listedViper = [
    ...wearing,
    ...abil.slice(0, 9),
    'JumpKDmg(94)               10',
    ...abil.slice(9, 13),
    'JumpKDmg(94)               5',
    ...abil.slice(13)
  ];
  const abilTotal = [
    { send: 'abil 94' },
    'abil 94',
    '',
    'JumpKDmg(94)               14',
    '[HP=978/KAI=63]:'
  ];

  it("reads one ability's total as the spells' share, less the list's other sources", () => {
    const abilities = play([...listedViper, ...abilTotal]).current.abilities;
    expect(abilities?.sums[94]).toBe(14);
    expect(abilities?.spells?.[94]).toBe(4);
    expect(abilities?.rowsAt?.[94]).toBeGreaterThan(abilities?.at ?? Infinity);
    expect(abilities?.sums[2]).toBe(560);
  });

  it('keeps only the sum of a total where no list was read, so the roll stays unread', () => {
    const abilities = play(['[HP=156/MA=4]:', ...abilTotal]).current.abilities;
    expect(abilities?.sums).toEqual({ 94: 14 });
    expect(abilities?.spells?.[94]).toBeUndefined();
    expect(abilities?.rowsAt).toBeUndefined();
  });

  it('keeps only the sum of a total where the gear changed since the list', () => {
    // The ring may have given some of the 10: the list's other sources no longer hold.
    const abilities = play([...listedViper, 'You have removed silver ring.', ...abilTotal]).current
      .abilities;
    expect(abilities?.sums[94]).toBe(14);
    expect(abilities?.spells?.[94]).toBe(5);
    expect(abilities?.rowsAt).toBeUndefined();
  });

  it('splits no later total once one was read under other gear, the ring back on or not', () => {
    const abilities = play([
      ...listedViper,
      'You have removed silver ring.',
      ...abilTotal,
      'You are now wearing silver ring.',
      { send: 'abil 94' },
      'abil 94',
      'JumpKDmg(94)               18'
    ]).current.abilities;
    expect(abilities?.sums[94]).toBe(18);
    expect(abilities?.rowsAt).toBeUndefined();
  });

  it('keeps only the sum of a total where the list was read before any `i`', () => {
    const abilities = play([...listedViper.slice(wearing.length), ...abilTotal]).current.abilities;
    expect(abilities?.sums[94]).toBe(14);
    expect(abilities?.rowsAt).toBeUndefined();
  });

  it('reads a row of the whole list as the list, with no `abil <id>` before it', () => {
    const abilities = play([...listedViper, 'JumpKDmg(94)               14']).current.abilities;
    expect(abilities?.sums[94]).toBe(15);
    expect(abilities?.rowsAt).toBeUndefined();
  });

  it('reads a total only for the id the echo asked about', () => {
    const abilities = play([...listedViper, { send: 'abil 93' }, 'abil 93', 'JumpKDmg(94)  14'])
      .current.abilities;
    expect(abilities?.sums[94]).toBe(15);
  });

  /*
   * OmniverseBBS's own `abil`, rows left out but none changed: Yang, OCI
   * `2026-12-24_16-08-59_yang`, 16:17:35 UTC, and `abil 126` from
   * `2026-12-24_17-20-08_yang`, 19:36:18.
   */
  const omniverse = [
    '[HP=310/KAI=13]:abil',
    '-- Abilities by Source Layer --',
    'Race',
    '    Illu               ( 13)    50',
    '    Rcol               (  3)   -10',
    'Class',
    '    Dodge              ( 34)    25',
    'Worn Items',
    '  oaken staff:',
    '    ClassOk            ( 59)    12',
    '  mithril earrings:',
    '    Crits              ( 58)     5',
    '  head of the orc warlord:',
    '    Del@Maint          (119)     0',
    '    Max Damage         (  4)     1',
    'Spell Effects',
    '    Max Damage         (  4)     5',
    'Granted Abilities',
    '    Coin Handling      (200)    99',
    '    GoodQuest          (126)    13',
    '    Max Damage         (  4)     1',
    '    S.C.               ( 70)     3',
    '[HP=310/KAI=13]:'
  ];
  const omniverseOne = (id: number, name: string, total: number, spells: number) => [
    `${name} (${id})    Total: ${total}`,
    '  Race:           0',
    '  Class:          0',
    '  Worn Items:     0',
    `  Spell Effects:  ${spells}`,
    '  Granted:        13',
    '[HP=313/KAI=18]:'
  ];

  it("reads OmniverseBBS's list, item by item and padded", () => {
    const tracker = play(omniverse);
    expect(tracker.current.abilities).toMatchObject({
      sums: { 13: 50, 3: -10, 34: 25, 59: 12, 58: 5, 119: 0, 4: 7, 200: 99, 126: 13, 70: 3 },
      spells: { 4: 5 },
      complete: true,
      stock: true
    });
    expect(tracker.current.room.name).toBeNull();
  });

  it("reads OmniverseBBS's `abil <id>`: the total, and the spells' share it prints", () => {
    const fresh = play(['[HP=313/KAI=18]:', ...omniverseOne(126, 'GoodQuest', 13, 0)]);
    expect(fresh.current.abilities?.sums).toEqual({ 126: 13 });
    expect(fresh.current.abilities).toMatchObject({ complete: false, stock: true });
    expect(fresh.current.room.name).toBeNull();

    const after = play([...omniverse, ...omniverseOne(4, 'Max Damage', 9, 7)]).current.abilities;
    expect(after?.sums[4]).toBe(9);
    expect(after?.spells?.[4]).toBe(7);
    expect(after?.rowsAt?.[4]).toBeGreaterThanOrEqual(after?.at ?? Infinity);
    expect(after?.sums[126]).toBe(13);
  });

  it('keeps a row printed at zero, which is not the same as an absent id', () => {
    // `failability` turns on whether a modifier exists at all, not on its sum.
    const sums = play(abil).current.abilities?.sums;
    expect(sums?.[31]).toBe(0);
    expect(sums && 31 in sums).toBe(true);
    expect(sums && 999 in sums).toBe(false);
  });

  it('keeps a negative magnitude as the figure it is', () => {
    expect(play(abil).current.abilities?.sums[27]).toBe(-17);
  });

  it('says the whole listing arrived, so an absent id can be read as zero', () => {
    expect(play(abil).current.abilities?.complete).toBe(true);
  });

  it('keeps a listing the server did not finish, and gives up the enumeration', () => {
    /*
     * A regeneration tick repaints the prompt on its own clock, and a repaint
     * terminates a batch — so a listing can close before its last section
     * through nothing being wrong. The rows that arrived are rows the server
     * printed and are kept; what a short listing cannot support is *absence*
     * read as zero, and `complete` is the one judgement carried to the reader.
     * Throwing the block away was the first cut: it lost counters the server
     * had just stated, and said nothing while doing it.
     */
    const cut = play([
      '[HP=156/MA=4]:',
      'Race',
      'ImmuPoison(21)             100',
      '',
      'Worn Items',
      'AC(2)                      510',
      '[HP=156/MA=4]:'
    ]);
    expect(cut.current.abilities?.complete).toBe(false);
    expect(cut.current.abilities?.sums[21]).toBe(100);
  });

  it('is replaced whole by the next listing, and survives leaving the realm', () => {
    const tracker = play([
      ...abil,
      'Race',
      'AC(2)                      50',
      '',
      'GrantedAbilities',
      'GoodQuest(126)             6',
      '[HP=156/MA=4]:'
    ]);
    expect(tracker.current.abilities?.sums[126]).toBe(6);
    // The kit's 510 was in the previous listing and not in this one.
    expect(tracker.current.abilities?.sums[2]).toBe(50);
    /*
     * And it stays through the socket going (2026-09-07, todo 07). It used to
     * be dropped here, on the argument that nothing on the wire reports a quest
     * counter moving — which is equally true of a bank balance, kept anyway
     * with `at` beside it so the card can draw a stale figure as stale. What
     * the drop cost was a quest book that opened empty after every disconnect
     * until somebody spent an `abil`.
     */
    tracker.leaveRealm();
    expect(tracker.current.abilities?.sums[126]).toBe(6);
  });

  it('leaves the room alone: the listing is not somewhere the character went', () => {
    // `Race` is a room name to every test the loosest rule makes, and the
    // client used to walk into one and read the listing as its description.
    const tracker = play(['Newhaven', 'Obvious exits: north', ...abil]);
    expect(tracker.current.room.name).toBe('Newhaven');
  });
});

/*
 * Reading a scroll: two facts in one sentence, and the second one is not in it.
 *
 * Captured live 2026-09-03 — `bu harm`, `bu minor`, then `read harm` and
 * `read minor`, answered by `You add harm to your spellbook!` and `You add
 * minor healing to your spellbook!`. The server names the *spell*, expanded
 * from whatever prefix was typed, and never the scroll; the link back to the
 * item is `Items.Abil-n` holding `LearnSp` with the `Spells` row id beside it.
 *
 * These run against the shipped realm because that link is the thing under
 * test: `scroll of cause harm` carries `[42, 12]` and spell 12 is `harm`,
 * `scroll of minor healing` carries `[42, 13]` and spell 13 is `minor
 * healing`. Those are exactly the two names the wire printed, which is what
 * makes this reading confirmed rather than inferred from another client's enum.
 */
describe.runIf(realm !== null && realm.size > 0)('reading a spell off a scroll', () => {
  /** Two scrolls and something that teaches nothing, then a book to append to. */
  const shelf = [
    '[HP=40/MA=8]:',
    'You are carrying scroll of cause harm, scroll of minor healing, a torch.',
    'You have no keys.',
    'Wealth: 40 copper farthings',
    '[HP=40/MA=8]:',
    'You have the following spells:',
    'Level Mana Short Spell Name',
    '  1   1    harm  harm',
    '[HP=40/MA=8]:'
  ];

  const carried = (tracker: CharacterTracker): string[] =>
    tracker.current.inventory.items.map((item) => item.name);

  it('adds the spell and spends the one scroll that taught it', () => {
    const tracker = play(
      [...shelf, 'You add minor healing to your spellbook!'],
      realm ?? undefined
    );

    expect(tracker.current.spellbook).toEqual([
      { name: 'harm', short: 'harm', level: 1, cost: 1 },
      // The realm's own columns, so an appended spell is as complete as a
      // listed one rather than three nulls waiting on the next `sp`.
      { name: 'minor healing', short: 'mihe', level: 1, cost: 2 }
    ]);
    // The *other* scroll is untouched: the spell decides which item went.
    expect(carried(tracker)).toEqual(['scroll of cause harm', 'a torch']);
  });

  it("reads MajorMUD's spelling, which names the scroll", () => {
    const tracker = play(
      [...shelf, 'You read scroll of minor healing and learn the spell minor healing.'],
      realm ?? undefined
    );

    expect(tracker.current.spellbook?.at(-1)?.name).toBe('minor healing');
    expect(carried(tracker)).toEqual(['scroll of cause harm', 'a torch']);
  });

  it('spends nothing when no carried item teaches that spell', () => {
    const tracker = play([...shelf, 'You add bless to your spellbook!'], realm ?? undefined);

    expect(tracker.current.spellbook?.at(-1)?.name).toBe('bless');
    expect(carried(tracker)).toEqual([
      'scroll of cause harm',
      'scroll of minor healing',
      'a torch'
    ]);
  });

  /*
   * The two halves are independent. A character who has never typed `sp` has
   * no book to append to -- one spell appended to `null` would publish a book
   * of one -- but the scroll is gone from the pack either way, because that is
   * a fact about the pack and not about the book.
   */
  it('spends the scroll even with no book read, and still publishes no book', () => {
    const tracker = play(
      [
        '[HP=40/MA=8]:',
        'You are carrying scroll of minor healing, a torch.',
        'You have no keys.',
        'Wealth: 40 copper farthings',
        '[HP=40/MA=8]:',
        'You add minor healing to your spellbook!'
      ],
      realm ?? undefined
    );

    expect(tracker.current.spellbook).toBeNull();
    expect(carried(tracker)).toEqual(['a torch']);
  });

  /*
   * And with no realm loaded neither half of the lookup can be answered, so
   * the pack is left exactly as it was. The next `i` is what corrects it; a
   * guess at which item went would take a real one off the card, and that is
   * the failure that does not correct itself.
   */
  it('leaves the pack alone when the realm cannot place the spell', () => {
    const tracker = play([...shelf, 'You add minor healing to your spellbook!']);

    expect(tracker.current.spellbook?.at(-1)).toEqual({
      name: 'minor healing',
      short: null,
      level: null,
      cost: null
    });
    expect(carried(tracker)).toEqual([
      'scroll of cause harm',
      'scroll of minor healing',
      'a torch'
    ]);
  });

  /*
   * `ReadCommand`'s other answers keep the scroll: a use is spent only on a
   * spell added. `Unable to learn` is the wire's (captures/219); `already
   * know` the server's string, sent the same way.
   */
  it('keeps the scroll on a spell already known, and lists it in the book', () => {
    const tracker = play(
      [...shelf, 'You already know how to cast minor healing!'],
      realm ?? undefined
    );

    expect(tracker.current.spellbook?.map((spell) => spell.name)).toEqual([
      'harm',
      'minor healing'
    ]);
    expect(carried(tracker)).toEqual([
      'scroll of cause harm',
      'scroll of minor healing',
      'a torch'
    ]);
  });

  it('keeps the scroll and the book on a spell the class cannot learn', () => {
    const tracker = play([...shelf, 'Unable to learn minor healing!'], realm ?? undefined);

    expect(tracker.current.spellbook?.map((spell) => spell.name)).toEqual(['harm']);
    expect(carried(tracker)).toEqual([
      'scroll of cause harm',
      'scroll of minor healing',
      'a torch'
    ]);
  });
});

/*
 * The belongings seam: the book survives the session, and a cast→wear-off
 * pair is a measured duration — the only statement of one this client
 * trusts, the realm's `Dur` units being unestablished.
 */
describe('the spellbook and the belongings record', () => {
  function fakeBelongings() {
    const state = {
      spellbook: null as ReadonlyArray<{
        name: string;
        short: string | null;
        level: number | null;
        cost: number | null;
      }> | null,
      durations: {} as Record<string, number>,
      abilities: null as AbilitySums | null,
      stats: null as StatsRecord | null,
      room: null as KeptRoom | null,
      stash: [] as Stash,
      corpses: [] as Corpses,
      deathPiles: [] as DeathPiles
    };
    return {
      state,
      sink: {
        recallBanks: () => [],
        rememberBanks: () => {},
        recallLoadout: () => [],
        rememberLoadout: () => {},
        recallStash: () => state.stash,
        rememberStash: (stash: Stash) => {
          state.stash = stash;
        },
        recallCorpses: () => state.corpses,
        rememberCorpses: (corpses: Corpses) => {
          state.corpses = corpses;
        },
        recallHeldLoot: () => [],
        rememberHeldLoot: () => {},
        recallDeathPiles: () => state.deathPiles,
        rememberDeathPiles: (piles: DeathPiles) => {
          state.deathPiles = piles;
        },
        recallSpellbook: () => state.spellbook,
        rememberSpellbook: (book: ReadonlyArray<(typeof state.spellbook & object)[number]>) => {
          state.spellbook = book.map((spell) => ({ ...spell }));
        },
        recallSpellDuration: (spell: string) => state.durations[spell.toLowerCase()] ?? null,
        rememberSpellDuration: (spell: string, seconds: number) => {
          state.durations[spell.toLowerCase()] = Math.round(seconds);
        },
        recallFled: () => [],
        rememberFled: () => {},
        recallHuntRates: () => new Map(),
        rememberHuntRate: () => {},
        recallAbilities: () => state.abilities,
        rememberAbilities: (abilities: AbilitySums) => {
          state.abilities = { ...abilities, sums: { ...abilities.sums } };
        },
        recallIdentity: () => null,
        rememberIdentity: () => {},
        recallStats: () => state.stats,
        rememberStats: (tally: CombatTally) => {
          state.stats = { savedAt: state.stats?.savedAt ?? 0, tally: { ...tally } };
        },
        recallStatsBase: () => null,
        rememberStatsBase: () => {},
        recallRoom: () => state.room,
        rememberRoom: (place: KeptRoom) => {
          state.room = { ...place };
        },
        rememberName: () => {},
        rememberLives: () => {},
        forget: () => false
      }
    };
  }

  const feedThrough = (tracker: CharacterTracker, lines: string[]): void => {
    const classifier = new Classifier({
      present: () => tracker.current.room.occupants.map((who) => who.name),
      mob: () => undefined
    });
    let seq = 0;
    for (const plain of lines) {
      seq += 1;
      const { block, batch } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq * 1000,
        text: plain,
        plain,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    }
  };

  it('writes every corpse down, and seeds them back at reset', () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    // Woken in the temple, as the realm moves the dead.
    feedThrough(tracker, ['[HP=34]:', 'Location: 8,915', 'You have been killed!', 'Location: 1,1']);
    expect(state.corpses).toMatchObject([{ map: 8, room: 915 }]);

    const next = new CharacterTracker();
    next.useBelongings(sink);
    next.reset();
    expect(next.current.corpses).toBe(state.corpses);
    // And the first move out of the temple starts its clock on the record too.
    feedThrough(next, [
      '[HP=34]:',
      'Temple',
      'Obvious exits: north',
      'Location: 1,1',
      'Temple Road',
      'Obvious exits: south',
      'Location: 1,2',
      '[HP=34]:'
    ]);
    expect(state.corpses).toMatchObject([{ map: 8, room: 915, movedAt: expect.any(Number) }]);
  });

  /* The user, 2026-12-01: a death lists what was carried, and each item is crossed off as it comes back. */
  it('writes a death pile down from the inventory, and crosses off what comes back', () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    const left = (): string[] =>
      (state.deathPiles[0]?.items ?? []).map((item) => `${item.left}/${item.count} ${item.name}`);
    // A realm that keeps a corpse writes no list: `recover corpse` gives it all back.
    feedThrough(tracker, ['[HP=34]:', 'You are carrying torch', 'You have no keys.', '[HP=34]:']);
    expect(tracker.current.inventory.items).toHaveLength(1);
    feedThrough(tracker, ['Location: 8,915', 'You have been killed!', 'Location: 1,1']);
    expect(state.deathPiles).toEqual([]);

    tracker.useFamily('majormud');
    feedThrough(tracker, [
      '[HP=34]:',
      'You are carrying 55 gold crowns, 2 torch, padded helm (Head), rope and grapple',
      'You have the following keys: bone key.',
      '[HP=34]:',
      'Location: 8,915',
      'You have been killed!',
      'Location: 1,1',
      // The listing after the death still holds the helm: it never dropped. One
      // feed, since each starts its clock again and a listing is read by its time.
      'You are carrying padded helm',
      'You have no keys.',
      '[HP=34]:'
    ]);
    expect(state.deathPiles).toMatchObject([{ map: 8, room: 915, settled: true }]);
    expect(left()).toEqual([
      '2/2 torch',
      '0/1 padded helm',
      '1/1 rope and grapple',
      '1/1 bone key',
      '55/55 gold crowns'
    ]);

    // A torch taken in the temple is another torch; back in the room died in it is the pile's.
    feedThrough(tracker, ['You took torch.']);
    expect(left()[0]).toBe('2/2 torch');
    feedThrough(tracker, [
      'Location: 8,915',
      'You took torch.',
      'You took bone key.',
      'You picked up 30 gold crowns.'
    ]);
    expect(left()).toEqual([
      '1/2 torch',
      '0/1 padded helm',
      '1/1 rope and grapple',
      '0/1 bone key',
      '25/55 gold crowns'
    ]);

    // A friend who picked it up hands it over somewhere else (Soul to Rayzor, 2026-12-31).
    feedThrough(tracker, [
      'Location: 1,1',
      'Soul just gave you rope and grapple.',
      'Soul gave you 5 gold crowns',
      'Soul just gave you log raft.'
    ]);
    expect(left().slice(2)).toEqual(['0/1 rope and grapple', '0/1 bone key', '20/55 gold crowns']);
    expect(state.deathPiles[0]!.acquiredAt).not.toBeNull();

    // Seeded back at reset, and the pick-up's stamp goes to the record.
    const next = new CharacterTracker();
    next.useBelongings(sink);
    next.reset();
    expect(next.current.deathPiles).toBe(state.deathPiles);
    expect(next.amendLeftBehind((held) => held)).toBe(false);
    expect(next.amendLeftBehind((held) => ({ ...held, deathPiles: [] }))).toBe(true);
    expect(state.deathPiles).toEqual([]);
  });

  it('writes what was hidden down, and seeds it back at reset', () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    feedThrough(tracker, [
      '[HP=34]:',
      'You are carrying padded gloves, 3 torch',
      'You have no keys.',
      '[HP=34]:',
      'You hid padded gloves.',
      '[HP=34]:',
      'You hid 3 torch.',
      '[HP=34]:'
    ]);
    // No world placed the room, so the room is recorded as unknown, never guessed.
    expect(state.stash.map(({ item, count, map }) => ({ item, count, map }))).toEqual([
      { item: 'padded gloves', count: 1, map: null },
      { item: 'torch', count: 3, map: null }
    ]);
    // And a take in an unplaced room takes from no pile.
    feedThrough(tracker, ['You took padded gloves.', '[HP=34]:']);
    expect(state.stash).toHaveLength(2);

    const next = new CharacterTracker();
    next.useBelongings(sink);
    next.reset();
    expect(next.current.stash).toBe(state.stash);
  });

  it('writes the ability listing down, and seeds it back at reset', () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    feedThrough(tracker, [
      '[HP=156/MA=4]:',
      'Race',
      'ImmuPoison(21)             100',
      '',
      'GrantedAbilities',
      'GoodQuest(126)             6',
      '',
      '[HP=156/MA=4]:'
    ]);
    expect(state.abilities?.sums[126]).toBe(6);

    // The whole point of the todo: a restart is a new tracker, and the quest
    // book must not open empty on it.
    const next = new CharacterTracker();
    next.useBelongings(sink);
    next.reset();
    expect(next.current.abilities?.sums[126]).toBe(6);
    // With the clock the listing was read on, so a stale figure draws as stale.
    expect(next.current.abilities?.at).toBe(state.abilities?.at);
  });

  it('seeds null back as null: never read is not "the realm counts none"', () => {
    const { sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    tracker.reset();
    expect(tracker.current.abilities).toBeNull();
  });

  /*
   * The running totals (todo 06, 2026-09-17): what the fighting added up to
   * outlives the socket and the launch, and the rates it is read at divide
   * by time in the realm rather than by a night spent disconnected.
   */
  describe('the running totals', () => {
    const T0 = 1_700_000_000_000;
    const ARRIVE = ['Welcome back, Vaelor!', '[HP=34]:'];

    it('starts the clock the rates divide by on arrival, and writes every change down', () => {
      const { state, sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      feedThrough(tracker, ARRIVE);
      expect(tracker.current.tally.onlineSince).toBe(T0 + 2_000);
      expect(state.stats?.tally.onlineSince).toBe(T0 + 2_000);
    });

    it('settles both clocks when the realm is left, and keeps the totals', () => {
      const { state, sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      feedThrough(tracker, [...ARRIVE, 'You gain 66 experience.']);
      expect(tracker.current.tally.experience).toBe(66);
      tracker.leaveRealm(T0 + 10_000);
      const { tally } = tracker.current;
      expect(tally.experience).toBe(66);
      expect(tally.onlineSince).toBeNull();
      expect(tally.onlineMs).toBe(8_000);
      // Handed to the record settled, so a quit right after writes it so.
      expect(state.stats?.tally).toEqual(tally);
    });

    it('carries the totals through a reconnect, the gap between not counted', () => {
      const { sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      feedThrough(tracker, [...ARRIVE, 'You gain 66 experience.']);
      tracker.leaveRealm(T0 + 10_000);
      tracker.reset();
      expect(tracker.current.tally.experience).toBe(66);
      expect(tracker.current.tally.onlineMs).toBe(8_000);
      expect(tracker.current.tally.onlineSince).toBeNull();
      feedThrough(tracker, ARRIVE);
      expect(tracker.current.tally.experience).toBe(66);
      expect(tracker.current.tally.onlineMs).toBe(8_000);
      expect(tracker.current.tally.onlineSince).toBe(T0 + 2_000);
    });

    // captures/008:94 and captures/075:107: a player's blow, and a named monster's.
    it('counts a blow from a named attacker as damage taken', () => {
      const tracker = new CharacterTracker();
      feedThrough(tracker, [
        ...ARRIVE,
        'Frak impales you for 4 damage!',
        'Champion Gudruk chops you for 18 damage!'
      ]);
      expect(tracker.current.tally.taken).toMatchObject({ hits: 2, damage: 22 });
      expect(tracker.current.tally.dealt.melee).toMatchObject({ hits: 0 });
    });

    it('keeps the totals through the character menu, and writes them down settled', () => {
      const { state, sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      feedThrough(tracker, [...ARRIVE, 'You gain 66 experience.', 'Please select a character:']);
      expect(tracker.current.phase).toBe('authenticating');
      const { tally } = tracker.current;
      expect(tally.experience).toBe(66);
      expect(tally.onlineSince).toBeNull();
      expect(tally.onlineMs).toBe(2_000);
      expect(state.stats?.tally).toEqual(tally);
    });

    /* A launch that ended without the socket closing left both clocks open;
       the write is the last moment the client is known to have been in the
       realm, and that is where they close. */
    it('seeds a launch back from the record, closing what it left open at the write', () => {
      const { sink, state } = fakeBelongings();
      state.stats = {
        savedAt: T0 + 5_000,
        tally: {
          ...NO_TALLY,
          since: T0,
          at: T0 + 3_000,
          kills: 2,
          experience: 500,
          onlineSince: T0 + 2_000,
          engagedSince: T0 + 3_000
        }
      };
      const next = new CharacterTracker();
      next.useBelongings(sink);
      next.reset();
      const { tally } = next.current;
      expect(tally.kills).toBe(2);
      expect(tally.experience).toBe(500);
      expect(tally.onlineSince).toBeNull();
      expect(tally.onlineMs).toBe(3_000);
      expect(tally.engagedSince).toBeNull();
      expect(tally.engagedMs).toBe(2_000);
    });

    it('seeds nothing kept as nothing counted', () => {
      const { sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      tracker.reset();
      expect(tracker.current.tally).toBe(NO_TALLY);
    });

    it('closes the stretch away on arriving, so the graph can leave it blank', () => {
      const { sink, state } = fakeBelongings();
      state.stats = { savedAt: T0, tally: { ...NO_TALLY, since: T0 - 1, leftAt: T0 } };
      const next = new CharacterTracker();
      next.useBelongings(sink);
      next.reset();
      feedThrough(next, ARRIVE);
      expect(next.current.tally.away).toEqual([{ from: T0, to: T0 + 2_000 }]);
      expect(next.current.tally.leftAt).toBeNull();
    });

    it('starts the clocks again when the record is thrown away in the realm', () => {
      const { sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      feedThrough(tracker, [...ARRIVE, 'You gain 66 experience.']);
      tracker.forgetBelongings(T0 + 9_000);
      expect(tracker.current.tally.experience).toBe(0);
      expect(tracker.current.tally.since).toBe(T0 + 9_000);
      expect(tracker.current.tally.onlineSince).toBe(T0 + 9_000);
    });
  });

  it('writes the book down when a listing commits, and seeds it back at reset', () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    feedThrough(tracker, [
      '[HP=334/KAI=27]:',
      'You have the following powers:',
      'Level Kai  Short Spell Name',
      '  2   1    swan  way of the swan',
      '[HP=334/KAI=27]:'
    ]);
    expect(state.spellbook).toEqual([
      { name: 'way of the swan', short: 'swan', level: 2, cost: 1 }
    ]);

    const next = new CharacterTracker();
    next.useBelongings(sink);
    next.reset();
    expect(next.current.spellbook).toEqual([
      { name: 'way of the swan', short: 'swan', level: 2, cost: 1 }
    ]);
  });

  it("measures its own cast→wear-off pair into the record, and nobody else's", () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    feedThrough(tracker, [
      'Welcome back, Vaelor!',
      '[HP=34]:',
      'You cast bless on yourself!',
      // Two lines at one second apiece — the fake clock steps 1s per line.
      'The effects of bless wear off!'
    ]);
    expect(state.durations['bless']).toBe(1);

    const other = fakeBelongings();
    const blessed = new CharacterTracker();
    blessed.useBelongings(other.sink);
    feedThrough(blessed, [
      'Welcome back, Vaelor!',
      '[HP=34]:',
      'Eagle casts bless on you!',
      'The effects of bless wear off!'
    ]);
    expect(other.state.durations['bless']).toBeUndefined();
  });
});

/*
 * On the ground: a state between fighting and dead (todo 20).
 *
 * The server prints `You drop to the ground!` at `CurHP < 1` and kills at
 * `Misc.DeathHP`, which is **−30** — so thirty hit points of it are
 * survivable, and from the drop every command is refused. Unread, the client
 * announced a retreat for a character lying on the floor and sent it.
 */
describe('being mortally wounded', () => {
  it('starts up, because nobody has been knocked down', () => {
    expect(play(['[HP=34]:']).current.mortallyWounded).toBe(false);
  });

  it('is recorded on the drop, and is not a death', () => {
    const tracker = play(['[HP=34]:', 'You drop to the ground!']);
    expect(tracker.current.mortallyWounded).toBe(true);
    // None of what a death tears down: this one may still stand up.
    expect(tracker.current.lastDeath).toBeNull();
  });

  /* The status line is the proof of standing, not a clock. */
  it('lifts on a status line stating positive health', () => {
    const tracker = play(['[HP=34]:', 'You drop to the ground!', '[HP=12]:']);
    expect(tracker.current.mortallyWounded).toBe(false);
  });

  /*
   * And not on a negative one, which is the whole window: at −8 the character
   * is still on the ground and still refusing everything.
   */
  it('stays down on a status line stating negative health', () => {
    const tracker = play(['[HP=34]:', 'You drop to the ground!', '[HP=-8]:']);
    expect(tracker.current.mortallyWounded).toBe(true);
  });

  it('is cleared by the death that ends it', () => {
    const tracker = play(['[HP=34]:', 'You drop to the ground!', 'You have been killed!']);
    expect(tracker.current.mortallyWounded).toBe(false);
  });

  /*
   * Rayzor the cleric on OmniverseBBS, 2026-12-29 01:29:38: a stone wheel took
   * him from 111 to -61 and printed no drop line, so `rest`, `search` and a
   * heal went on for five minutes, each answered with the refusal below.
   */
  it('is read off a prompt that falls under 1, with no drop line', () => {
    const wheel = 'A huge stone wheel rolls out of the side of the tunnel and crushes you!';
    const before = play(['[HP=111/200,MA=100/132]:', wheel]);
    expect(before.current.mortallyWounded).toBe(false);
    const tracker = play(['[HP=111/200,MA=100/132]:', wheel, '[HP=-61/200,MA=100/132]:']);
    expect(tracker.current.mortallyWounded).toBe(true);
  });

  it('is read off the refusal that names it', () => {
    const refusal = 'You may not do that while you are mortally wounded!';
    expect(play(['[HP=34]:', refusal]).current.mortallyWounded).toBe(true);
    // The control: another refusal of whatever was sent says nothing of the ground.
    expect(play(['[HP=34]:', 'You cannot carry that much!']).current.mortallyWounded).toBe(false);
  });

  /* The prompt between `You have been killed!` and the temple still reads under 1 (Rayzor, -105). */
  it('is not begun again by the prompt a death leaves behind', () => {
    const tracker = play([
      '[HP=34]:',
      'You drop to the ground!',
      '[HP=-72]:',
      'You have been killed!',
      '[HP=-105]:'
    ]);
    expect(tracker.current.mortallyWounded).toBe(false);
  });
});

/*
 * The poison the realm actually casts, read from both ends (todo 23).
 *
 * `You feel ill.` is what 22 spells in `spell-messages.csv` print when they
 * land, paired there with `The effects of the poison wear off!`. Unlisted as
 * an onset it was unread — and the *ending* then matched the generic
 * buff-expiry frame, whose pairing asks what the stopped spell's start turns
 * on and got null. `poisoned` stayed `yes` for ever and a lap holding for it
 * stood at full health until the run was killed.
 */
describe("the realm's own poison", () => {
  it('reads the start the realm states', () => {
    expect(play(['[HP=34]:', 'You feel ill.']).current.afflictions.poisoned).toBe('yes');
  });

  /*
   * Stock MajorMUD's answer to `rest` while poisoned, 22 times in the 75
   * seconds before Rayzor dropped in the temple (MajorBBS,
   * `2026-12-27_03-06-32_rayzormajor.mudcap.jsonl` t=56325783).
   */
  it('reads the refused rest as the realm stating the poison', () => {
    const tracker = play(['[HP=37/180,MA=161/215]:', 'You are too sick to rest!']);
    expect(tracker.current.afflictions.poisoned).toBe('yes');
    // And a rest that begins there says the poison is gone; GreaterMUD's immune race rests poisoned.
    expect(rested(tracker.current, 'resting', 'greatermud').afflictions.poisoned).toBe('yes');
    expect(rested(tracker.current, 'resting', 'majormud').afflictions.poisoned).toBe('no');
  });

  /* The ending is the spell table's, so it is tested against the shipped
     table in `spell-timing.test.ts`. */

  /* The two captured sentences still read, and still end the same way. */
  it('keeps the captured onsets', () => {
    expect(
      play(['[HP=34]:', 'Poison burns through your veins!']).current.afflictions.poisoned
    ).toBe('yes');
    expect(
      play(['[HP=34]:', 'You are dizzy and disoriented from poison!']).current.afflictions.poisoned
    ).toBe('yes');
  });
});

/*
 * Confusion, read three ways (todo 05, 2026-09-17): the fixed `You are
 * confused!`, the realm's own `Confusion` rows through the spell table
 * (`Your lungs are filled with spores!` is `spore cloud` and `fungus cloud`),
 * and the fumble itself. Ended by the table alone — no server sentence ends
 * it, and inventing one is the thing the vocabulary test refuses.
 */
describe('confusion', () => {
  const sporeTable = () =>
    spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'fungus cloud',
          start: 'Your lungs are filled with spores!',
          stop: 'Your lungs fill with fresh air.'
        }
      ]),
      new SpellMessageBook()
    );

  it('is stated by the fixed onset and by a fumble', () => {
    expect(play(['You are confused!']).current.afflictions.confused).toBe('yes');
    expect(play(['You fumble in confusion!']).current.afflictions.confused).toBe('yes');
    expect(play(['You are blind!']).current.afflictions.confused).toBe('unknown');
  });

  /*
   * And ended by the table on the capture's own sequence, which now stops a
   * walk (todo 809): `captures/001`:1711-1766, `Rend casts confusion on you!`,
   * the fumbles, then `The effects of confusion wear off!`, the shipped
   * `confusion` row (`resources/world/spell-messages.csv`:36).
   */
  it('is ended by the shipped row on the captured sequence', () => {
    const table = spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'confusion',
          start: 'You are confused!',
          stop: 'The effects of confusion wear off!'
        }
      ]),
      new SpellMessageBook()
    );
    const lines = ['[HP=38]:', 'You are confused!', 'You fumble in confusion!'];
    const on = play(lines, undefined, undefined, undefined, undefined, table);
    expect(on.current.afflictions.confused).toBe('yes');
    const off = play(
      [...lines, '[HP=13]:', 'The effects of confusion wear off!'],
      undefined,
      undefined,
      undefined,
      undefined,
      table
    );
    expect(off.current.afflictions.confused).toBe('no');
  });

  it.runIf(realm !== null)('is read from the realm’s own row, both ways', () => {
    const tracker = play(
      ['[HP=208/208]:', 'Your lungs are filled with spores!'],
      realm!,
      undefined,
      undefined,
      undefined,
      sporeTable()
    );
    expect(tracker.current.afflictions.confused).toBe('yes');
    // Nothing was refused by the landing: the queue is untouched.
    expect(tracker.current.afflictions.held).toBe('unknown');
    const over = play(
      ['[HP=208/208]:', 'Your lungs are filled with spores!', 'Your lungs fill with fresh air.'],
      realm!,
      undefined,
      undefined,
      undefined,
      sporeTable()
    );
    expect(over.current.afflictions.confused).toBe('no');
  });
});

/*
 * Fear (todo 66): `Spell.cs`'s `Fear` case shoves the target through a random
 * exit on the cast and on every spell tick, and prints only the room it lands
 * in. `captures/150`:13-37 is the shape: `You are afraid!`, then a room nobody
 * asked for. The landing and the wear-off are `phoenix terror`'s shipped row.
 */
describe.runIf(realm !== null && realm.size > 0)('fear', () => {
  const fearTable = () =>
    spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'phoenix terror',
          start: 'You are afraid!',
          stop: 'The effects of fear wear off!'
        }
      ]),
      new SpellMessageBook()
    );
  const feared = (lines: string[]) =>
    play(lines, realm!, undefined, undefined, undefined, fearTable());
  const EAST_CAVE = ['Dark Cave', 'Obvious exits: west, southeast'];
  const WEST_CAVE = ['Dark Cave', 'Obvious exits: east'];

  it('is stated by the spell’s landing and ended by its wear-off', () => {
    expect(feared(['[HP=452]:', 'You are afraid!']).current.afflictions.afraid).toBe('yes');
    expect(
      feared(['[HP=452]:', 'You are afraid!', 'The effects of fear wear off!']).current.afflictions
        .afraid
    ).toBe('no');
  });

  it('reads the room a shove lands in as an arrival from the room left', () => {
    const before = feared(['Location:   1,865', ...EAST_CAVE]).current.room.arrival;
    const tracker = feared(['Location:   1,865', ...EAST_CAVE, 'You are afraid!', ...WEST_CAVE]);
    expect(tracker.current.room).toMatchObject({ map: 1, number: 866, resolvedBy: 'neighbour' });
    expect(tracker.current.room.arrival).toBe(before + 1);
  });

  // The positive control: the same room unafraid is placed the same way and not counted.
  it('counts no arrival for the same room when nothing frightened the character', () => {
    const before = feared(['Location:   1,865', ...EAST_CAVE]).current.room.arrival;
    const tracker = feared(['Location:   1,865', ...EAST_CAVE, ...WEST_CAVE]);
    expect(tracker.current.room).toMatchObject({ map: 1, number: 866 });
    expect(tracker.current.room.arrival).toBe(before);
  });

  it('keeps a re-look at the room being stood in while afraid', () => {
    const before = feared(['Location:   1,865', ...EAST_CAVE]).current.room.arrival;
    const tracker = feared(['Location:   1,865', ...EAST_CAVE, 'You are afraid!', ...EAST_CAVE]);
    expect(tracker.current.room).toMatchObject({ map: 1, number: 865 });
    expect(tracker.current.room.arrival).toBe(before);
  });
});

/*
 * Rayzor, 2026-11-04 21:33: `The nasty serpentkin hunter spits venom in your
 * eyes!`, `You feel dizzy and weak!`, a point a tick until `You are no longer
 * dizzy and weak!`, and the party list printing `P` on his row. The onset is
 * spell 238 `spits`, which carries Poison (19), and `rainbow2`, which shares
 * the sentence (`resources/world/spell-messages.csv`:238, 1163). Unread, the
 * ticks were taken for a room that hurts.
 */
describe.runIf(realm !== null)('a realm spell that poisons', () => {
  const venomTable = () =>
    spellLoreOf(
      SpellMessageBook.fromRows(
        ['spits', 'rainbow2'].map((spell) => ({
          spell,
          start: 'You feel dizzy and weak!',
          stop: 'You are no longer dizzy and weak!'
        }))
      ),
      new SpellMessageBook()
    );
  const venom = (lines: string[]) =>
    play(lines, realm!, undefined, undefined, undefined, venomTable());
  const LANDED = [
    '[HP=150/151]:',
    'The nasty serpentkin hunter spits venom in your eyes!',
    'You feel dizzy and weak!'
  ];

  it('is stated by its landing and ended by its wear-off', () => {
    expect(venom(LANDED).current.afflictions.poisoned).toBe('yes');
    expect(
      venom([...LANDED, '[HP=143/151]:', 'You are no longer dizzy and weak!']).current.afflictions
        .poisoned
    ).toBe('no');
  });
});

/*
 * GitHub #16 (bdockery81, 2026-12-17): `The big nanati shadow makes a clutching
 * gesture!`, `You are enveloped in darkness!`, and every room after it `The
 * room is pitch black - you can't see anything` until `The unnatural darkness
 * lifts.` The same three lines are in `captures/146-mudcentral-captures-bdrag-cap.txt`:32.
 * Globe of darkness (440) carries `Illu` -9999 on its target and no
 * `BlindUser`; the realm's own room line for it is `They are blind!` (message
 * 1312). Read as a dark room, the client asked the party for light and could
 * not place the character in the lit room it walked into.
 */
describe('a realm spell that takes the character’s sight', () => {
  const LIT = { m: 1, r: 17, n: 'Shadowed Path', x: { e: { m: 1, r: 18 } } };
  const BRIGHT = { m: 1, r: 18, n: 'Forest Clearing', x: { w: { m: 1, r: 17 } } };

  function globeRealm(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-globe-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = {
      v: 32,
      source: 'test',
      rooms: 2,
      generatedAt: 'x',
      spells: [
        {
          id: 440,
          n: 'globe of darkness',
          dur: 40,
          ab: [
            [54, -9999],
            [13, -9999],
            [115, 1312]
          ]
        },
        {
          id: 1033,
          n: 'blind globe',
          dur: 40,
          ab: [
            [107, 0],
            [115, 1312]
          ]
        },
        // Darker, and still lit by a torch: the plague's -200 is not blindness.
        { id: 1024, n: 'plague', dur: 20, ab: [[13, -200]] }
      ]
    };
    const lines = [header, LIT, BRIGHT].map((line) => JSON.stringify(line));
    fs.writeFileSync(file, zlib.gzipSync(lines.join('\n') + '\n'));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  const globeTable = () =>
    spellLoreOf(
      SpellMessageBook.fromRows([
        ...['globe of darkness', 'blind globe'].map((spell) => ({
          spell,
          start: 'You are enveloped in darkness!',
          stop: 'The unnatural darkness lifts.'
        })),
        { spell: 'plague', start: 'You feel sick!', stop: 'You feel better.' }
      ]),
      new SpellMessageBook()
    );

  const ONSET = [
    '[HP=1011/1047]:',
    'Shadowed Path',
    'Obvious exits: east',
    'The big nanati shadow makes a clutching gesture!',
    'A bubble of pure darkness appears and begins to expand!',
    'You are enveloped in darkness!'
  ];

  const run = (lines: Parameters<typeof play>[0]) =>
    play(lines, globeRealm(), undefined, undefined, undefined, globeTable());

  it('is blindness from the onset until the darkness lifts', () => {
    expect(run(ONSET).current.afflictions.blind).toBe('yes');
    expect(run([...ONSET, 'The unnatural darkness lifts.']).current.afflictions.blind).toBe('no');
  });

  it('places the character in the lit room it walked into', () => {
    const t = run([...ONSET, { send: 'e' }, "The room is pitch black - you can't see anything"]);
    expect(t.current.room.number).toBe(18);
    expect(t.current.room.resolvedBy).toBe('dead-reckoning');
    expect(t.current.room.light).toBe('pitch black');
  });

  it('leaves a spell that only darkens alone', () => {
    expect(run(['[HP=1011/1047]:', 'You feel sick!']).current.afflictions.blind).not.toBe('yes');
  });
});
