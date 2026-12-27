import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Classifier } from '../Classifier';
import { actsOf, applyAct, readLine } from '../lineActs';
import { CharacterTracker } from '../CharacterTracker';
import { WorldGraph } from '../../world/WorldGraph';
import { DESC_MESSAGE_ABILITY } from '../../../shared/abilities';
import { Blessings } from '../../automation/Blessings';
import { CommandQueue } from '../../automation/CommandQueue';
import { DEFAULT_CONFIG } from '../../../shared/config';
import type { BlessingConfig } from '../../../shared/blessings';
import type { Block } from '../../../shared/blocks';
import type { CharacterState } from '../../../shared/character';
import {
  parseSpellMessagesCsv,
  SpellMessageBook,
  spellLoreOf,
  withRealmSpellNames,
  type SpellLore
} from '../../../shared/spell-messages';
import fs from 'node:fs';
import path from 'node:path';

/** The table that ships, exactly as `index.ts` loads it. */
function shippedSpellLore(): SpellLore {
  const rows = parseSpellMessagesCsv(
    fs.readFileSync(path.resolve('resources/world/spell-messages.csv'), 'utf8')
  );
  return spellLoreOf(SpellMessageBook.fromRows(rows), new SpellMessageBook());
}

/**
 * The transcript from the bug report, replayed through the real classifier and
 * tracker (todo 01, 2026-09-03).
 *
 * Every line here is verbatim from `logs/2026-09-03_20-27-07_festus.mudcap.jsonl`.
 * Three of them classified as `unknown` before this: the failure, the
 * self-cast confirmation, and the `st` sheet's countdowns — which is why
 * `protection from evil` was recast every 30 seconds while it had 90 left.
 */
function feeder(
  spellLore?: SpellLore,
  world?: WorldGraph,
  /** Handed each block with the state before it, as `SessionManager` hands a module. */
  hear?: (block: Block, before: CharacterState) => void
): {
  tracker: CharacterTracker;
  feed: (text: string, terminator?: 'newline' | 'flush') => string;
  ask: (command: string) => void;
  at: () => number;
} {
  const classifier = new Classifier(
    undefined,
    spellLore ? (text) => spellLore.match(text) : undefined
  );
  const tracker = new CharacterTracker(
    world,
    undefined,
    undefined,
    undefined,
    undefined,
    spellLore
  );
  let seq = 0;
  const stamp = (): number => 1_700_000_000_000 + seq * 10;
  const feed = (text: string, terminator: 'newline' | 'flush' = 'newline'): string => {
    seq += 1;
    const read = readLine(classifier, { seq, at: stamp(), text, plain: text, terminator });
    hear?.(read.block, tracker.current);
    for (const act of actsOf(read)) applyAct(tracker, act);
    return read.block.type;
  };
  return { tracker, feed, ask: (command) => classifier.observeCommand(command), at: stamp };
}

describe('a spell that failed to cast', () => {
  it('is read as a failure rather than as silence', () => {
    const { feed } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    expect(feed('You attempt to cast bless, but fail.')).toBe('spell-failed');
  });

  it('reads the offensive form, which names its target', () => {
    const { feed } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    expect(feed('You attempt to cast unholy force at Covenant, but fail.')).toBe('spell-failed');
  });

  it('adds no buff, so the blessing stays due', () => {
    const { tracker, feed } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    feed('You attempt to cast protection from evil, but fail.');
    expect(tracker.current.buffs).toEqual([]);
  });
});

describe('a self cast with no "on <target>" frame', () => {
  /*
   * The whole of the reported bug: this sentence matched nothing, so the buff
   * was never on the list, so `Blessings` recast it on its 30s retry floor for
   * as long as the character stood there.
   */
  it('establishes the buff', () => {
    const { tracker, feed } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('[HP=86/MA=18]:', 'flush');
    expect(feed('You cast protection from evil, and Festus is surrounded in a white glow!')).toBe(
      'spell-cast'
    );
    expect(tracker.current.buffs.map((buff) => buff.spell)).toEqual(['protection from evil']);
  });

  /*
   * The same sentence names a party member when the cast was on them: Rayzor's
   * on Brakkle (OCI, 2026-11-27 13:25:01). Read as Rayzor's own, it restarted
   * Rayzor's buff and dropped the countdown `st` had just given it.
   */
  it('leaves a cast whose flavour names a party member off this character', () => {
    const { tracker, feed } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    feed('Name: Rayzor Blade                     Lives/CP:      9/2');
    feed('[HP=86/MA=18]:', 'flush');
    feed('You cast protection from evil, and Rayzor is surrounded in a white glow!');
    const own = tracker.current.buffs;
    expect(own.map((buff) => buff.spell)).toEqual(['protection from evil']);
    expect(feed('You cast protection from evil, and Brakkle is surrounded in a white glow!')).toBe(
      'spell-cast'
    );
    expect(tracker.current.buffs).toEqual(own);
  });

  it('reads the corpus’s other flavour too', () => {
    const { tracker, feed } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    feed('You cast ethereal shield, and a shimmering field forms about you.');
    expect(tracker.current.buffs.map((buff) => buff.spell)).toEqual(['ethereal shield']);
  });

  /* A targeted cast still matches the `on` frame first, with its target. */
  it('leaves the targeted frame alone', () => {
    const { tracker, feed } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('[HP=86/MA=18]:', 'flush');
    expect(feed('You cast bless on Festus!')).toBe('spell-cast');
    expect(tracker.current.buffs.map((buff) => buff.spell)).toEqual(['bless']);
  });

  /* Somebody else's buff wears off on their screen, not this one's. */
  it('does not take a cast on another player as this character’s buff', () => {
    const { tracker, feed } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('[HP=86/MA=18]:', 'flush');
    feed('You cast bless on Soul!');
    expect(tracker.current.buffs).toEqual([]);
  });
});

describe('the stat sheet’s countdowns', () => {
  /*
   * The onset sentence names an effect, not a spell, and no realm database on
   * hand exports the table that maps the two — so the pair is learned from the
   * cast it follows, and that is what lets `(90s)` reach the right buff.
   */
  it('are attributed to the buffs whose onset was learned from the cast', () => {
    const { tracker, feed, ask, at } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('[HP=86/MA=18]:', 'flush');
    feed('You cast protection from evil, and Festus is surrounded in a white glow!');
    expect(feed('You feel safe from evil!')).toBe('spell-onset');
    feed('You cast bless on Festus!');
    feed('You feel lucky!');

    ask('st');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('Willpower: 50     Charm:   50          MagicRes:       47');
    feed('You feel safe from evil! (90s)');
    feed('You feel lucky! (174s)');
    feed('[HP=86/MA=6]:', 'flush');

    const now = at();
    const left = Object.fromEntries(
      tracker.current.buffs.map((buff) => [
        buff.spell,
        buff.expiresAt === undefined ? null : Math.round((buff.expiresAt - now) / 1000)
      ])
    );
    expect(left).toEqual({ 'protection from evil': 90, bless: 174 });
  });

  /*
   * The time left past five minutes is minutes, hours or days, rounded down
   * (the realm's handoff, 2026-12-06, section 7; no capture until 2026-12-20).
   * Read as seconds only, `(6m)` stayed on the sentence, the sheet named no
   * buff, and both were taken as ended.
   */
  it('read minutes and hours, at the low end of what each states', () => {
    const { tracker, feed, ask, at } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('[HP=86/MA=18]:', 'flush');
    feed('You cast protection from evil, and Festus is surrounded in a white glow!');
    feed('You feel safe from evil!');
    feed('You cast bless on Festus!');
    feed('You feel lucky!');

    ask('st');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('Willpower: 50     Charm:   50          MagicRes:       47');
    feed('You feel safe from evil! (6m)');
    feed('You feel lucky! (2h)');
    feed('[HP=86/MA=6]:', 'flush');

    const now = at();
    const left = Object.fromEntries(
      tracker.current.buffs.map((buff) => [
        buff.spell,
        buff.expiresAt === undefined ? null : Math.round((buff.expiresAt - now) / 1000)
      ])
    );
    expect(left).toEqual({ 'protection from evil': 360, bless: 7200 });
  });

  /* An effect nothing has taught is left alone rather than guessed at. */
  it('ignore a countdown for an effect never seen after a cast', () => {
    const { tracker, feed, ask } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('[HP=86/MA=18]:', 'flush');
    feed('You cast bless on Festus!');
    feed('You feel lucky!');

    ask('st');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('You feel invincible! (60s)');
    feed('[HP=86/MA=6]:', 'flush');
    expect(tracker.current.buffs[0]?.expiresAt).toBeUndefined();
  });

  /* An onset long after the cast belongs to something else. */
  it('does not learn an onset that arrives much later', () => {
    const { tracker, feed, ask } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('[HP=86/MA=18]:', 'flush');
    feed('You cast bless on Festus!');
    // 300 lines later, a room effect says something that looks like an onset.
    for (let line = 0; line < 300; line += 1) feed('[HP=86/MA=18]:', 'flush');
    feed('You feel ferocious!');

    ask('st');
    feed('Name: Festus Marcus                    Lives/CP:      9/2');
    feed('You feel ferocious! (60s)');
    feed('[HP=86/MA=6]:', 'flush');
    expect(tracker.current.buffs[0]?.expiresAt).toBeUndefined();
  });
});

describe('the onset pattern stays inside its evidence', () => {
  /*
   * Found by review, reproduced: `You feel …!` is wide enough to swallow a
   * damage line, and it sat above the combat frames. `You feel a stabbing pain
   * for 96 damage!` is `captures/039`, and it is a blow.
   */
  it('leaves a damage line to the combat frames', () => {
    const { feed } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    expect(feed('You feel a stabbing pain for 96 damage!')).toBe('user-hits');
  });

  it('still reads a real onset', () => {
    const { feed } = feeder();
    feed('[HP=86/MA=18]:', 'flush');
    expect(feed('You feel safe from evil!')).toBe('spell-onset');
    expect(feed('You feel strong-willed!')).toBe('spell-onset');
  });
});

/*
 * The second transcript (2026-09-04, `logs/2026-09-04_12-28-42_main.mudcap.jsonl`):
 * a mystic's two kai powers recast every thirty seconds — `c pres`, six
 * seconds later `c tige`, and both again thirty seconds on — for the whole
 * session, with `You stop using pressure points.` arriving every 63s
 * regardless. Read from the log as "tiger is recast when pressure points
 * wears off"; it was neither power ever reaching `buffs`, because the kai
 * confirmations say `invoke` and `use your knowledge of`, not `cast`.
 */
describe('the kai powers, replayed through the real tracker and Blessings', () => {
  const base = 1_700_000_000_000;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(base);
  });
  afterEach(() => vi.useRealTimers());

  const entry = (spell: string): BlessingConfig => ({
    spell,
    target: 'self',
    minMana: 0,
    prioritizeOverHeal: false,
    inCombat: true,
    whileResting: false
  });

  it('casts each once, holds both while the wire says they are up, and recasts on the stop', () => {
    const sent: string[] = [];
    const queue = new CommandQueue(
      { ...DEFAULT_CONFIG.automation, pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 } },
      { send: (command) => sent.push(command) }
    );
    const blessings = new Blessings(
      {
        ...DEFAULT_CONFIG.automation.spells,
        blessings: [entry('pressure points'), entry('way of the tiger')]
      },
      true,
      queue,
      { onTheGround: () => false }
    );
    const { tracker, feed } = feeder(shippedSpellLore());
    try {
      feed('[HP=334/KAI=9]:', 'flush');
      expect(tracker.current.phase).toBe('in-game');
      blessings.onCharacter(tracker.current);
      expect(sent).toEqual(['pressure points']);

      expect(feed('You use your knowledge of pressure points!')).toBe('spell-cast');
      // The table's own sentence for the power landing, read as one.
      expect(feed('You are using pressure points!')).toBe('spell-onset');
      feed('[HP=334/KAI=3]:', 'flush');
      blessings.onCharacter(tracker.current);
      // One cast a round: the second power waits out the proposal cooldown.
      vi.advanceTimersByTime(7_000);
      expect(sent).toEqual(['pressure points', 'way of the tiger']);

      expect(feed('You invoke the way of the tiger.')).toBe('spell-cast');
      expect(feed('You feel ferocious!')).toBe('spell-onset');
      feed('[HP=334/KAI=8]:', 'flush');
      blessings.onCharacter(tracker.current);
      expect(tracker.current.buffs.map((buff) => buff.spell)).toEqual([
        'pressure points',
        'way of the tiger'
      ]);

      // Twice the retry floor: before the fix this is where both went out again.
      vi.advanceTimersByTime(65_000);
      blessings.onCharacter(tracker.current);
      expect(sent).toHaveLength(2);

      // The positive control — the wire ends one, and only that one is recast.
      expect(feed('You stop using pressure points.')).toBe('user-buff-expired');
      blessings.onCharacter(tracker.current);
      expect(sent).toEqual(['pressure points', 'way of the tiger', 'pressure points']);
      vi.advanceTimersByTime(10_000);
      expect(sent).toHaveLength(3);
    } finally {
      blessings.dispose();
      queue.dispose();
    }
  });
});

/*
 * The realm's own poison, read from both ends through the shipped table
 * (todo 23).
 *
 * `You feel ill.` is what 22 spells in `spell-messages.csv` print when they
 * land, paired there with `The effects of the poison wear off!`. Unlisted as
 * an onset the start was unread — and the *ending* matched the generic
 * buff-expiry frame, whose pairing asks what the stopped spell's start turns
 * on and got null. `poisoned` stayed `yes` for ever: a lap holding for it
 * stood at full health in a cave until the run was killed.
 *
 * Against the shipped table, because the pairing is the table's and a fixture
 * would be testing the test.
 */
describe("the realm's own poison, through the shipped table", () => {
  it('reads the start and clears it on the ending the table pairs with it', () => {
    const { tracker, feed } = feeder(shippedSpellLore());
    feed('[HP=34]:');
    feed('You feel ill.');
    expect(tracker.current.afflictions.poisoned).toBe('yes');
    feed('The effects of the poison wear off!');
    expect(tracker.current.afflictions.poisoned).toBe('no');
  });
});

/*
 * A knockdown, read from both ends through the shipped table and the shipped
 * realm (todo 24, re-analysed 2026-09-12 after todo 00).
 *
 * The todo reports 52 unread sentences and two broken links: that
 * `spell-onset` only matches `You feel …!` where these say `You are …!`, and
 * that the shipped realm carries no spell message table at all. Both were true
 * when it was written and neither is now — `resources/world/spell-messages.csv`
 * ships, pairing `You are flat on your back!` with `You get back on your
 * feet.`, and the classifier reads the sentence through the table rather than
 * through the frame.
 *
 * Held against the **shipped** table and the **shipped** realm, because the
 * whole chain is data: the sentence names its spells, the realm's row carries
 * `HoldPerson` (74), and `holdsMovement` is the one test.
 */
describe('a knockdown, through the shipped table and realm', () => {
  it('holds the character on the onset and lets go on the release', () => {
    const world = WorldGraph.load('resources/world/paradigm.jsonl.gz');
    const { tracker, feed } = feeder(shippedSpellLore(), world);
    feed('[HP=34]:');
    feed('You are flat on your back!');
    expect(tracker.current.afflictions.held).toBe('yes');
    feed('You get back on your feet.');
    expect(tracker.current.afflictions.held).toBe('no');
  });

  /* The comment's other example, and a net, which pairs a different release. */
  it("reads the realm's other holds the same way", () => {
    const world = WorldGraph.load('resources/world/paradigm.jsonl.gz');
    for (const [onset, release] of [
      ['You are entangled!', 'The effects of entangle wear off!'],
      ['You are entangled in a net!', 'You work yourself free.'],
      // themajorbbs spells it without the apostrophe (OCI captures 2026-11): a second row.
      ['You are caught in the snakes coils.', 'You break free of the coils!'],
      ["You are caught in the snake's coils.", 'You break free of the coils!']
    ] as const) {
      const { tracker, feed } = feeder(shippedSpellLore(), world);
      feed('[HP=34]:');
      feed(onset);
      expect(tracker.current.afflictions.held, onset).toBe('yes');
      feed(release);
      expect(tracker.current.afflictions.held, release).toBe('no');
    }
  });

  /*
   * The mermex hunter's tendrils on OmniverseBBS (rayzor_cleric, OCI capture
   * 2026-12-27): the release fits `The … you …!`, was read as a swing that
   * missed, and `@held` went out again 50 seconds after it.
   */
  it('lets go on a release shaped like a swing that missed', () => {
    const world = WorldGraph.load('resources/world/majormud.jsonl.gz');
    const { tracker, feed } = feeder(shippedSpellLore(), world);
    feed('[HP=194/194,MA=152/152]:');
    expect(feed('The nasty mermex hunter lunges at you with its stinger, but misses!')).toBe(
      'mob-misses'
    );
    expect(feed('You are bound by sticky threads!')).toBe('spell-onset');
    expect(tracker.current.afflictions.held).toBe('yes');
    expect(feed('The organic cords binding you dissolve!')).toBe('user-buff-expired');
    expect(tracker.current.afflictions.held).toBe('no');
  });
});

/*
 * A shipped sentence read as a swing neither starts nor ends its spell, and
 * counts a miss nobody threw. 24 of them fit a miss frame.
 */
describe('the shipped sentences against the miss frames', () => {
  it('reads none of them as a swing', () => {
    const lore = shippedSpellLore();
    const rows = parseSpellMessagesCsv(
      fs.readFileSync(path.resolve('resources/world/spell-messages.csv'), 'utf8')
    );
    const sentences = rows.flatMap((row) => [row.start, row.stop]).filter((text) => text !== null);
    // Without the table the frame takes the line, so the table is what is tested.
    expect(feeder().feed('The organic cords binding you dissolve!')).toBe('mob-misses');
    expect(sentences).toContain('The organic cords binding you dissolve!');
    const { feed } = feeder(lore);
    const swings = sentences.filter((text) => feed(text).endsWith('-misses'));
    expect(swings).toEqual([]);
  });
});

/*
 * Paradigm renames `unholy aura` to `vile ward` and keeps its message record
 * (`DescMsg`), so the shipped sentences name the realm's spell too (todo 824).
 */
describe("a renamed spell, through the shipped table and the realm's message records", () => {
  it('reads the stock sentence as the renamed spell', () => {
    const world = WorldGraph.load('resources/world/paradigm.jsonl.gz');
    const rows = parseSpellMessagesCsv(
      fs.readFileSync(path.resolve('resources/world/spell-messages.csv'), 'utf8')
    );
    const start = rows.find((row) => row.spell === 'unholy aura')?.start ?? null;
    expect(start).not.toBeNull();
    const book = SpellMessageBook.fromRows(
      withRealmSpellNames(rows, world.spellsByMessage(DESC_MESSAGE_ABILITY))
    );
    expect(book.match(start!)?.starts).toEqual(
      expect.arrayContaining(['unholy aura', 'vile ward'])
    );
  });
});

/*
 * Festus on Paradigm, verbatim from OCI `logs/2026-11-27_02-51-20_festus.log`
 * (13:47:20 to 13:47:53). Both wear-off sentences are the realm's own and name
 * no spell. The tracker took each buff off the list, and the cast went half a
 * minute later, held by a clock run from the realm's duration.
 */
describe("a wear-off in the realm's own words, replayed through the tracker and Blessings", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });
  afterEach(() => vi.useRealTimers());

  const row = (spell: string): BlessingConfig => ({
    spell,
    target: 'self',
    minMana: 0,
    prioritizeOverHeal: false,
    inCombat: true,
    whileResting: false
  });

  it('casts protection from evil and zeal again as each wear-off is read', () => {
    const sent: string[] = [];
    const queue = new CommandQueue(
      { ...DEFAULT_CONFIG.automation, pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 } },
      { send: (command) => sent.push(command) }
    );
    const blessings = new Blessings(
      {
        ...DEFAULT_CONFIG.automation.spells,
        blessings: [row('protection from evil'), row('zeal')]
      },
      true,
      queue,
      { onTheGround: () => false }
    );
    const { tracker, feed } = feeder(shippedSpellLore(), undefined, (block, before) =>
      blessings.onBlock(block, before)
    );
    const prompt = (): void => {
      feed('[HP=786/MA=195]:', 'flush');
      blessings.onCharacter(tracker.current);
    };
    try {
      feed('[HP=786/MA=195]:', 'flush');
      feed('Name: Festus Ival                      Lives/CP:      9/0');
      prompt();
      expect(sent).toEqual(['protection from evil']);
      feed('You cast protection from evil, and Festus is surrounded in a white glow!');
      expect(feed('You feel safe from evil!')).toBe('spell-onset');
      prompt();
      vi.advanceTimersByTime(7_000);
      expect(sent).toEqual(['protection from evil', 'zeal']);
      expect(feed('You are filled with divine power!')).toBe('spell-onset');
      prompt();
      // Both are up: the retry floor passes and nothing is cast.
      vi.advanceTimersByTime(40_000);
      expect(sent).toHaveLength(2);

      expect(feed('You no longer feel safe from evil!')).toBe('user-buff-expired');
      prompt();
      expect(sent.slice(2)).toEqual(['protection from evil']);
      feed('You cast protection from evil, and Festus is surrounded in a white glow!');
      feed('You feel safe from evil!');
      prompt();

      vi.advanceTimersByTime(10_000);
      expect(feed('The righteousness wears off.')).toBe('user-buff-expired');
      prompt();
      expect(sent.slice(3)).toEqual(['zeal']);
    } finally {
      blessings.dispose();
      queue.dispose();
    }
  });

  /* The sheet at 13:47:50 listed three spells and not protection from evil. */
  it('casts a blessing the sheet has stopped listing', () => {
    const sent: string[] = [];
    const queue = new CommandQueue(
      { ...DEFAULT_CONFIG.automation, pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 } },
      { send: (command) => sent.push(command) }
    );
    const blessings = new Blessings(
      { ...DEFAULT_CONFIG.automation.spells, blessings: [row('protection from evil')] },
      true,
      queue,
      { onTheGround: () => false }
    );
    const { tracker, feed, ask } = feeder(shippedSpellLore());
    try {
      feed('[HP=786/MA=195]:', 'flush');
      feed('Name: Festus Ival                      Lives/CP:      9/0');
      feed('[HP=786/MA=195]:', 'flush');
      feed('You cast protection from evil, and Festus is surrounded in a white glow!');
      feed('You feel safe from evil!');
      feed('[HP=786/MA=189]:', 'flush');
      blessings.onCharacter(tracker.current);
      expect(tracker.current.buffs.map((buff) => buff.spell)).toEqual(['protection from evil']);
      expect(sent).toEqual([]);

      ask('st');
      feed('Name: Festus Ival                      Lives/CP:      9/0');
      feed('Willpower: 80     Charm:   50          MagicRes:       90');
      feed('You are surrounded by a brilliant light! (309s)');
      feed('You feel VERY lucky! (18s)');
      feed('You are filled with divine power! (3s)');
      feed('[HP=786/MA=195]:', 'flush');
      blessings.onCharacter(tracker.current);
      expect(sent).toEqual(['protection from evil']);
    } finally {
      blessings.dispose();
      queue.dispose();
    }
  });
});

/*
 * Stock MajorMUD's self-cast confirmations carry a flavour clause the frames
 * above did not allow (issue #4: a druid's and a mage's blessings recast on
 * the retry floor). Each line is verbatim from the named capture.
 */
describe('a stock MajorMUD self cast with a flavour clause', () => {
  const STOCK: readonly (readonly [string, string, string])[] = [
    // captures/056-mudcentral-status-quests-quest-gy.txt:100
    [
      'Gypsy',
      'You cast magic armour on yourself. A glimmering shield surrounds you!',
      'magic armour'
    ],
    // captures/188-mudcentral-captures-lotd-cap.txt:53
    ['Lotd', 'You cast mageshield, surrounding yourself in a shimmering field!', 'mageshield'],
    // captures/056-mudcentral-status-quests-quest-gy.txt:121
    ['Gypsy', 'You cast shadowform, transforming yourself into a shadow!', 'shadowform'],
    // captures/076-mudinfo-script-kill-with-some-goodies.txt:277
    ['Ranger', 'You cast camouflage, blending into your surroundings!', 'camouflage'],
    // captures/004-mudcentral-status-quests-quest-dr.txt:193, Techno's own sheet at :208
    [
      'Techno',
      'You cast resist cold at Techno, surrounding him with a pale blue glow.',
      'resist cold'
    ],
    // captures/020-mudcentral-status-quests-quest-wl.txt:6, JeamHadar's own sheet at :235
    [
      'JeamHadar',
      'You cast resist fire on JeamHadar, surrounding him with a pale red glow.',
      'resist fire'
    ]
  ];

  for (const [name, line, spell] of STOCK) {
    it(`establishes ${spell}`, () => {
      const { tracker, feed } = feeder(shippedSpellLore());
      feed('[HP=83/MA=61]:', 'flush');
      feed(`Name: ${name} Treeman                   Lives/CP:      5/1`);
      feed('[HP=83/MA=61]:', 'flush');
      expect(feed(line)).toBe('spell-cast');
      expect(tracker.current.buffs.map((buff) => buff.spell)).toContain(spell);
    });
  }

  it('leaves a flavoured cast on somebody else off this character', () => {
    const { tracker, feed } = feeder(shippedSpellLore());
    feed('[HP=83/MA=61]:', 'flush');
    feed('Name: Techno Treeman                   Lives/CP:      5/1');
    feed('[HP=83/MA=61]:', 'flush');
    // captures/005-mudcentral-module5-m5-walkthrough.txt:1143
    expect(feed('You cast resist fire on Someone, surrounding him with a pale red glow.')).toBe(
      'spell-cast'
    );
    expect(tracker.current.buffs).toEqual([]);
  });
});
