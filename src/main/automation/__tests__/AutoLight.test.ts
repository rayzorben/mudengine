import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoLight } from '../AutoLight';
import { CommandQueue } from '../CommandQueue';
import { DEFAULT_CONFIG, type AutomationConfig, type MovementConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { domainOf, type Block, type BlockType } from '../../../shared/blocks';
import { wireItem, type ItemEntity } from '../../../shared/entities';
import type { SafetyDecision } from '../../../shared/automation';
import { carriedLights, sightOf, wornVision } from '../../../shared/light';
import { recordOffers, type Offered } from './offered';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

const movement = (over: Partial<MovementConfig> = {}): MovementConfig => ({
  ...DEFAULT_CONFIG.automation.movement,
  ...over
});

/** The realm's torch: a light with reach 100. */
function torch(over: Partial<ItemEntity> = {}): ItemEntity {
  return {
    ...wireItem('torch'),
    kind: 'light',
    abilities: [[54, 100]],
    ...over
  };
}

/** A character in the realm, with its sight worked out from the pack and `vision`. */
function character(
  items: ItemEntity[],
  vision = 0,
  over: Partial<CharacterState> = {}
): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    race: 'Kang',
    room: { ...base.room, map: 1, number: 2147, name: 'Town Gates' },
    inventory: { ...base.inventory, items, wealth: 100 },
    sight: sightOf(vision + wornVision(items), carriedLights(items), true),
    ...over
  };
}

let seq = 0;
function block(type: BlockType, groups: Record<string, string> = {}): Block {
  seq += 1;
  return {
    seq,
    at: 1_700_000_000_000 + seq,
    type,
    domain: domainOf(type),
    groups,
    text: '',
    terminator: 'newline',
    confidence: 0.8
  };
}

let sent: string[];
let decisions: SafetyDecision[];
let queue: CommandQueue;
let offers: Offered;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  decisions = [];
  queue = new CommandQueue(automation, { send: (command) => sent.push(command) });
  offers = recordOffers(queue);
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const make = (config: MovementConfig = movement(), enabled = true): AutoLight =>
  new AutoLight(config, enabled, queue, { decided: (decision) => decisions.push(decision) });
const drain = (): void => void vi.advanceTimersByTime(500);
/** Past the round a failed cast spent: a round and the slack `CastRound` gives one with no blows. */
const ROUND_MS = tuning().hunting.roundSeconds * 1000 + tuning().spells.castSlackMs;

describe('before a step into the dark', () => {
  it('lights a carried torch ahead of the step, and says so', () => {
    const auto = make();
    auto.beforeStep({ name: 'Sewer Tunnel', light: -175 }, character([torch()]));
    drain();
    expect(sent).toEqual(['light torch']);
    expect(offers.decisionOf('light torch')).toBe('light-lit');
    expect(decisions).toEqual([expect.objectContaining({ action: 'light', acted: true })]);
  });

  it('does nothing for a room the realm records no level for', () => {
    make().beforeStep({ name: 'Town Gates', light: undefined }, character([torch()]));
    drain();
    expect(sent).toEqual([]);
    expect(decisions).toEqual([]);
  });

  /* A Gaunt One sees a −175 room at 25: no torch, no decision to explain. */
  it('does nothing for a race that sees the room already', () => {
    make().beforeStep({ name: 'Dark Cave', light: -175 }, character([torch()], 200));
    drain();
    expect(sent).toEqual([]);
    expect(decisions).toEqual([]);
  });

  it('does nothing when a usable light is already lit', () => {
    make().beforeStep(
      { name: 'Sewer Tunnel', light: -175 },
      character([torch({ equipped: true, slot: 'Readied', charges: 62 })])
    );
    drain();
    expect(sent).toEqual([]);
  });

  /* The server refuses `light` over an occupied slot, a burnt-out torch included. */
  it('puts a spent light down before lighting the next', () => {
    make().beforeStep(
      { name: 'Sewer Tunnel', light: -175 },
      character([torch({ equipped: true, slot: 'Readied', charges: 0 }), torch()])
    );
    drain();
    expect(sent).toEqual(['remove torch', 'light torch']);
  });

  it('refuses out loud, once, when no carried light would make the room readable', () => {
    const auto = make();
    const state = character([torch()]);
    auto.beforeStep({ name: 'Lower Mine Tunnel', light: -325 }, state);
    auto.beforeStep({ name: 'Lower Mine Tunnel', light: -325 }, state);
    drain();
    expect(sent).toEqual([]);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ action: 'light', acted: false });
    expect(decisions[0]?.refused).toContain('torch (100)');
  });

  /* Frozen Cavern's Dark Hole at −375: a mirrored lantern (225) would read it, and is left unlit. */
  it('lights nothing in a room past lighting, saying so once', () => {
    const lantern = { ...wireItem('mirrored lantern'), kind: 'light' as const };
    const state = character([{ ...lantern, abilities: [[54, 225]] }]);
    const auto = make();
    auto.beforeStep({ name: 'Frozen Cavern, Dark Hole', light: -375 }, state);
    auto.beforeStep({ name: 'Frozen Cavern, Dark Hole', light: -375 }, state);
    drain();
    expect(sent).toEqual([]);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]?.refused).toBe(t('automation.light.refusalPast', { level: -375 }));
    // Positive control: at the line it is lit.
    auto.beforeStep({ name: 'Putrid Hollow', light: -350 }, state);
    drain();
    expect(sent).toEqual(['light mirrored lantern']);
  });

  it('refuses out loud with nothing in the pack', () => {
    make().beforeStep({ name: 'Sewer Tunnel', light: -175 }, character([]));
    drain();
    expect(sent).toEqual([]);
    expect(decisions[0]).toMatchObject({ acted: false });
  });

  it('is a setting, and off it does nothing at all', () => {
    make(movement({ provideLight: false })).beforeStep(
      { name: 'Sewer Tunnel', light: -175 },
      character([torch()])
    );
    make(movement(), false).beforeStep({ name: 'Sewer Tunnel', light: -175 }, character([torch()]));
    drain();
    expect(sent).toEqual([]);
  });

  it('lights dim rooms only when asked to', () => {
    make().beforeStep({ name: 'Dim Hall', light: -50 }, character([torch()]));
    drain();
    expect(sent).toEqual([]);
    make(movement({ lightDimRooms: true })).beforeStep(
      { name: 'Dim Hall', light: -50 },
      character([torch()])
    );
    drain();
    expect(sent).toEqual(['light torch']);
  });
});

describe('on arriving somewhere dark', () => {
  it('lights when the server says the room is unreadable, once per room', () => {
    const auto = make();
    const base = character([torch()]);
    const dark: CharacterState = {
      ...base,
      room: { ...base.room, map: 1, number: 607, light: 'pitch black', lightLevel: -175 }
    };
    auto.onCharacter(dark, false);
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual(['light torch']);
  });

  /*
   * The decision was once per room, full stop — so a light that reached the
   * pack after the arrival was never considered. Live, 2026-09-04: a very dark
   * room, an empty pack refused out loud, then a glowing pearl on the next `i`
   * and nothing lit for the rest of the stay. The pack changing is a new
   * question about the same room; the same pack again is not.
   */
  it('decides again when a light reaches the pack after arriving in the dark', () => {
    const auto = make();
    const empty = character([]);
    const dark: CharacterState = {
      ...empty,
      room: { ...empty.room, map: 1, number: 607, light: 'very dark', lightLevel: -175 }
    };
    auto.onCharacter(dark, false);
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual([]);
    expect(decisions.map((decision) => decision.acted)).toEqual([false]);

    const pearl = torch({ name: 'glowing pearl', abilities: [[54, 25]] });
    const withPearl = character([pearl], 0, { room: dark.room });
    auto.onCharacter(withPearl, false);
    auto.onCharacter(withPearl, false);
    drain();
    expect(sent).toEqual(['light glowing pearl']);

    // Lit, the same room asks nothing more.
    const lit = character([{ ...pearl, equipped: true, slot: 'Readied' }], 0, { room: dark.room });
    auto.onCharacter(lit, false);
    drain();
    expect(sent).toEqual(['light glowing pearl']);
  });

  it('reads the room again once the light is lit in a room the server would not describe', () => {
    const auto = make();
    const base = character([torch({ equipped: true, slot: 'Readied' })]);
    const dark: CharacterState = { ...base, room: { ...base.room, light: 'pitch black' } };
    auto.onBlock(block('user-equipped', { item: 'torch' }), dark);
    drain();
    expect(sent).toEqual(['l']);
  });

  it('tries the strongest usable light, as a guess, where the realm has no level', () => {
    const auto = make();
    const base = character([torch(), { ...torch({ name: 'moon-lamp' }), abilities: [[54, 200]] }]);
    const dark: CharacterState = {
      ...base,
      room: { ...base.room, map: null, number: null, light: 'very dark' }
    };
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual(['light moon-lamp']);
    expect(decisions[0]?.refused).toContain('moon-lamp');
  });
});

describe('putting the light out', () => {
  it('removes a lit torch in a lit room while nothing is walking', () => {
    const auto = make();
    const lit = character([torch({ equipped: true, slot: 'Readied', charges: 62 })]);
    auto.onCharacter(lit, false);
    drain();
    expect(sent).toEqual(['remove torch']);
    expect(offers.decisionOf('remove torch')).toBe('light-out');
  });

  it('never mid-route, never in the dark, never in a room it cannot place, and never when told not to', () => {
    const lit = character([torch({ equipped: true, slot: 'Readied', charges: 62 })]);
    make().onCharacter(lit, true);
    make().onCharacter({ ...lit, room: { ...lit.room, lightLevel: -175 } }, false);
    make().onCharacter({ ...lit, room: { ...lit.room, map: null, number: null } }, false);
    make(movement({ extinguishInLight: false })).onCharacter(lit, false);
    drain();
    expect(sent).toEqual([]);
  });

  /* Six typed `e` sent a `remove` of the light once per room, all six in the last (todo 88). */
  it('waits for the moves typed ahead, then removes it once', () => {
    let moves = 6;
    const auto = new AutoLight(movement(), true, queue, { moveInFlight: () => moves > 0 });
    const lit = character([torch({ equipped: true, slot: 'Readied', charges: 62 })]);
    for (; moves > 0; moves -= 1) {
      auto.onCharacter({ ...lit, room: { ...lit.room, number: 100 + moves } }, false);
    }
    drain();
    expect(sent).toEqual([]);
    auto.onCharacter(lit, false);
    drain();
    expect(sent).toEqual(['remove torch']);
  });

  it('drops the remove when a move is typed before it goes out', () => {
    let moves = 0;
    const auto = new AutoLight(movement(), true, queue, { moveInFlight: () => moves > 0 });
    queue.noteTyping(true);
    auto.onCharacter(character([torch({ equipped: true, slot: 'Readied', charges: 62 })]), false);
    moves = 1;
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual([]);
  });

  it('leaves the torch lit for a race whose vision needs it in this room', () => {
    // −100 with vision 0 and torch 100 reads 0; without the torch, −100 is
    // barely visible — readable, so the torch comes out. With dim rooms on
    // it stays lit.
    const lit = character([torch({ equipped: true, slot: 'Readied', charges: 62 })]);
    make(movement({ lightDimRooms: true })).onCharacter(
      { ...lit, room: { ...lit.room, lightLevel: -100 } },
      false
    );
    drain();
    expect(sent).toEqual([]);
  });
});

describe('not saying the same thing twice', () => {
  /*
   * Found by review, reproduced: only the refusal branch deduplicated, so a
   * dark room the client could not *place* — where there is no room key to
   * compare — asked for the same torch on every status line, in the movement
   * band, for as long as the character stood there.
   */
  it('asks once for a dark room it cannot place, not once per status line', () => {
    const auto = make();
    const base = character([torch()]);
    const lost: CharacterState = {
      ...base,
      room: { ...base.room, map: null, number: null, light: 'pitch black' }
    };
    for (let line = 0; line < 4; line += 1) auto.onCharacter(lost, false);
    drain();
    expect(sent).toEqual(['light torch']);
  });

  /* GitHub #16: under a globe of darkness every room prints pitch black, and no torch reads one. */
  it('lights nothing for a blind character, and says why once', () => {
    const auto = make();
    const base = character([torch()]);
    const blind: CharacterState = {
      ...base,
      afflictions: { ...base.afflictions, blind: 'yes' },
      room: { ...base.room, map: 1, number: 18, light: 'pitch black' }
    };
    for (let line = 0; line < 3; line += 1) auto.onCharacter(blind, false);
    // The next room of a walk that goes on blind says nothing new.
    auto.onCharacter({ ...blind, room: { ...blind.room, number: 19 } }, true);
    drain();
    expect(sent).toEqual([]);
    expect(auto.couldReady(blind)).toBe(false);
    expect(decisions.map((decision) => decision.refused)).toEqual([
      t('automation.light.refusalBlind')
    ]);
  });

  /*
   * And the other half: a room left is a room whose memory goes with it.
   * `arrivalLitIn` was a single slot cleared only by a new connection, so
   * walking out of a dark room and back in by a typed direction found it still
   * set and did nothing at all — no light, and nothing in the trace.
   */
  it('lights again on returning to a dark room after a lit one', () => {
    const auto = make();
    const base = character([torch()]);
    const dark: CharacterState = {
      ...base,
      room: { ...base.room, map: 1, number: 607, light: 'pitch black', lightLevel: -175 }
    };
    const lit: CharacterState = {
      ...base,
      room: { ...base.room, map: 1, number: 608, light: null, lightLevel: 0 }
    };
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual(['light torch']);

    auto.onCharacter(lit, false);
    drain();
    auto.onCharacter(dark, false);
    drain();
    expect(sent.filter((command) => command === 'light torch')).toHaveLength(2);
  });
});

describe('what it stands down for', () => {
  /* Every module that spends a command in a crisis yields to the escape. */
  it('lights nothing while the character is running away', () => {
    const auto = new AutoLight(movement(), true, queue, {
      decided: (decision) => decisions.push(decision),
      escaping: () => true
    });
    auto.beforeStep({ name: 'Sewer Tunnel', light: -175 }, character([torch()]));
    drain();
    expect(sent).toEqual([]);
    expect(decisions).toEqual([]);
  });

  /*
   * The server has just said the room is dark and the realm records no level
   * for it. Pricing the absent column as *lit* would let missing data outrank
   * the wire, which is the one direction this client never reads it.
   */
  it('does not let an absent realm level outrank the server saying it is dark', () => {
    const auto = make();
    const base = character([torch()]);
    const dark: CharacterState = {
      ...base,
      room: { ...base.room, map: 1, number: 999, light: 'pitch black' }
    };
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual(['light torch']);
  });
});

/*
 * The walker's question, asked one statement before this module runs on the
 * same state (`SessionManager.onCharacter`): a blinding room prints no block,
 * the walk cannot place the character, and it used to stop there — 1ms before
 * `light torch` went out. So it asks whether a light is coming and waits.
 */
describe('whether a light is coming', () => {
  it('answers yes for an unlit light in the pack', () => {
    expect(make().couldReady(character([torch()]))).toBe(true);
  });

  /*
   * And no for one already lit: the room is dark *with* it, so another command
   * changes nothing and the walk should stop and say so.
   */
  it('answers no when the only light is already lit', () => {
    expect(
      make().couldReady(character([torch({ equipped: true, slot: 'Readied', charges: 62 })]))
    ).toBe(false);
  });

  /* A spent light is absent as far as the server is concerned. */
  it('answers no for a spent light, and yes for a spare beside it', () => {
    const spent = torch({ equipped: true, slot: 'Readied', charges: 0 });
    expect(make().couldReady(character([spent]))).toBe(false);
    expect(make().couldReady(character([spent, torch()]))).toBe(true);
  });

  it('answers no with nothing carried, and no while the feature is off', () => {
    expect(make().couldReady(character([]))).toBe(false);
    expect(make(movement({ provideLight: false })).couldReady(character([torch()]))).toBe(false);
    expect(make(movement(), false).couldReady(character([torch()]))).toBe(false);
  });

  /* Nothing is lit in a room past lighting, so the walk does not wait for it. */
  it('answers no in a room past lighting', () => {
    const at = (lightLevel: number): CharacterState => {
      const state = character([torch()]);
      return { ...state, room: { ...state.room, lightLevel } };
    };
    expect(make().couldReady(at(-375))).toBe(false);
    // Positive control: at the line a light still comes.
    expect(make().couldReady(at(-350))).toBe(true);
  });

  /* Nothing is lit on the way out of a lair; the walk stops instead of waiting. */
  it('answers no while an escape is in flight', () => {
    const auto = new AutoLight(movement(), true, queue, { escaping: () => true });
    expect(auto.couldReady(character([torch()]))).toBe(false);
  });
});

/*
 * Stock MajorMUD's and GreaterMUD's illuminate: block 4012 is `giveitem 1085`,
 * a light ball of reach 100, and the server prints nothing for the item.
 */
describe('a light a spell makes', () => {
  const ILLUMINATE = {
    kind: 'item',
    spell: 'illuminate',
    short: 'illu',
    mana: 4,
    item: 'light ball',
    reach: 100
  } as const;
  const casting = (): AutoLight =>
    new AutoLight(movement(), true, queue, {
      decided: (decision) => decisions.push(decision),
      castLights: () => [ILLUMINATE]
    });
  const mage = (items: ItemEntity[] = [], mana: number | null = 20): CharacterState => {
    const state = character(items);
    return {
      ...state,
      vitals: { ...state.vitals, mana },
      spellbook: [{ name: 'illuminate', short: 'illu', level: 2, cost: 4 }]
    };
  };
  const ball = (over: Partial<ItemEntity> = {}): ItemEntity => ({
    ...wireItem('light ball'),
    kind: 'light',
    abilities: [[54, 100]],
    ...over
  });

  it('casts it with nothing carried, and lights what it hands over', () => {
    casting().beforeStep({ name: 'Sewer Tunnel', light: -175 }, mage());
    drain();
    expect(sent).toEqual(['illu', 'light light ball']);
    expect(offers.decisionOf('illu')).toBe('light-lit');
    expect(decisions).toEqual([expect.objectContaining({ action: 'light', acted: true })]);
  });

  it('lights a light ball already carried without casting again', () => {
    casting().beforeStep({ name: 'Sewer Tunnel', light: -175 }, mage([ball()]));
    drain();
    expect(sent).toEqual(['light light ball']);
  });

  /* yangmajor, 2026-12-29 18:54:21: the White Marble Corridor read `dimly lit`
     by the ball that burnt out, and Yang followed Rayzor through four dark
     rooms before a ball was lit. */
  it('lights the next light ball when the lit one burns out in a room recorded as dark', () => {
    const auto = casting();
    const spare = ball();
    const before = mage([ball({ equipped: true, slot: 'Readied', charges: 1 }), spare]);
    const corridor = { ...before.room, lightLevel: -175, light: 'dimly lit' as const };
    auto.onCharacter({ ...before, room: corridor }, false);
    drain();
    expect(sent).toEqual([]);
    const after = { ...mage([spare]), room: corridor };
    auto.onBlock(block('light-out', { item: 'light ball' }), after);
    drain();
    expect(sent).toEqual(['light light ball']);
  });

  it('removes a burned-out light before the cast', () => {
    const spent = torch({ equipped: true, slot: 'Readied', charges: 0 });
    casting().beforeStep({ name: 'Sewer Tunnel', light: -175 }, mage([spent]));
    drain();
    expect(sent).toEqual(['remove torch', 'illu', 'light light ball']);
  });

  it('casts nothing for a character whose spellbook does not list it', () => {
    casting().beforeStep({ name: 'Sewer Tunnel', light: -175 }, character([]));
    drain();
    expect(sent).toEqual([]);
    expect(decisions.at(-1)?.refused).toBe(t('automation.light.refusalNothingCarried'));
  });

  it('casts nothing a light ball would not make readable, or on mana the status line says is short', () => {
    casting().beforeStep({ name: 'Black Pit', light: -300 }, mage());
    drain();
    expect(sent).toEqual([]);
    casting().beforeStep({ name: 'Sewer Tunnel', light: -175 }, mage([], 3));
    drain();
    expect(sent).toEqual([]);
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.light.refusalCastMana', { spell: 'illuminate', item: 'light ball', mana: 4 })
    );
    // Positive control: unstated mana is tried.
    casting().beforeStep({ name: 'Sewer Tunnel', light: -175 }, mage([], null));
    drain();
    expect(sent).toEqual(['illu', 'light light ball']);
  });

  it('asks again in the same dark room after the cast failed, once the first ask expired', () => {
    const auto = casting();
    const base = mage();
    const dark: CharacterState = { ...base, room: { ...base.room, light: 'very dark' } };
    const next: CharacterState = { ...dark, room: { ...dark.room, number: 2148 } };
    const once = ['illu', 'light light ball'];
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual(once);
    // Another spell's failure opens nothing: the decision for this room and pack is spent.
    auto.onBlock(block('spell-failed', { spell: 'bless' }), dark);
    vi.advanceTimersByTime(5000);
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual(once);
    // The cast's own failure opens it, and the next ask waits for the first to expire.
    auto.onCharacter(next, false);
    drain();
    auto.onBlock(block('spell-failed', { spell: 'illuminate' }), next);
    expect(decisions.at(-1)).toMatchObject({
      acted: false,
      refused: t('automation.light.castMissed', { spell: 'illuminate' })
    });
    auto.onCharacter(next, false);
    drain();
    expect(sent).toEqual([...once, ...once]);
    vi.advanceTimersByTime(ROUND_MS);
    auto.onCharacter(next, false);
    drain();
    expect(sent).toEqual([...once, ...once, ...once]);
  });

  it('tells the walk a light is coming, and not when one is lit already', () => {
    expect(casting().couldReady(mage())).toBe(true);
    expect(casting().couldReady(mage([], 3))).toBe(false);
    const lit = ball({ equipped: true, slot: 'Readied', charges: 700 });
    expect(casting().couldReady(mage([lit]))).toBe(false);
    expect(make().couldReady(mage())).toBe(false);
  });
});

/*
 * Starlight, spell 26 in stock MajorMUD and Paradigm: `RoomIllu` 175 on its
 * caster while it is up, which the tracker adds to `sight.vision`. Realm
 * databases and GreaterMUD source, 2026-12-10; no capture of the cast.
 */
describe('a spell that lights its caster', () => {
  const STARLIGHT = {
    kind: 'self',
    spell: 'starlight',
    short: 'star',
    mana: 4,
    reach: 175
  } as const;
  const casting = (): AutoLight =>
    new AutoLight(movement(), true, queue, {
      decided: (decision) => decisions.push(decision),
      castLights: () => [STARLIGHT]
    });
  /** A druid; `lit` is starlight up, as the tracker states it. */
  const druid = (
    items: ItemEntity[] = [],
    mana: number | null = 20,
    lit = false
  ): CharacterState => {
    const state = character(items, lit ? STARLIGHT.reach : 0);
    return {
      ...state,
      vitals: { ...state.vitals, mana },
      spellbook: [{ name: 'starlight', short: 'star', level: 1, cost: 4 }],
      buffs: lit ? [{ spell: 'starlight', by: null, appliedAt: 0 }] : []
    };
  };
  const SEWER = { name: 'Sewer Tunnel', light: -175 };

  it('casts it ahead of a dark step with nothing carried, and lights nothing behind it', () => {
    casting().beforeStep(SEWER, druid());
    drain();
    expect(sent).toEqual(['star']);
    expect(offers.decisionOf('star')).toBe('light-lit');
    expect(decisions).toEqual([expect.objectContaining({ action: 'light', acted: true })]);
  });

  it('casts nothing while it is up, and casts again once it has faded', () => {
    const auto = casting();
    auto.beforeStep(SEWER, druid([], 20, true));
    drain();
    expect(sent).toEqual([]);
    expect(decisions).toEqual([]);
    auto.beforeStep(SEWER, druid());
    drain();
    expect(sent).toEqual(['star']);
  });

  it('is not cast again over a room still too dark with it up', () => {
    const auto = casting();
    auto.beforeStep({ name: 'Black Pit', light: -340 }, druid([], 20, true));
    drain();
    expect(sent).toEqual([]);
    expect(decisions.at(-1)?.refused).toBe(t('automation.light.refusalNothingCarried'));
    expect(auto.couldReady(druid([], 20, true))).toBe(false);
  });

  it('lights a carried torch that would do in its place', () => {
    casting().beforeStep(SEWER, druid([torch()]));
    drain();
    expect(sent).toEqual(['light torch']);
  });

  it('is cast over a lit torch that does not reach, and the torch stays', () => {
    const lit = torch({ equipped: true, slot: 'Readied', charges: 5 });
    casting().beforeStep({ name: 'Deep Cave', light: -300 }, druid([lit]));
    drain();
    expect(sent).toEqual(['star']);
  });

  it('is not cast on mana the status line says is short, and says what it costs', () => {
    casting().beforeStep(SEWER, druid([], 3));
    drain();
    expect(sent).toEqual([]);
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.light.refusalCastManaSelf', { spell: 'starlight', mana: 4 })
    );
  });

  it('looks once it is up in a room the game would not describe', () => {
    const auto = casting();
    const base = druid();
    const dark: CharacterState = { ...base, room: { ...base.room, light: 'pitch black' } };
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual(['star']);
    // Nothing is looked at until the spell is up.
    auto.onCharacter({ ...dark, vitals: { ...dark.vitals, mana: 16 } }, false);
    drain();
    expect(sent).toEqual(['star']);
    const lit = druid([], 16, true);
    const litDark: CharacterState = { ...lit, room: dark.room };
    auto.onCharacter(litDark, false);
    drain();
    expect(sent).toEqual(['star', 'l']);
    // Once: the phrase is restated until the look is answered.
    auto.onCharacter(litDark, false);
    drain();
    expect(sent).toEqual(['star', 'l']);
  });

  it('does not look after a cast made ahead of a step from a room already read', () => {
    const auto = casting();
    auto.beforeStep(SEWER, druid());
    auto.onCharacter(druid([], 16, true), false);
    drain();
    expect(sent).toEqual(['star']);
  });

  it('asks again after the cast failed, once the first ask expired', () => {
    const auto = casting();
    const base = druid();
    const dark: CharacterState = { ...base, room: { ...base.room, light: 'very dark' } };
    auto.onCharacter(dark, false);
    drain();
    auto.onBlock(block('spell-failed', { spell: 'starlight' }), dark);
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.light.castMissed', { spell: 'starlight' })
    );
    vi.advanceTimersByTime(5000);
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual(['star']);
    vi.advanceTimersByTime(ROUND_MS);
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual(['star', 'star']);
  });

  /* Yin, 2026-12-30 05:13:11 (mudcap t=2504929): `star` went 1 ms behind `You
     attempt to cast starlight, but fail.` for the walk's next step, and was
     answered `You have already cast a spell this round!`. */
  it('does not cast again for the step ahead in the round a cast failed in', () => {
    const auto = casting();
    const base = druid();
    const dark: CharacterState = { ...base, room: { ...base.room, light: 'very dark' } };
    auto.onCharacter(dark, false);
    drain();
    expect(sent).toEqual(['star']);
    auto.onBlock(block('spell-failed', { spell: 'starlight' }), dark);
    auto.beforeStep({ name: 'Dark Tunnel', light: -175 }, dark);
    drain();
    expect(sent).toEqual(['star']);
    // Positive control: the same step once the round is over.
    vi.advanceTimersByTime(ROUND_MS);
    auto.beforeStep({ name: 'Dark Tunnel', light: -175 }, dark);
    drain();
    expect(sent).toEqual(['star', 'star']);
  });

  it('tells the walk a light is coming, and not once it is up', () => {
    expect(casting().couldReady(druid())).toBe(true);
    expect(casting().couldReady(druid([], 3))).toBe(false);
    expect(casting().couldReady(druid([], 20, true))).toBe(false);
  });
});

/*
 * rayzor, 2026-10-09 (todo 30): a lit torch in a sewer under `lightDimRooms`,
 * a brass lamp in the pack, and `light brass lamp` refused 118 times.
 */
describe('a lit light that does not reach', () => {
  const lamp = (over: Partial<ItemEntity> = {}): ItemEntity => ({
    ...wireItem('brass lamp'),
    kind: 'light',
    abilities: [[54, 175]],
    ...over
  });
  const litTorch = (): ItemEntity => torch({ equipped: true, slot: 'Readied', charges: 5 });
  const dim = movement({ lightDimRooms: true });

  it('is removed before the light that reaches is lit', () => {
    make(dim).beforeStep({ name: 'Sewer Tunnel', light: -175 }, character([litTorch(), lamp()]));
    drain();
    expect(sent).toEqual(['remove torch', 'light brass lamp']);
  });

  it('is not swapped back while the lamp is lit and reaches', () => {
    const auto = make(dim);
    const state = character([torch(), lamp({ equipped: true, slot: 'Readied', charges: 300 })]);
    auto.beforeStep({ name: 'Sewer Tunnel', light: -175 }, state);
    auto.beforeStep({ name: 'Dim Hall', light: -50 }, state);
    drain();
    expect(sent).toEqual([]);
  });

  it('stops asking once the game says something is lit, and says why', () => {
    const auto = make(dim);
    const state = character([torch(), lamp()]);
    auto.beforeStep({ name: 'Sewer Tunnel', light: -175 }, state);
    drain();
    expect(sent).toEqual(['light brass lamp']);
    auto.onBlock(block('light-refused'), state);
    auto.beforeStep({ name: 'Sewer Junction', light: -175 }, state);
    auto.onCharacter({ ...state, room: { ...state.room, number: 3000, light: 'dimly lit' } }, true);
    drain();
    expect(sent).toEqual(['light brass lamp']);
    expect(decisions.at(-1)).toMatchObject({ action: 'light', acted: false });
    expect(decisions.at(-1)?.refused).toContain('brass lamp');
  });

  it('asks again once a listing has read the slot', () => {
    const auto = make(dim);
    const state = character([torch(), lamp()]);
    auto.beforeStep({ name: 'Sewer Tunnel', light: -175 }, state);
    drain();
    auto.onBlock(block('light-refused'), state);
    auto.onListing();
    const listed = character([litTorch(), lamp()]);
    auto.beforeStep({ name: 'Sewer Junction', light: -175 }, listed);
    drain();
    expect(sent).toEqual(['light brass lamp', 'remove torch', 'light brass lamp']);
  });
});
