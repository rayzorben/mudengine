import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EquipmentManager, type EquipmentSources } from '../EquipmentManager';
import { CommandQueue } from './../CommandQueue';
import { tuning } from '../../app/tuning';
import { t } from '../../app/i18n';
import type { DecisionKind } from '../../../shared/decisionSettings';
import {
  EMPTY_CHARACTER,
  NO_FIGHT_SIGNS,
  type CarriedItem,
  type CharacterState
} from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig, type GearConfig } from '../../../shared/config';
import { wireItem, type MobEntity } from '../../../shared/entities';
import { OFF_HAND, WEAPON_HAND } from '../../../shared/items';
import { UNKNOWN_WEARER, type GearSet, type RestFor } from '../../../shared/gear';
import { DEFAULT_GEAR_WEIGHTS } from '../../../shared/gearWeighing';
import { classifyOccupant } from '../../../shared/mobs';
import { domainOf, type Block } from '../../../shared/blocks';
import type { PlaceItem } from '../../../shared/placeGear';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

/*
 * The report's own example, verbatim in shape: plate boots while fighting,
 * brown leather boots while walking, and one boss the lap otherwise fights
 * with what the character had on.
 */
const SETS: GearSet[] = [
  { name: 'Moving', when: 'moving', mob: '', wear: ['brown leather boots'] },
  { name: 'Boss', when: 'fighting', mob: 'nasty sandworm', wear: ['nexus spear'] }
];

const SLOTS: Record<string, string> = {
  'plate boots': 'Feet',
  'brown leather boots': 'Feet',
  lifestealer: WEAPON_HAND,
  'nexus spear': WEAPON_HAND,
  'golden chalice': OFF_HAND
};

const gear = (over: Partial<GearConfig> = {}): GearConfig => ({
  ...DEFAULT_CONFIG.automation.gear,
  enabled: true,
  sets: SETS,
  ...over
});

const carried = (name: string): CarriedItem => ({ ...wireItem(name) });
const worn = (name: string, slot: string): CarriedItem => ({
  ...wireItem(name),
  slot,
  equipped: true
});

function standing(items: CarriedItem[], over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game' as const,
    inventory: { ...base.inventory, items, listedAt: 1_000 },
    ...over
  };
}

const fighting = (target: string | null, items: CarriedItem[]): CharacterState =>
  standing(items, {
    inCombat: true,
    combat: { ...structuredClone(EMPTY_CHARACTER).combat, target }
  });

let sent: string[];
/** The decision each sent command carries (todo 119). */
let kinds: Array<DecisionKind | undefined>;
let notices: string[];
let queue: CommandQueue;
let clock: number;

const sources = (over: Partial<EquipmentSources> = {}): EquipmentSources => ({
  slotOf: (name) => SLOTS[name] ?? null,
  handsOf: (name) => (name === 'nexus spear' ? 2 : 1),
  opensWithBackstab: () => false,
  blessSwap: () => ({ yieldHand: () => null }),
  exposureAt: () => ({ hits: {}, from: {}, roomSpell: null }),
  foes: (state) => state.room.occupants,
  passageStoppers: () => [],
  goingOn: () => [],
  weighing: () => ({ weights: DEFAULT_GEAR_WEIGHTS, casts: true, sneaks: false }),
  placeItem: () => null,
  restFor: () => null,
  wearer: () => UNKNOWN_WEARER,
  refusesBackstabWith: () => false,
  signs: NO_FIGHT_SIGNS,
  ...over
});

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  notices = [];
  clock = Date.now();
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

const make = (config = gear(), over: Partial<EquipmentSources> = {}): EquipmentManager =>
  new EquipmentManager(
    config,
    true,
    queue,
    sources(over),
    { notice: (message) => notices.push(message) },
    () => clock
  );

describe('which kit to be in', () => {
  it('swaps only the slot a moving set names, leaving the rest alone', () => {
    const pack = [
      worn('plate boots', 'Feet'),
      worn('lifestealer', WEAPON_HAND),
      carried('brown leather boots')
    ];
    make().onCharacter(standing(pack), true);
    expect(sent).toEqual(['wear brown leather boots']);
  });

  /*
   * The two-handed dance, driven by the situation rather than by a press: the
   * boss row's weapon needs the hand the chalice is in.
   */
  it('takes the off-hand off for the boss set’s two-handed weapon', () => {
    const pack = [
      worn('golden chalice', OFF_HAND),
      worn('lifestealer', WEAPON_HAND),
      worn('plate boots', 'Feet'),
      carried('nexus spear')
    ];
    make().onCharacter(fighting('nasty sandworm', pack), false);
    expect(sent).toEqual(['remove golden chalice', 'wear nexus spear']);
  });

  it('leaves another monster to what is worn', () => {
    const pack = [
      worn('lifestealer', WEAPON_HAND),
      worn('plate boots', 'Feet'),
      carried('nexus spear')
    ];
    make().onCharacter(fighting('big sandworm', pack), false);
    expect(sent).toEqual([]);
  });

  it('sends nothing with the switch off, or off an unread pack', () => {
    const pack = [worn('plate boots', 'Feet'), carried('brown leather boots')];
    // Positive control: the same walk with the switch on and the pack read.
    make().onCharacter(standing(pack), true);
    expect(sent).toEqual(['wear brown leather boots']);
    sent.length = 0;
    make(gear({ enabled: false })).onCharacter(standing(pack), true);
    const unread = standing(pack);
    make().onCharacter({ ...unread, inventory: { ...unread.inventory, listedAt: null } }, true);
    expect(sent).toEqual([]);
  });

  /* The retry floor: a `wear` the server swallowed is not resent per line. */
  it('does not repeat a command on every status line', () => {
    const manager = make();
    const state = standing([worn('plate boots', 'Feet'), carried('brown leather boots')]);
    manager.onCharacter(state, true);
    manager.onCharacter(state, true);
    expect(sent).toEqual(['wear brown leather boots']);
  });

  /*
   * The floor ends when the pack shows the answer: a character that walks,
   * stops and walks again inside half a minute must not have the second swap
   * held by the first one's retry floor.
   */
  it('sends a swap again once the pack has shown the first one', () => {
    const manager = make();
    const walking = [
      worn('plate boots', 'Feet'),
      worn('lifestealer', WEAPON_HAND),
      carried('brown leather boots')
    ];
    manager.onCharacter(standing(walking), true);
    expect(sent).toEqual(['wear brown leather boots']);
    // The walk over with the leather boots on: the plate boots they replaced go back.
    const stopped = [
      worn('brown leather boots', 'Feet'),
      worn('lifestealer', WEAPON_HAND),
      carried('plate boots')
    ];
    manager.onCharacter(standing(stopped), false);
    expect(sent).toEqual(['wear brown leather boots', 'wear plate boots']);
    // The plate is back on and the walk goes on, all inside the floor.
    manager.onCharacter(standing(walking), true);
    expect(sent).toEqual([
      'wear brown leather boots',
      'wear plate boots',
      'wear brown leather boots'
    ]);
  });

  /* The floor counts sends: a `wear` that never left the queue holds nothing back. */
  it('asks again at once for a command the queue dropped unsent', () => {
    const manager = make();
    const state = standing([worn('plate boots', 'Feet'), carried('brown leather boots')]);
    queue.noteTyping(true);
    manager.onCharacter(state, true);
    expect(queue.cancel((intent) => intent.command === 'wear brown leather boots')).toBe(1);
    expect(sent).toEqual([]);
    queue.noteTyping(false);
    manager.onCharacter(state, true);
    expect(sent).toEqual(['wear brown leather boots']);
  });

  it('sends an unanswered command again after the retry floor', () => {
    const manager = make();
    const state = standing([worn('plate boots', 'Feet'), carried('brown leather boots')]);
    manager.onCharacter(state, true);
    clock += 60_000;
    manager.onCharacter(state, true);
    expect(sent).toEqual(['wear brown leather boots', 'wear brown leather boots']);
  });

  /*
   * What a set took off is owed across a lost link: the character comes back
   * in the set's boots, and the ones they replaced are still to go back on.
   */
  it('still puts back what a set took off after a reset', () => {
    const manager = make();
    manager.onCharacter(
      standing([worn('plate boots', 'Feet'), carried('brown leather boots')]),
      true
    );
    expect(sent).toEqual(['wear brown leather boots']);
    manager.reset();
    manager.onCharacter(
      standing([worn('brown leather boots', 'Feet'), carried('plate boots')]),
      false
    );
    expect(sent).toEqual(['wear brown leather boots', 'wear plate boots']);
  });

  it('says what a set names and the pack does not hold, once', () => {
    const manager = make();
    const state = standing([worn('lifestealer', WEAPON_HAND)]);
    manager.onCharacter(state, true);
    manager.onCharacter(state, true);
    expect(notices.filter((line) => line.includes('brown leather boots'))).toHaveLength(1);
  });

  /* Cretin's sold sash of the learned, said at every meditation (OCI log of 2026-12-16 UTC). */
  it('says a missing item once across changes of set, and again only after the pack held it', () => {
    const manager = make();
    const said = (): number =>
      notices.filter((line) => line.includes('brown leather boots')).length;
    const without = standing([worn('lifestealer', WEAPON_HAND)]);
    manager.onCharacter(without, true);
    expect(said()).toBe(1);
    manager.onCharacter(without, false);
    manager.onCharacter(without, true);
    expect(said()).toBe(1);
    manager.onCharacter(standing([carried('brown leather boots')]), false);
    manager.onCharacter(without, true);
    expect(said()).toBe(2);
  });

  /*
   * The default set (the user, 2026-12-15): the kit worn in a fight, a lap's
   * included, and put back once nothing else applies.
   */
  it('wears the default set in a lap’s fight and once the moving set no longer applies', () => {
    const sets: GearSet[] = [
      { name: 'Moving', when: 'moving', mob: '', wear: ['brown leather boots'] },
      { name: 'Default', when: 'default', mob: '', wear: ['plate boots', 'lifestealer'] }
    ];
    const manager = make(gear({ sets }));
    const walking = [
      worn('brown leather boots', 'Feet'),
      worn('lifestealer', WEAPON_HAND),
      carried('plate boots')
    ];
    manager.onCharacter(standing(walking), true);
    expect(sent).toEqual([]);
    manager.onCharacter(fighting('kobold', walking), true);
    expect(sent).toEqual(['wear plate boots']);
    expect(notices).toContain(t('automation.gear.wearing', { set: 'Default' }));
  });
});

/*
 * MegaMUD's backstab weapon as a set (todo 02). A `wear` breaks stealth
 * (`EquipCommand.cs:138,165`), so the set goes out in the walker's band, where
 * the queue keeps it ahead of the `sn` the step asks for next.
 */
describe('the backstab set', () => {
  const withStab = gear({
    sets: [...SETS, { name: 'Backstab', when: 'backstab', mob: '', wear: ['nexus spear'] }]
  });
  const armed = [worn('plate boots', 'Feet'), worn('lifestealer', WEAPON_HAND)];

  it('is worn between fights while the opener is a backstab, ahead of the step', () => {
    const offered = vi.spyOn(queue, 'enqueue');
    const pack = [...armed, carried('nexus spear')];
    make(withStab).onCharacter(standing(pack), false);
    expect(sent).toEqual([]);
    make(withStab, { opensWithBackstab: () => true }).beforeStep(standing(pack));
    expect(sent).toEqual(['wear nexus spear']);
    expect(offered.mock.calls.map(([intent]) => intent.priority)).toEqual(['movement']);
  });

  it('asks with the set’s own weapons, and walks in the moving set on a no', () => {
    const asked: (readonly string[])[] = [];
    const opens = (weapons: readonly string[]): boolean => {
      asked.push(weapons);
      return false;
    };
    const pack = [...armed, carried('nexus spear'), carried('brown leather boots')];
    make(withStab, { opensWithBackstab: opens }).beforeStep(standing(pack));
    expect(asked).toEqual([['nexus spear']]);
    expect(sent).toEqual(['wear brown leather boots']);
  });

  it('gives way to the fighting kit once the backstab has started the fight', () => {
    const manager = make(withStab, { opensWithBackstab: () => true });
    manager.onCharacter(standing([...armed, carried('nexus spear')]), false);
    expect(sent).toEqual(['wear nexus spear']);
    const stabbing = [worn('plate boots', 'Feet'), worn('nexus spear', WEAPON_HAND)];
    manager.onCharacter(standing([...stabbing, carried('lifestealer')]), false);
    expect(sent).toEqual(['wear nexus spear']);
    manager.onCharacter(fighting('big sandworm', [...stabbing, carried('lifestealer')]), false);
    expect(sent).toEqual(['wear nexus spear', 'wear lifestealer']);
  });
});

/*
 * `festus`, 2026-11-12 (the log's 04:06 UTC on the 13th): a `wear` with a
 * target breaks combat (`EquipCommand.cs:120-123`, `*Combat Off*`), clearing
 * the flag and the target with the fachan still here and auto-combat about to
 * open on it again. With the flag deciding, the walking boots went back on and
 * forty `wear`s went out in three seconds.
 */
describe('the fight a wear breaks', () => {
  const occupants = (...names: string[]): Partial<CharacterState> => ({
    room: {
      ...structuredClone(EMPTY_CHARACTER).room,
      occupants: names.map((name) =>
        classifyOccupant(name, { players: new Set<string>(), mob: () => undefined })
      )
    }
  });
  const swinging = (target: string, items: CarriedItem[], ...here: string[]): CharacterState =>
    standing(items, {
      ...occupants(...here),
      inCombat: true,
      combat: { ...structuredClone(EMPTY_CHARACTER).combat, target }
    });
  const boots: GearSet[] = [
    { name: 'Moving', when: 'moving', mob: '', wear: ['brown leather boots'] },
    { name: 'Default', when: 'default', mob: '', wear: ['plate boots'] }
  ];
  let quarry: boolean;
  const signs = { quarry: () => quarry, monsterSwung: () => false };
  beforeEach(() => {
    quarry = true;
  });

  it('keeps the default set on through the Off its own wear causes', () => {
    const manager = make(gear({ sets: boots }), { signs });
    const walking = [worn('brown leather boots', 'Feet'), carried('plate boots')];
    manager.onCharacter(swinging('angry fachan', walking, 'angry fachan'), true);
    expect(sent).toEqual(['wear plate boots']);
    // `*Combat Off*`: flag and target gone, the fachan still the quarry.
    const off = [worn('plate boots', 'Feet'), carried('brown leather boots')];
    manager.onCharacter(standing(off, occupants('angry fachan')), true);
    manager.onCharacter(swinging('angry fachan', off, 'angry fachan'), true);
    expect(sent).toEqual(['wear plate boots']);
    // The fachan dead and nothing left to fight: the walking boots go back on.
    quarry = false;
    manager.onCharacter(standing(off), true);
    expect(sent).toEqual(['wear plate boots', 'wear brown leather boots']);
  });

  it('keeps a set naming the monster on after its own wear clears the target', () => {
    const manager = make(gear(), { signs });
    const pack = [worn('lifestealer', WEAPON_HAND), worn('plate boots', 'Feet')];
    manager.onCharacter(
      swinging('nasty sandworm', [...pack, carried('nexus spear')], 'nasty sandworm'),
      false
    );
    expect(sent).toEqual(['wear nexus spear']);
    const off = [
      worn('nexus spear', WEAPON_HAND),
      worn('plate boots', 'Feet'),
      carried('lifestealer')
    ];
    manager.onCharacter(standing(off, occupants('nasty sandworm')), false);
    expect(sent).toEqual(['wear nexus spear']);
    // Dead, and another monster the quarry: the set naming the sandworm comes off.
    manager.onCharacter(standing(off, occupants('big sandworm')), false);
    expect(sent).toEqual(['wear nexus spear', 'wear lifestealer']);
  });

  it('takes a set naming the monster off when another swings with nothing targeted', () => {
    const manager = make(gear(), { signs });
    const pack = [worn('lifestealer', WEAPON_HAND), worn('plate boots', 'Feet')];
    manager.onCharacter(
      swinging('nasty sandworm', [...pack, carried('nexus spear')], 'nasty sandworm'),
      false
    );
    expect(sent).toEqual(['wear nexus spear']);
    // The sandworm dead, and the next monster swinging before anything is targeted.
    const off = [
      worn('nexus spear', WEAPON_HAND),
      worn('plate boots', 'Feet'),
      carried('lifestealer')
    ];
    const attacked = standing(off, { ...occupants('big sandworm'), inCombat: true });
    manager.onCharacter(attacked, false);
    expect(sent).toEqual(['wear nexus spear', 'wear lifestealer']);
  });

  it('leaves the backstab set on before the fight opens, with the monster the quarry', () => {
    const sets: GearSet[] = [
      ...boots,
      { name: 'Backstab', when: 'backstab', mob: '', wear: ['nexus spear'] }
    ];
    const manager = make(gear({ sets }), { signs, opensWithBackstab: () => true });
    const sneaking = [worn('brown leather boots', 'Feet'), worn('nexus spear', WEAPON_HAND)];
    manager.onCharacter(
      standing([...sneaking, carried('plate boots')], occupants('angry fachan')),
      true
    );
    expect(sent).toEqual([]);
    // The positive control: the same manager dresses for the fight once it opens.
    manager.onCharacter(
      swinging('angry fachan', [...sneaking, carried('plate boots')], 'angry fachan'),
      true
    );
    expect(sent).toEqual(['wear plate boots']);
  });

  /*
   * Cretin on OCI, 2026-12-12 06:00:54 UTC: `msto`, `*Combat Engaged*`, `wear
   * crimson earrings`, `*Combat Off*`, `wear Crest of Arlysia`, `msto`. The set
   * was chosen on the first swing, behind the attack the room's listing sent.
   */
  it('puts the fighting set on ahead of the attack that opens the fight', () => {
    const manager = make(gear({ sets: boots }), { signs });
    const walking = [worn('brown leather boots', 'Feet'), carried('plate boots')];
    const arrived = standing(walking, occupants('angry fachan'));
    // The room's own update, with nothing fighting yet, changes nothing.
    manager.onCharacter(arrived, true);
    expect(sent).toEqual([]);
    manager.fightOpens(arrived, 'angry fachan');
    queue.enqueue({ command: 'attack angry fachan', priority: 'combat' });
    expect(sent).toEqual(['wear plate boots', 'attack angry fachan']);
    // Still unanswered on the next line, with the fachan the quarry: the set stays.
    const dressed = [worn('plate boots', 'Feet'), carried('brown leather boots')];
    manager.onCharacter(standing(dressed, occupants('angry fachan')), true);
    manager.onCharacter(swinging('angry fachan', dressed, 'angry fachan'), true);
    expect(sent).toEqual(['wear plate boots', 'attack angry fachan']);
  });

  it('holds the set while the attack is unanswered with no sign of a fight, and no longer', () => {
    quarry = false;
    const manager = make(gear({ sets: boots }), { signs });
    const walking = [worn('brown leather boots', 'Feet'), carried('plate boots')];
    manager.fightOpens(standing(walking, occupants('angry fachan')), 'angry fachan');
    expect(sent).toEqual(['wear plate boots']);
    const dressed = [worn('plate boots', 'Feet'), carried('brown leather boots')];
    // The same line's own update, and the next: nothing says a fight, and the set stays on.
    manager.onCharacter(standing(dressed, occupants('angry fachan')), true);
    expect(sent).toEqual(['wear plate boots']);
    // The wait for the attack's answer over and still no fight: the walking boots go back on.
    clock += tuning().combat.engageCooldownMs;
    manager.onCharacter(standing(dressed, occupants('angry fachan')), true);
    expect(sent).toEqual(['wear plate boots', 'wear brown leather boots']);
  });

  it('lets the set go at once when the monster the attack opened on has left', () => {
    quarry = false;
    const manager = make(gear({ sets: boots }), { signs });
    const walking = [worn('brown leather boots', 'Feet'), carried('plate boots')];
    manager.fightOpens(standing(walking, occupants('angry fachan')), 'angry fachan');
    const dressed = [worn('plate boots', 'Feet'), carried('brown leather boots')];
    manager.onCharacter(standing(dressed), true);
    expect(sent).toEqual(['wear plate boots', 'wear brown leather boots']);
  });

  it('puts on a set naming the monster the attack opens on', () => {
    const manager = make(gear(), { signs });
    const pack = [worn('lifestealer', WEAPON_HAND), carried('nexus spear')];
    manager.fightOpens(standing(pack, occupants('nasty sandworm')), 'nasty sandworm');
    expect(sent).toEqual(['wear nexus spear']);
  });

  it('stands a resting character up for the fight that opens', () => {
    const manager = make(gear({ sets: boots }), { signs });
    const pack = [worn('brown leather boots', 'Feet'), carried('plate boots')];
    const base = structuredClone(EMPTY_CHARACTER);
    const resting = standing(pack, {
      ...occupants('angry fachan'),
      vitals: { ...base.vitals, resting: true }
    });
    // Resting with nothing opening: no `wear`, which would stand the character up.
    manager.onCharacter(resting, false);
    expect(sent).toEqual([]);
    manager.fightOpens(resting, 'angry fachan');
    expect(sent).toEqual(['wear plate boots']);
  });

  it('sends nothing at an opening with the sets off', () => {
    const pack = [worn('brown leather boots', 'Feet'), carried('plate boots')];
    const arrived = standing(pack, occupants('angry fachan'));
    make(gear({ sets: boots, enabled: false, resists: false }), { signs }).fightOpens(
      arrived,
      'angry fachan'
    );
    expect(sent).toEqual([]);
    // Positive control: the same opening with the sets on.
    make(gear({ sets: boots }), { signs }).fightOpens(arrived, 'angry fachan');
    expect(sent).toEqual(['wear plate boots']);
  });
});

/*
 * MegaMUD's `PreRestCmd` as a set (todo 60). A `wear` stands a resting
 * character up (`EquipCommand.cs:135,143`), so the ring goes on before the
 * `rest`, nothing is worn while down, and the step that stands the character
 * up is the one that puts back the ring it replaced.
 */
describe('the resting set', () => {
  const HEALTH: GearSet = {
    name: 'Resting',
    when: 'resting-hp',
    mob: '',
    wear: ['lightstone ring']
  };
  const MANA: GearSet = { name: 'Mana', when: 'resting-mana', mob: '', wear: ['sapphire ring'] };
  const withRest = gear({ sets: [HEALTH] });
  const dressed = [
    worn('plate boots', 'Feet'),
    worn('lifestealer', WEAPON_HAND),
    worn('copper ring', 'Finger')
  ];
  // The rest under way: the lightstone ring on in the copper ring's place.
  const rested = [
    worn('plate boots', 'Feet'),
    worn('lifestealer', WEAPON_HAND),
    worn('lightstone ring', 'Finger'),
    carried('copper ring'),
    carried('sapphire ring')
  ];
  const ring = { 'lightstone ring': 'Finger', 'copper ring': 'Finger', 'sapphire ring': 'Finger' };
  const slotOf = (name: string): string | null =>
    ring[name as keyof typeof ring] ?? SLOTS[name] ?? null;
  const down = (items: CarriedItem[]): CharacterState => {
    const state = standing(items);
    return { ...state, vitals: { ...state.vitals, resting: true } };
  };

  it('is put on once a rest is wanted, in the band the rest goes out in', () => {
    const offered = vi.spyOn(queue, 'enqueue');
    const pack = [...dressed, carried('lightstone ring')];
    make(withRest, { slotOf }).onCharacter(standing(pack), false);
    expect(sent).toEqual([]);
    make(withRest, { slotOf, restFor: () => 'hp' }).onCharacter(standing(pack), false);
    expect(sent).toEqual(['wear lightstone ring']);
    expect(offered.mock.calls.map(([intent]) => intent.priority)).toEqual(['probe']);
  });

  it('sends nothing while down, then puts back what it replaced on the first step', () => {
    const manager = make(withRest, { slotOf, restFor: () => 'hp' });
    const pack = [...dressed, carried('lightstone ring')];
    // Positive control: the same pack standing, a rest wanted, is dressed.
    manager.onCharacter(standing(pack), false);
    expect(sent).toEqual(['wear lightstone ring']);
    sent.length = 0;
    // Down without the ring on: no `wear` stands the character up.
    manager.onCharacter(down(pack), false);
    expect(sent).toEqual([]);
    // Down with the ring on, and the walk's next step: the copper ring goes back.
    manager.onCharacter(down(rested), false);
    expect(sent).toEqual([]);
    manager.beforeStep(down(rested));
    expect(sent).toEqual(['wear copper ring']);
  });

  /*
   * Cretin, 2026-12-05 15:43:44: the step put back what the resting set
   * replaced, the status line still said `(Resting)` until the first `wear`
   * landed, and the second `wear bone charm` went before the first was
   * answered: `You do not have bone charm left unequipped.`
   */
  it('does not put back what the rest replaced twice when the rest ends on its own wear', () => {
    const sets = gear({
      sets: [
        {
          name: 'Resting',
          when: 'resting-hp',
          mob: '',
          wear: ['trollskin belt', 'sparkling pendant']
        }
      ]
    });
    const slots: Record<string, string> = {
      'sash of the learned': 'Waist',
      'trollskin belt': 'Waist',
      'bone charm': 'Neck',
      'sparkling pendant': 'Neck'
    };
    let rest: RestFor | null = 'hp';
    const manager = make(sets, { slotOf: (name) => slots[name] ?? null, restFor: () => rest });
    // The rest is wanted in the sash and the charm, which is how they come to be owed back.
    const before = [
      worn('sash of the learned', 'Waist'),
      worn('bone charm', 'Neck'),
      carried('trollskin belt'),
      carried('sparkling pendant')
    ];
    manager.onCharacter(standing(before), false);
    expect(sent).toEqual(['wear trollskin belt', 'wear sparkling pendant']);
    sent.length = 0;
    const rested = [
      worn('trollskin belt', 'Waist'),
      worn('sparkling pendant', 'Neck'),
      carried('sash of the learned'),
      carried('bone charm')
    ];
    rest = null;
    manager.beforeStep(down(rested));
    expect(sent).toEqual(['wear sash of the learned', 'wear bone charm']);
    // The sash is on, the prompt still says resting, and the charm's answer is not in yet.
    const sashOn = [
      worn('sash of the learned', 'Waist'),
      worn('sparkling pendant', 'Neck'),
      carried('trollskin belt'),
      carried('bone charm')
    ];
    manager.onCharacter(down(sashOn), true);
    manager.onCharacter(standing(sashOn), true);
    manager.beforeStep(standing(sashOn));
    expect(sent).toEqual(['wear sash of the learned', 'wear bone charm']);
  });

  /* No set is written for otherwise: what the resting set replaced is what goes back. */
  it('puts back what it replaced once the rest is over, and then sends nothing more', () => {
    let rest: RestFor | null = 'hp';
    const manager = make(withRest, { slotOf, restFor: () => rest });
    manager.onCharacter(standing([...dressed, carried('lightstone ring')]), false);
    expect(sent).toEqual(['wear lightstone ring']);
    rest = null;
    manager.onCharacter(standing(rested), false);
    expect(sent).toEqual(['wear lightstone ring', 'wear copper ring']);
    // Back on, and past the retry floor: the copper ring is no longer owed.
    clock += 600_000;
    manager.onCharacter(standing([...dressed, carried('lightstone ring')]), false);
    expect(sent).toEqual(['wear lightstone ring', 'wear copper ring']);
  });

  /* Health first, then mana: the rest carries on and what it is for changes. */
  describe('when health fills and mana is still short', () => {
    /** Dressed for health, sat down, then the rest turns to mana on two status lines. */
    const turnsToMana = (sets: GearSet[]): void => {
      let rest: RestFor = 'hp';
      const manager = make(gear({ sets }), { slotOf, restFor: () => rest });
      manager.onCharacter(standing([...dressed, carried('lightstone ring')]), false);
      manager.onCharacter(down(rested), false);
      expect(sent).toEqual(['wear lightstone ring']);
      sent.length = 0;
      rest = 'mana';
      manager.onCharacter(down(rested), false);
      // Past the retry floor, so a second wear would not be held back by it.
      clock += 600_000;
      manager.onCharacter(down(rested), false);
    };

    it('puts the mana set on once, though the character is resting', () => {
      turnsToMana([HEALTH, MANA]);
      expect(sent).toEqual(['wear sapphire ring']);
    });

    it('sends nothing while resting where no mana set is written', () => {
      // Positive control: the same rest with a mana set written sends its ring.
      turnsToMana([HEALTH, MANA]);
      expect(sent).toEqual(['wear sapphire ring']);
      sent.length = 0;
      turnsToMana([HEALTH]);
      expect(sent).toEqual([]);
    });
  });
});

/*
 * Meditating is resting for mana (the user, 2026-12-15). A `wear` leaves meditation
 * alone (orohost wire, Vaelor 2026-11-05), so the set goes on while the
 * character meditates and the ring it replaced comes back once it is awake.
 */
describe('the mana set while meditating', () => {
  const withMed = gear({
    sets: [{ name: 'Resting for Mana', when: 'resting-mana', mob: '', wear: ['lightstone ring'] }]
  });
  const ring = { 'lightstone ring': 'Finger', 'copper ring': 'Finger' };
  const slotOf = (name: string): string | null =>
    ring[name as keyof typeof ring] ?? SLOTS[name] ?? null;
  const pack = [
    worn('plate boots', 'Feet'),
    worn('copper ring', 'Finger'),
    carried('lightstone ring')
  ];
  const as = (vitals: { resting?: boolean; meditating?: boolean }): CharacterState => {
    const state = standing(pack);
    return { ...state, vitals: { ...state.vitals, ...vitals } };
  };

  it('is put on while meditating', () => {
    make(withMed, { slotOf }).onCharacter(as({ meditating: true }), false);
    expect(sent).toEqual(['wear lightstone ring']);
  });

  it('waits while resting, where a wear stands the character up (the control)', () => {
    make(withMed, { slotOf }).onCharacter(as({ resting: true }), false);
    expect(sent).toEqual([]);
  });

  it('comes off before the next step while still meditating', () => {
    const manager = make(withMed, { slotOf });
    manager.onCharacter(as({ meditating: true }), false);
    expect(sent).toEqual(['wear lightstone ring']);
    const wearing = standing([
      worn('plate boots', 'Feet'),
      worn('lightstone ring', 'Finger'),
      carried('copper ring')
    ]);
    const meditating = { ...wearing, vitals: { ...wearing.vitals, meditating: true } };
    manager.onCharacter(meditating, false);
    expect(sent).toEqual(['wear lightstone ring']);
    manager.beforeStep(meditating);
    expect(sent).toEqual(['wear lightstone ring', 'wear copper ring']);
  });

  /*
   * Soul, OCI, 2027-01-02 17:54:11 UTC: the walk went on with `wear silver
   * gloves` unanswered, and the gauntlets it took off were never put back.
   */
  it('puts back what a swap took off after the step that ended the rest', () => {
    const manager = make(withMed, { slotOf });
    manager.onCharacter(as({ meditating: true }), false);
    expect(sent).toEqual(['wear lightstone ring']);
    // The step goes, and the answer to the wear comes after it.
    manager.beforeStep(as({ meditating: true }));
    manager.onCharacter(as({}), true);
    expect(sent).toEqual(['wear lightstone ring']);
    const swapped = [
      worn('plate boots', 'Feet'),
      worn('lightstone ring', 'Finger'),
      carried('copper ring')
    ];
    manager.onCharacter(standing(swapped), true);
    expect(sent).toEqual(['wear lightstone ring', 'wear copper ring']);
  });

  // Soul, 18:14:56 UTC: the next room came in ahead of the line that drops `(Meditating)`.
  it('is not put on again while a step is ending the meditation', () => {
    const manager = make(withMed, { slotOf });
    manager.beforeStep(as({ meditating: true }));
    manager.onCharacter(as({ meditating: true }), true);
    expect(sent).toEqual([]);
    // Positive control: awake, then meditating again, it goes on.
    manager.onCharacter(as({}), true);
    manager.onCharacter(as({ meditating: true }), false);
    expect(sent).toEqual(['wear lightstone ring']);
  });

  // Soul, 17:57:37 UTC: no health set, and a health rest spent in `med` in the default gear.
  it('is put on for a med ahead of a rest for health where no health set is written', () => {
    make(withMed, { slotOf, restFor: () => 'mana-first' }).onCharacter(as({}), false);
    expect(sent).toEqual(['wear lightstone ring']);
  });

  /* Meditation is for mana, so the health set stays off (the control). */
  it('puts a mana resting set on while meditating and not the health set', () => {
    const rest = (when: GearSet['when']): GearConfig =>
      gear({ sets: [{ name: 'Resting', when, mob: '', wear: ['lightstone ring'] }] });
    make(rest('resting-mana'), { slotOf }).onCharacter(as({ meditating: true }), false);
    expect(sent).toEqual(['wear lightstone ring']);
    sent.length = 0;
    make(rest('resting-hp'), { slotOf }).onCharacter(as({ meditating: true }), false);
    expect(sent).toEqual([]);
  });

  /*
   * Meditate Before Resting: the `med` is the first part of a rest for health
   * (Cretin, 2026-12-12: the mana set went on for every one and came off for
   * the `rest` behind it).
   */
  it('keeps the health set on while meditating ahead of a rest for health', () => {
    const both = gear({
      sets: [
        { name: 'Health', when: 'resting-hp', mob: '', wear: ['lightstone ring'] },
        { name: 'Mana', when: 'resting-mana', mob: '', wear: ['sapphire ring'] }
      ]
    });
    const slots = (name: string): string | null =>
      name === 'sapphire ring' ? 'Finger' : slotOf(name);
    const state = as({ meditating: true });
    const carrying = {
      ...state,
      inventory: { ...state.inventory, items: [...pack, carried('sapphire ring')] }
    };
    make(both, { slotOf: slots, restFor: () => 'mana-first' }).onCharacter(carrying, false);
    expect(sent).toEqual(['wear lightstone ring']);
    // Health no longer short and still meditating: the mana set, as before.
    sent.length = 0;
    make(both, { slotOf: slots, restFor: () => null }).onCharacter(carrying, false);
    expect(sent).toEqual(['wear sapphire ring']);
  });

  it('comes off once the character is awake', () => {
    const manager = make(withMed, { slotOf });
    manager.onCharacter(as({ meditating: true }), false);
    expect(sent).toEqual(['wear lightstone ring']);
    const awake = standing([
      worn('plate boots', 'Feet'),
      worn('lightstone ring', 'Finger'),
      carried('copper ring')
    ]);
    manager.onCharacter(awake, false);
    expect(sent).toEqual(['wear lightstone ring', 'wear copper ring']);
  });
});

/*
 * The backstab weapon derived from the pack where no backstab set is written
 * (todo 76): the best backstab the realm rows give, worn for the opener, and
 * the hands put back by the fight after it.
 */
describe('the derived backstab weapon', () => {
  const weapon = (
    name: string,
    min: number,
    max: number,
    kind: number,
    slot: { equipped?: boolean; hand?: string } = {}
  ): CarriedItem => ({
    ...wireItem(name),
    kind: 'weapon',
    weapon: { min, max, kind, hands: kind === 1 || kind === 3 ? 2 : 1 },
    ...(slot.equipped ? { equipped: true, slot: slot.hand ?? WEAPON_HAND } : {})
  });
  const plain = gear({ sets: [] });
  const slotOf = (name: string): string | null =>
    name.endsWith('shield') ? OFF_HAND : WEAPON_HAND;
  const shield: CarriedItem = { ...worn('wooden shield', OFF_HAND), kind: 'armour' };

  it('wears the best backstab weapon between fights and the old one back in the fight', () => {
    const manager = make(plain, { opensWithBackstab: () => true, slotOf });
    const before = [
      weapon('broadsword', 4, 14, 0, { equipped: true }),
      weapon('stiletto', 6, 16, 2)
    ];
    manager.beforeStep(standing(before));
    expect(sent).toEqual(['wear stiletto']);
    const stabbing = [
      weapon('broadsword', 4, 14, 0),
      weapon('stiletto', 6, 16, 2, { equipped: true })
    ];
    manager.onCharacter(fighting('big sandworm', stabbing), false);
    expect(sent).toEqual(['wear stiletto', 'wear broadsword']);
  });

  it('takes the shield off for a two-handed one and puts both back after', () => {
    const manager = make(plain, {
      opensWithBackstab: () => true,
      slotOf,
      handsOf: (name) => (name === 'assassin pike' ? 2 : 1)
    });
    const pike: CarriedItem = { ...weapon('assassin pike', 9, 30, 3), abilities: [[117, 5]] };
    manager.beforeStep(standing([weapon('shortsword', 3, 9, 2, { equipped: true }), shield, pike]));
    expect(sent).toEqual(['remove wooden shield', 'wear assassin pike']);
    const after = [
      weapon('shortsword', 3, 9, 2),
      { ...shield, equipped: false, slot: null },
      { ...pike, equipped: true, slot: WEAPON_HAND }
    ];
    manager.onCharacter(fighting('big sandworm', after), false);
    expect(sent.slice(2)).toEqual(['wear shortsword', 'wear wooden shield']);
  });

  it('leaves the hands alone when the next fight does not open with a backstab', () => {
    // Positive control: the same pack with a backstab opener sends the swap.
    const pack = [weapon('broadsword', 4, 14, 0, { equipped: true }), weapon('stiletto', 6, 16, 2)];
    make(plain, { opensWithBackstab: () => true, slotOf }).beforeStep(standing(pack));
    expect(sent).toEqual(['wear stiletto']);
    sent.length = 0;
    make(plain, { opensWithBackstab: () => false, slotOf }).beforeStep(standing(pack));
    expect(sent).toEqual([]);
  });

  it('gives way to a written backstab set', () => {
    const written = gear({ sets: [{ name: 'Stab', when: 'backstab', mob: '', wear: ['dagger'] }] });
    const pack = [
      weapon('broadsword', 4, 14, 0, { equipped: true }),
      weapon('stiletto', 6, 16, 2),
      weapon('dagger', 1, 4, 2)
    ];
    make(written, { opensWithBackstab: () => true, slotOf }).beforeStep(standing(pack));
    expect(sent).toEqual(['wear dagger']);
  });

  it('passes over a weapon the server refused to backstab with, and answers the opener the same', () => {
    const pack = [
      weapon('broadsword', 4, 14, 0, { equipped: true }),
      weapon('stiletto', 6, 16, 2),
      weapon('dagger', 1, 4, 2)
    ];
    // Positive control: unrefused, the stiletto is the pick.
    expect(make(plain, { slotOf }).backstabWeapon(standing(pack))?.name).toBe('stiletto');
    const refused = make(plain, {
      opensWithBackstab: () => true,
      refusesBackstabWith: (name) => name === 'stiletto',
      slotOf
    });
    expect(refused.backstabWeapon(standing(pack))?.name).toBe('dagger');
    refused.beforeStep(standing(pack));
    expect(sent).toEqual(['wear dagger']);
    expect(make(gear({ sets: [], enabled: false })).backstabWeapon(standing(pack))).toBeNull();
  });

  it('says once, with the sets off, that a carried weapon would backstab harder', () => {
    const off = gear({ sets: [], enabled: false });
    const pack = [weapon('shortsword', 3, 9, 2, { equipped: true }), weapon('stiletto', 6, 16, 2)];
    // Positive control: a hand that is already the best says nothing.
    const best = make(off, { opensWithBackstab: () => true, slotOf });
    best.onCharacter(standing([weapon('stiletto', 6, 16, 2, { equipped: true })]), false);
    expect(notices).toEqual([]);
    const manager = make(off, { opensWithBackstab: () => true, slotOf });
    manager.onCharacter(standing(pack), false);
    manager.onCharacter(standing(pack), false);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('stiletto');
    expect(sent).toEqual([]);
  });
});

describe('using an item between rounds', () => {
  const offRound = (over: Partial<GearConfig['offRound']> = {}): GearConfig =>
    gear({ offRound: { item: 'nexus spear', everyRounds: 1, ...over } });

  const pack = (): CarriedItem[] => [
    worn('golden chalice', OFF_HAND),
    worn('lifestealer', WEAPON_HAND),
    carried('nexus spear')
  ];

  it('sends the whole dance on the round beat', () => {
    make(offRound()).round(fighting('nasty sandworm', pack()));
    expect(sent).toEqual([
      'remove golden chalice',
      'wear nexus spear',
      'use nexus spear nasty sandworm',
      'wear lifestealer',
      'wear golden chalice'
    ]);
  });

  it('counts rounds rather than status lines', () => {
    const manager = make(offRound({ everyRounds: 3 }));
    const state = fighting('nasty sandworm', pack());
    manager.round(state);
    manager.round(state);
    expect(sent).toEqual([]);
    manager.round(state);
    expect(sent.at(2)).toBe('use nexus spear nasty sandworm');
  });

  it('sends nothing at 0 rounds, with no item, or with nothing to aim at', () => {
    make(offRound({ everyRounds: 0 })).round(fighting('nasty sandworm', pack()));
    make(offRound({ item: '' })).round(fighting('nasty sandworm', pack()));
    make(offRound()).round(fighting(null, pack()));
    expect(sent).toEqual([]);
  });

  /* The wall-clock floor: rounds arriving faster than the dance can be sent. */
  it('will not queue a second dance behind the first', () => {
    const manager = make(offRound());
    const state = fighting('nasty sandworm', pack());
    manager.round(state);
    const first = sent.length;
    manager.round(state);
    expect(sent).toHaveLength(first);
  });
});

/*
 * The weapon put in hand for a monster the hand cannot hurt (todo 46): sent
 * with no gear sets switched on, and the old weapon back once the fight it
 * was for is over, not on the line before that fight opens.
 */
describe('the weapon that can hurt the monster', () => {
  const off = gear({ enabled: false, sets: [] });
  const golem: Partial<CharacterState> = {
    room: {
      ...structuredClone(EMPTY_CHARACTER).room,
      occupants: [
        classifyOccupant('stone golem', { players: new Set<string>(), mob: () => undefined })
      ]
    }
  };
  const orcHere: Partial<CharacterState> = {
    room: {
      ...structuredClone(EMPTY_CHARACTER).room,
      occupants: [
        classifyOccupant('orc', { players: new Set<string>(), mob: () => undefined })
      ].map((who) => ({ ...who, kind: 'mob' as const }))
    }
  };

  it('wields it with the sets off, and wields the old weapon again after the fight', () => {
    const manager = make(off);
    const before = [worn('club', WEAPON_HAND), carried('golden pike')];
    manager.wieldFor(standing(before, golem), 'golden pike', 'stone golem', 'reach');
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike']);

    const holding = [carried('club'), worn('golden pike', WEAPON_HAND)];
    // The line before the fight opens sends nothing back.
    manager.onCharacter(standing(holding, golem), false);
    manager.onCharacter(fighting('stone golem', holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike']);

    // Positive control: the fight ends and the club goes back in hand.
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike', 'wear club']);
    expect(kinds).toEqual(['weapon-swap', 'weapon-swap']);
  });

  /* Yang's `swan` against a spectral knight, OCI, 2026-12-24 20:02 UTC. */
  it('keeps it in hand when a cast ends combat with the monster still here', () => {
    const manager = make(off);
    manager.wieldFor(
      standing([worn('club', WEAPON_HAND), carried('golden pike')], golem),
      'golden pike',
      'stone golem',
      'reach'
    );
    const holding = [carried('club'), worn('golden pike', WEAPON_HAND)];
    manager.onCharacter({ ...fighting('stone golem', holding), ...golem }, false);
    manager.onCharacter(standing(holding, golem), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike']);

    // Positive control: the monster is dead and the club goes back in hand.
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike', 'wear club']);
  });

  /* Todo 60: a `wear` stands a resting character up, so the old weapon waits for the step. */
  it('waits to wield the old weapon while the character rests after the fight', () => {
    const manager = make(off);
    manager.wieldFor(
      standing([worn('club', WEAPON_HAND), carried('golden pike')], golem),
      'golden pike',
      'stone golem',
      'reach'
    );
    const holding = [carried('club'), worn('golden pike', WEAPON_HAND)];
    manager.onCharacter(fighting('stone golem', holding), false);
    const resting = standing(holding);
    manager.onCharacter({ ...resting, vitals: { ...resting.vitals, resting: true } }, false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike']);
    manager.beforeStep(resting);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike', 'wear club']);
  });

  /* Todo 42: a fight came while a bless weapon was in hand for its `use`. */
  it('puts back the weapon a bless swap would have, not the bless weapon', () => {
    const yieldHand = vi.fn(() => 'club');
    const manager = make(off, { blessSwap: () => ({ yieldHand }) });
    const blessing = [
      carried('club'),
      worn('shimmering longsword', WEAPON_HAND),
      carried('golden pike')
    ];
    manager.wieldFor(standing(blessing, golem), 'golden pike', 'stone golem', 'reach');
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike']);
    expect(yieldHand).toHaveBeenCalledTimes(1);

    const holding = [
      carried('club'),
      carried('shimmering longsword'),
      worn('golden pike', WEAPON_HAND)
    ];
    manager.onCharacter(fighting('stone golem', holding), false);
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike', 'wear club']);
  });

  /*
   * Festus, 2026-11-01: `wear Darkbane` answered `You may not wear that item!`
   * seven times against a crowned spider until he died
   * (`logs/2026-11-01_06-08-34_festus.log:700`).
   */
  const sickleHandOf = (): CarriedItem[] => [
    worn('golden sickle', WEAPON_HAND),
    carried('Darkbane')
  ];
  const refusal = (groups: Record<string, string> = {}): Block => ({
    seq: 1,
    at: 1,
    type: 'user-equipped-failed',
    domain: domainOf('user-equipped-failed'),
    groups,
    text: 'You may not wear that item!',
    terminator: 'newline',
    confidence: 0.8
  });

  it('drops a weapon the server will not put in hand, and still puts the old one back', () => {
    const manager = make(off);
    const sickleHand = [
      worn('golden sickle', WEAPON_HAND),
      carried('Darkbane'),
      carried('ethereal dagger')
    ];
    manager.wieldFor(standing(sickleHand, golem), 'Darkbane', 'stone golem', 'reach');
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear Darkbane']);

    // An answer to some other command is not this weapon's refusal.
    manager.onBlock(refusal(), 'wear lantern');
    expect(manager.refusesWield('Darkbane')).toBe(false);
    manager.onBlock(refusal(), 'wear Darkbane');
    expect(manager.refusesWield('darkbane')).toBe(true);
    expect(notices.at(-1)).toContain('Darkbane');

    const dagger = [
      carried('golden sickle'),
      carried('Darkbane'),
      worn('ethereal dagger', WEAPON_HAND)
    ];
    manager.wieldFor(standing(sickleHand, golem), 'ethereal dagger', 'stone golem', 'reach');
    manager.onCharacter(fighting('stone golem', dagger), false);
    manager.onCharacter(standing(dagger), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear Darkbane', 'wear ethereal dagger', 'wear golden sickle']);

    manager.reset();
    expect(manager.refusesWield('Darkbane')).toBe(false);
  });

  it('forgets a refusal when the level changes, since a new level may lift it', () => {
    const manager = make(off);
    const at = (level: number): CharacterState => {
      const state = standing(sickleHandOf(), golem);
      return { ...state, progress: { ...state.progress, level } };
    };
    manager.onCharacter(at(49), false);
    manager.wieldFor(at(49), 'Darkbane', 'stone golem', 'reach');
    manager.onBlock(refusal(), 'wear Darkbane');
    manager.onCharacter(at(49), false);
    expect(manager.refusesWield('Darkbane')).toBe(true);
    manager.onCharacter(at(50), false);
    expect(manager.refusesWield('Darkbane')).toBe(false);
  });

  it('wields the old weapon again when the monster is gone with no fight', () => {
    const manager = make(off);
    manager.wieldFor(
      standing([worn('club', WEAPON_HAND), carried('golden pike')], golem),
      'golden pike',
      'stone golem',
      'reach'
    );
    const holding = [carried('club'), worn('golden pike', WEAPON_HAND)];
    manager.onCharacter(standing(holding, golem), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike']);

    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear golden pike', 'wear club']);
  });

  /*
   * Soul's row for the gemstone juggernaut names the wicked bone scythe, a
   * two-hander (MajorMUD `WeaponType` 3), over his ethereal dagger and aegis
   * shield (MajorBBS, 2026-12-28). He wears no gear sets, so nothing else
   * would put the shield back.
   */
  it('puts the off-hand item a two-hander took off back on with the old weapon', () => {
    const manager = make(off, { handsOf: (name) => (name === 'nexus spear' ? 2 : 1) });
    const before = [
      worn('club', WEAPON_HAND),
      worn('golden chalice', OFF_HAND),
      carried('nexus spear')
    ];
    manager.wieldFor(standing(before, golem), 'nexus spear', 'stone golem', 'row');
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['remove golden chalice', 'wear nexus spear']);

    const holding = [carried('club'), carried('golden chalice'), worn('nexus spear', WEAPON_HAND)];
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent.slice(2)).toEqual(['wear club', 'wear golden chalice']);
  });

  /* The server refuses the off-hand item under a two-hander, so with no weapon to go back it comes off. */
  it('takes the two-hander off for the off-hand item where the hand was bare before', () => {
    const manager = make(off, { handsOf: (name) => (name === 'nexus spear' ? 2 : 1) });
    const before = [worn('golden chalice', OFF_HAND), carried('nexus spear')];
    manager.wieldFor(standing(before, golem), 'nexus spear', 'stone golem', 'row');
    vi.advanceTimersByTime(500);
    const holding = [carried('golden chalice'), worn('nexus spear', WEAPON_HAND)];
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent.slice(2)).toEqual(['remove nexus spear', 'wear golden chalice']);

    // Unanswered, both go again.
    clock += tuning().combat.putBackRetryMs;
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent.slice(4)).toEqual(['remove nexus spear', 'wear golden chalice']);
  });

  /* The old weapon is gone, so the two-hander stays in hand and the refused `wear` is not sent. */
  it('leaves the off-hand item off, and says so, where the old weapon is no longer carried', () => {
    const manager = make(off, { handsOf: (name) => (name === 'nexus spear' ? 2 : 1) });
    const before = [
      worn('club', WEAPON_HAND),
      worn('golden chalice', OFF_HAND),
      carried('nexus spear')
    ];
    manager.wieldFor(standing(before, golem), 'nexus spear', 'stone golem', 'row');
    vi.advanceTimersByTime(500);
    const holding = [carried('golden chalice'), worn('nexus spear', WEAPON_HAND)];
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(notices).toContain(
      t('automation.gear.handsClash', { items: 'golden chalice', holds: 'nexus spear' })
    );
    expect(sent).toEqual(['remove golden chalice', 'wear nexus spear']);
    expect(manager.owedBack(standing(holding))).toBeNull();
  });

  /*
   * The user, 2026-12-28: the usual weapon whenever Soul is not fighting the
   * row's monster. Soul's put-back went with the next `aa` and the server
   * answered neither `wear` (OCI, 22:01:24 UTC): it is said done only on the
   * server's answer, and nothing is attacked until then.
   */
  it("puts the weapon and the off-hand item back once the row's monster is gone, and says so on the answer", () => {
    const manager = make(off, { handsOf: (name) => (name === 'nexus spear' ? 2 : 1) });
    const before = [
      worn('club', WEAPON_HAND),
      worn('golden chalice', OFF_HAND),
      carried('nexus spear')
    ];
    manager.wieldFor(standing(before, golem), 'nexus spear', 'stone golem', 'row');
    vi.advanceTimersByTime(500);

    const holding = [carried('club'), carried('golden chalice'), worn('nexus spear', WEAPON_HAND)];
    expect(manager.owedBack(standing(holding, golem))).toBeNull();
    // The golem is dead and an orc swings at the character, which fights nothing.
    const swungAt = standing(holding, {
      ...orcHere,
      combat: { ...structuredClone(EMPTY_CHARACTER).combat, attackers: ['orc'] }
    });
    expect(manager.owedBack(swungAt)).toBe('club, golden chalice');
    manager.onCharacter(swungAt, false);
    vi.advanceTimersByTime(500);
    expect(sent.slice(2)).toEqual(['wear club', 'wear golden chalice']);
    const back = t('automation.gear.reachBackWith', { weapon: 'club', item: 'golden chalice' });
    expect(notices).not.toContain(back);
    expect(manager.owedBack(swungAt)).toBe('club, golden chalice');

    // Positive control: the line that shows both on is the one said, and nothing is owed.
    const on = [
      worn('club', WEAPON_HAND),
      worn('golden chalice', OFF_HAND),
      carried('nexus spear')
    ];
    manager.onCharacter(standing(on, orcHere), false);
    expect(notices).toContain(back);
    expect(manager.owedBack(standing(on, orcHere))).toBeNull();
  });

  it('sends the put-back again with no answer, and says so when it still fails', () => {
    const manager = make(off);
    const before = [worn('club', WEAPON_HAND), carried('nexus spear')];
    manager.wieldFor(standing(before, golem), 'nexus spear', 'stone golem', 'row');
    vi.advanceTimersByTime(500);
    const holding = [carried('club'), worn('nexus spear', WEAPON_HAND)];
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club']);

    const { putBackRetryMs, putBackTries } = tuning().combat;
    // Inside the wait nothing goes again.
    clock += putBackRetryMs - 1;
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club']);
    for (let tried = 1; tried < putBackTries; tried += 1) {
      clock += putBackRetryMs;
      manager.onCharacter(standing(holding), false);
      vi.advanceTimersByTime(500);
    }
    expect(sent.slice(1)).toEqual(Array.from({ length: putBackTries }, () => 'wear club'));
    expect(notices).toContain(t('automation.gear.reachBackAgain', { items: 'club' }));
    expect(manager.owedBack(standing(holding))).toBe('club');

    clock += putBackRetryMs;
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(notices).toContain(
      t('automation.gear.reachBackFailed', { items: 'club', tries: putBackTries })
    );
    expect(manager.owedBack(standing(holding))).toBeNull();
    expect(notices).not.toContain(t('automation.gear.reachBack', { weapon: 'club' }));
  });

  it('waits for a fight against another monster to end before putting the weapon back', () => {
    const manager = make(off);
    const before = [worn('club', WEAPON_HAND), carried('nexus spear')];
    manager.wieldFor(standing(before, golem), 'nexus spear', 'stone golem', 'row');
    vi.advanceTimersByTime(500);
    const holding = [carried('club'), worn('nexus spear', WEAPON_HAND)];
    manager.onCharacter(fighting('orc', holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear']);
    // That fight is not held up: a heal's `*Combat Off*` leaves its target, and the attack goes again.
    expect(manager.owedBack(fighting('orc', holding))).toBeNull();
    expect(manager.owedBack({ ...fighting('orc', holding), inCombat: false })).toBeNull();
    // Positive control: that fight ends and the club goes back.
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club']);
  });

  /* On review: resting, nothing would open the fight that stands the character up. */
  it('stands up from a rest to put the weapon back while a monster is here', () => {
    const manager = make(off);
    const before = [worn('club', WEAPON_HAND), carried('nexus spear')];
    manager.wieldFor(standing(before, golem), 'nexus spear', 'stone golem', 'row');
    vi.advanceTimersByTime(500);
    const holding = [carried('club'), worn('nexus spear', WEAPON_HAND)];
    const rest = (over: Partial<CharacterState>): CharacterState => {
      const base = standing(holding, over);
      return { ...base, vitals: { ...base.vitals, resting: true } };
    };
    // Nothing here: the rest is kept, and nothing is owed to hold a fight that cannot open.
    manager.onCharacter(rest({}), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear']);
    manager.onCharacter(rest(orcHere), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club']);
  });

  /* On review: the resend keeps the rest rule and the gear switch. */
  it('sends the put-back again neither while resting nor with the gear switched off', () => {
    const manager = make(off);
    manager.wieldFor(
      standing([worn('club', WEAPON_HAND), carried('nexus spear')], golem),
      'nexus spear',
      'stone golem',
      'row'
    );
    vi.advanceTimersByTime(500);
    const holding = [carried('club'), worn('nexus spear', WEAPON_HAND)];
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club']);
    clock += tuning().combat.putBackRetryMs;
    const resting = standing(holding);
    manager.onCharacter({ ...resting, vitals: { ...resting.vitals, resting: true } }, false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club']);
    manager.configure(off, false);
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club']);
    expect(manager.owedBack(standing(holding))).toBeNull();
    // Positive control: switched back on and standing, it goes again.
    manager.configure(off, true);
    manager.onCharacter(standing(holding), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club', 'wear club']);
  });

  /* On review: waited on with nothing to send, it would hold every fight. */
  it('stops waiting on a put-back whose weapon has left the pack, and says so', () => {
    const manager = make(off);
    manager.wieldFor(
      standing([worn('club', WEAPON_HAND), carried('nexus spear')], golem),
      'nexus spear',
      'stone golem',
      'row'
    );
    vi.advanceTimersByTime(500);
    manager.onCharacter(standing([carried('club'), worn('nexus spear', WEAPON_HAND)]), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club']);
    const gone = [worn('nexus spear', WEAPON_HAND)];
    expect(manager.owedBack(standing(gone))).toBe('club');
    clock += tuning().combat.putBackRetryMs;
    manager.onCharacter(standing(gone), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club']);
    expect(notices).toContain(t('automation.gear.reachBackNone', { items: 'club' }));
    expect(manager.owedBack(standing(gone))).toBeNull();
  });

  /* On review: tied to the dead golem, the spear came off and went on again at every heal. */
  it("keeps the row's weapon through a heal while the next monster it is for is fought", () => {
    const lent = () => {
      sent.length = 0;
      const manager = make(off);
      const before = [worn('club', WEAPON_HAND), carried('nexus spear')];
      manager.wieldFor(standing(before, golem), 'nexus spear', 'stone golem', 'row');
      vi.advanceTimersByTime(500);
      return manager;
    };
    const holding = [carried('club'), worn('nexus spear', WEAPON_HAND)];
    const kept = lent();
    kept.keepFor(standing(holding, orcHere), 'orc');
    kept.onCharacter(standing(holding, orcHere), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear']);
    // Positive control: an orc it was not kept for does not hold it.
    const other = lent();
    other.onCharacter(standing(holding, orcHere), false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear nexus spear', 'wear club']);
  });

  it('stops asking for a refused two-hander and still owes the off-hand item back', () => {
    const manager = make(off, { handsOf: (name) => (name === 'nexus spear' ? 2 : 1) });
    const bare = [worn('golden chalice', OFF_HAND), carried('nexus spear')];
    manager.wieldFor(standing(bare, golem), 'nexus spear', 'stone golem', 'row');
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['remove golden chalice', 'wear nexus spear']);
    manager.onBlock(refusal(), 'wear nexus spear');

    const after = [carried('golden chalice'), carried('nexus spear')];
    manager.onCharacter(standing(after, golem), false);
    vi.advanceTimersByTime(500);
    // Positive control below: the chalice goes back once the golem is gone, and the spear is never asked again.
    expect(sent).toEqual(['remove golden chalice', 'wear nexus spear']);
    manager.onCharacter(standing(after), false);
    vi.advanceTimersByTime(500);
    expect(sent.slice(2)).toEqual(['wear golden chalice']);
  });
});

/*
 * Todo 69: the armour the room calls for. A desert room casting fire for 20 a
 * round, a fire-resisting tunic in the pack and a plain one on.
 */
describe('the armour the room calls for', () => {
  const RESIST_FIRE = 5;
  const TUNICS: Record<string, { fire: number; ac: number }> = {
    'leather tunic': { fire: 0, ac: 20 },
    'skirts of flame': { fire: 25, ac: 20 },
    chainmail: { fire: 0, ac: 20 }
  };
  const placeSources = (fire: number): Partial<EquipmentSources> => ({
    slotOf: (name) => (name in TUNICS ? 'Torso' : (SLOTS[name] ?? null)),
    exposureAt: (room) =>
      room === '1/2'
        ? {
            hits: { fire },
            from: { fire: [{ kind: 'room', spell: 'desert heat' }] },
            roomSpell: null
          }
        : { hits: {}, from: {}, roomSpell: null },
    placeItem: (item) => {
      const row = TUNICS[item.name];
      return row === undefined
        ? null
        : {
            name: item.name,
            slot: 'torso',
            equipped: item.equipped,
            abilities: [[RESIST_FIRE, row.fire]],
            armour: { ac: row.ac, dr: 0 },
            negates: []
          };
    }
  });
  const at = (map: number, number: number, items: CarriedItem[]): CharacterState => {
    const state = standing(items);
    return { ...state, room: { ...state.room, map, number } };
  };
  const noSets = gear({ sets: [] });

  it('wears the resisting tunic in the room and the old one back outside it', () => {
    const manager = make(noSets, placeSources(20));
    manager.onCharacter(
      at(1, 2, [worn('leather tunic', 'Torso'), carried('skirts of flame')]),
      false
    );
    expect(sent).toEqual(['wear skirts of flame']);
    manager.onCharacter(
      at(1, 3, [carried('leather tunic'), worn('skirts of flame', 'Torso')]),
      false
    );
    expect(sent).toEqual(['wear skirts of flame', 'wear leather tunic']);
  });

  const BOOTS: Record<string, PlaceItem> = {
    'starsteel boots': {
      name: 'starsteel boots',
      slot: 'feet',
      equipped: false,
      abilities: [],
      armour: { ac: 40, dr: 3 },
      negates: []
    },
    'swamp boots': {
      name: 'swamp boots',
      slot: 'feet',
      equipped: false,
      abilities: [],
      armour: { ac: 10, dr: 1 },
      negates: [485]
    }
  };
  const bogSources = (): Partial<EquipmentSources> => ({
    slotOf: (name) => (name in BOOTS ? 'Feet' : (SLOTS[name] ?? null)),
    exposureAt: (room) => ({
      hits: {},
      from: {},
      roomSpell: room === '6/530' ? { id: 485, name: 'swamp poison' } : null
    }),
    placeItem: (item) => {
      const row = BOOTS[item.name];
      return row === undefined ? null : { ...row, equipped: item.equipped };
    }
  });

  /* Soul, 2026-12-18: Misty Bog's swamp poison, which swamp boots negate, on the way to the giant two-headed troll. */
  it('wears the boots that negate the bog’s poison there, whatever they give up, and the old pair back outside', () => {
    const manager = make(noSets, bogSources());
    manager.onCharacter(
      at(6, 530, [worn('starsteel boots', 'Feet'), carried('swamp boots')]),
      false
    );
    expect(sent).toEqual(['wear swamp boots']);
    manager.onCharacter(
      at(6, 530, [carried('starsteel boots'), worn('swamp boots', 'Feet')]),
      false
    );
    expect(sent).toEqual(['wear swamp boots']);
    manager.onCharacter(
      at(6, 529, [carried('starsteel boots'), worn('swamp boots', 'Feet')]),
      false
    );
    expect(sent).toEqual(['wear swamp boots', 'wear starsteel boots']);
  });

  /* Soul, 2026-12-20: out of the bog a second before `You are now wearing
     swamp boots.` came back, and the starsteel pair never went back on. */
  it('puts the old pair back when the bog is left before the swap lands', () => {
    const manager = make(noSets, bogSources());
    manager.onCharacter(
      at(6, 530, [worn('starsteel boots', 'Feet'), carried('swamp boots')]),
      false
    );
    manager.onCharacter(
      at(6, 529, [worn('starsteel boots', 'Feet'), carried('swamp boots')]),
      false
    );
    // Positive control: nothing owed while the old pair still reads as on.
    expect(sent).toEqual(['wear swamp boots']);
    manager.onCharacter(
      at(6, 529, [carried('starsteel boots'), worn('swamp boots', 'Feet')]),
      false
    );
    expect(sent).toEqual(['wear swamp boots', 'wear starsteel boots']);
  });

  /*
   * Cretin, 2026-12-24: the Icy Lake (6/1138) and the water under it, where the
   * gnomish fish-helm has to stay on. The default and resting sets both name a hat.
   */
  describe('under a timed passage', () => {
    const HATS = ["dented wizard's hat", 'gnomish fish-helm'];
    const lake = (): Partial<EquipmentSources> => ({
      slotOf: (name) => (HATS.includes(name) ? 'Head' : (SLOTS[name] ?? null)),
      restFor: () => 'hp',
      passageStoppers: (room) =>
        room === '6/1138' || room === '6/1139' ? ['gnomish fish-helm'] : [],
      placeItem: (item) =>
        HATS.includes(item.name)
          ? {
              name: item.name,
              slot: 'head',
              equipped: item.equipped,
              abilities: [],
              armour: null,
              negates: []
            }
          : null
    });
    const hatOn = [worn(HATS[0]!, 'Head'), carried(HATS[1]!)];
    const helmOn = [carried(HATS[0]!), worn(HATS[1]!, 'Head')];
    const sets: GearSet[] = [
      { name: 'Default', when: 'default', mob: '', wear: [HATS[0]!] },
      { name: 'Hit Point Regen', when: 'resting-hp', mob: '', wear: [HATS[0]!] }
    ];

    it.each([
      ['with the room’s armour on', gear({ sets })],
      ['with it off', gear({ sets, resists: false })]
    ])('no set takes the fish-helm off until the character is out, %s', (_, config) => {
      const manager = make(config, lake());
      manager.onCharacter(at(6, 1137, hatOn), true);
      manager.onCharacter(at(6, 1138, helmOn), true);
      manager.onCharacter(at(6, 1139, helmOn), true);
      expect(sent).toEqual([]);
      // Positive control: the same hat goes back on a room away from the lake.
      manager.onCharacter(at(6, 1137, helmOn), true);
      expect(sent).toEqual([`wear ${HATS[0]!}`]);
    });

    it.each([
      ['with the room’s armour on', noSets],
      ['with it off', gear({ sets: [], resists: false })]
    ])('puts the hat back after it with no set written, %s', (_, config) => {
      const manager = make(config, lake());
      manager.onCharacter(at(6, 1137, hatOn), true);
      manager.onCharacter(at(6, 1139, helmOn), true);
      expect(sent).toEqual([]);
      manager.onCharacter(at(6, 1137, helmOn), true);
      expect(sent).toEqual([`wear ${HATS[0]!}`]);
    });

    /* Cretin, 2026-12-25 17:04:06 UTC: `You have removed dented wizard's hat.`, then the helm's line. */
    const neitherOn = [carried(HATS[0]!), carried(HATS[1]!)];

    it.each([
      ['with the room’s armour on', gear({ sets })],
      ['with it off', gear({ sets, resists: false })]
    ])(
      'no set fills the slot between the hat coming off and the helm going on, %s',
      (_, config) => {
        let going: string[] = [];
        const manager = make(config, { ...lake(), goingOn: () => going });
        manager.onCharacter(at(6, 1138, hatOn), true);
        going = [HATS[1]!];
        manager.onCharacter(at(6, 1138, hatOn), true);
        manager.onCharacter(at(6, 1138, neitherOn), true);
        going = [];
        manager.onCharacter(at(6, 1138, helmOn), true);
        expect(sent).toEqual([]);
        // The hat is still owed once out of the water.
        manager.onCharacter(at(6, 1137, helmOn), true);
        expect(sent).toEqual([`wear ${HATS[0]!}`]);
      }
    );

    it('puts the hat back where the helm never went on', () => {
      let going = [HATS[1]!];
      const manager = make(gear({ sets }), { ...lake(), goingOn: () => going });
      manager.onCharacter(at(6, 1138, neitherOn), true);
      expect(sent).toEqual([]);
      going = [];
      manager.onCharacter(at(6, 1138, neitherOn), true);
      expect(sent).toEqual([`wear ${HATS[0]!}`]);
    });

    /* A helm the player put on by hand there: nothing was asked, so the set does queue its hat. */
    it('drops a hat still queued once the helm is worn or on its way', () => {
      queue.dispose();
      queue = new CommandQueue(
        { ...automation, pacing: { window: 8, minGapMs: 200, ackTimeoutMs: 1000 } },
        { send: (command) => sent.push(command) }
      );
      let going: string[] = [];
      const dropped = t('automation.gear.swapDropped', { command: `wear ${HATS[0]!}` });
      const queued = (then: CarriedItem[]): string[] => {
        sent = [];
        notices = [];
        going = [];
        const manager = make(gear({ sets }), { ...lake(), goingOn: () => going });
        queue.enqueue({ command: 'st', priority: 'user', coalesceKey: 'st' });
        manager.onCharacter(at(6, 1138, neitherOn), true);
        expect(sent).toEqual(['st']);
        manager.onCharacter(at(6, 1138, then), true);
        // After the last line read: the helm's own `wear` just went, with no answer yet.
        if (then === hatOff) going = [HATS[1]!];
        vi.advanceTimersByTime(1_000);
        return sent;
      };
      const hatOff = [...neitherOn];
      expect(queued(helmOn)).toEqual(['st']);
      expect(notices.filter((line) => line === dropped)).toHaveLength(1);
      expect(queued(hatOff)).toEqual(['st']);
      // Positive control: with the helm off and not on its way, the queued hat goes.
      expect(queued(neitherOn)).toEqual(['st', `wear ${HATS[0]!}`]);
      expect(notices).not.toContain(dropped);
    });
  });

  /*
   * Cretin, 2026-12-24 15:28 UTC: the lava tubes (6/1242), whose magma heat a
   * phoenix feather negates. Hit Point Regen's sparkling pendant went over it
   * and he rested there for 59 and 54 damage a tick.
   */
  describe('against the spell of the room', () => {
    const [CREST, FEATHER, PENDANT] = ['Crest of Arlysia', 'phoenix feather', 'sparkling pendant'];
    const NECK = [CREST, FEATHER, PENDANT];
    const tubes = (over: Partial<EquipmentSources> = {}): Partial<EquipmentSources> => ({
      slotOf: (name) => (NECK.includes(name) ? 'Neck' : (SLOTS[name] ?? null)),
      exposureAt: (room) => ({
        hits: room === '6/1242' ? { fire: 45 } : {},
        from: room === '6/1242' ? { fire: [{ kind: 'room', spell: 'magma heat' }] } : {},
        roomSpell: room === '6/1242' ? { id: 526, name: 'magma heat' } : null
      }),
      placeItem: (item) =>
        NECK.includes(item.name)
          ? {
              name: item.name,
              slot: 'neck',
              equipped: item.equipped,
              abilities: item.name === FEATHER ? [[RESIST_FIRE, 10]] : [],
              armour: { ac: item.name === CREST ? 20 : 0, dr: 0 },
              negates: item.name === FEATHER ? [218, 526] : []
            }
          : null,
      ...over
    });
    const wearing = (on: string): CarriedItem[] =>
      NECK.map((name) => (name === on ? worn(name, 'Neck') : carried(name)));
    const sets: GearSet[] = [
      { name: 'Default', when: 'default', mob: '', wear: [CREST] },
      { name: 'Hit Point Regen', when: 'resting-hp', mob: '', wear: [PENDANT] }
    ];

    it('keeps the feather on through a rest there, and says nothing of the crest', () => {
      let resting: 'hp' | null = null;
      const manager = make(gear({ sets }), tubes({ restFor: () => resting }));
      manager.onCharacter(at(6, 1242, wearing(CREST)), false);
      expect(sent).toEqual([`wear ${FEATHER}`]);
      resting = 'hp';
      manager.onCharacter(at(6, 1242, wearing(FEATHER)), false);
      expect(sent).toEqual([`wear ${FEATHER}`]);
      expect(notices.filter((line) => line.startsWith(`Keeping ${CREST}`))).toEqual([]);
      // Positive control: outside, the same rest wears the pendant.
      manager.onCharacter(at(7, 982, wearing(FEATHER)), false);
      expect(sent).toEqual([`wear ${FEATHER}`, `wear ${PENDANT}`]);
    });

    it('puts the feather on, not the resting set’s pendant, for a rest begun there', () => {
      const manager = make(gear({ sets }), tubes({ restFor: () => 'hp' }));
      manager.onCharacter(at(6, 1242, wearing(CREST)), false);
      expect(sent).toEqual([`wear ${FEATHER}`]);
    });

    it.each([
      ['with the room’s armour on', true],
      ['with it off', false]
    ])('leaves a feather the player put on where it is needed, %s', (_, resists) => {
      const manager = make(gear({ sets, resists }), tubes());
      manager.onCharacter(at(6, 1242, wearing(FEATHER)), false);
      expect(sent).toEqual([]);
      manager.onCharacter(at(7, 982, wearing(FEATHER)), false);
      expect(sent).toEqual([`wear ${CREST}`]);
    });

    it('says once which set item it keeps off', () => {
      const manager = make(gear({ sets }), tubes({ restFor: () => 'hp' }));
      manager.onCharacter(at(6, 1242, wearing(FEATHER)), false);
      manager.onCharacter(at(6, 1242, wearing(FEATHER)), false);
      const said = notices.filter((line) => line.includes(PENDANT));
      expect(said).toEqual([
        t('automation.gear.placeHeld', {
          held: FEATHER,
          item: PENDANT,
          set: 'Hit Point Regen',
          against: t('automation.gear.placeRoomSpell', { spell: 'magma heat' })
        })
      ]);
    });

    it('gives the same reason in a room it cannot place', () => {
      let resting: 'hp' | null = null;
      const manager = make(gear({ sets: sets.slice(1) }), tubes({ restFor: () => resting }));
      const lost = at(6, 1242, wearing(FEATHER));
      manager.onCharacter(lost, false);
      resting = 'hp';
      manager.onCharacter({ ...lost, room: { ...lost.room, map: null, number: null } }, false);
      expect(sent).toEqual([]);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain('magma heat');
    });

    it('owes nothing once the default set has filled the slot', () => {
      const manager = make(
        gear({
          sets: [sets[0]!, { name: 'Moving', when: 'moving', mob: '', wear: [PENDANT] }]
        }),
        tubes()
      );
      manager.onCharacter(at(6, 1242, wearing(PENDANT)), true);
      manager.onCharacter(at(6, 1242, wearing(FEATHER)), true);
      manager.onCharacter(at(7, 982, wearing(FEATHER)), false);
      expect(sent).toEqual([`wear ${FEATHER}`, `wear ${CREST}`]);
      manager.onCharacter(at(7, 982, wearing(CREST)), false);
      expect(manager['place'].lent).toEqual([]);
    });

    it('leaves the slot to the set where the character cannot wear the feather', () => {
      const base = tubes({ restFor: () => 'hp' });
      const manager = make(gear({ sets }), {
        ...base,
        placeItem: (item) => {
          const read = base.placeItem!(item);
          return read !== null && item.name === FEATHER ? { ...read, unwearable: true } : read;
        }
      });
      manager.onCharacter(at(6, 1242, wearing(CREST)), false);
      expect(sent).toEqual([`wear ${PENDANT}`]);
    });

    it('leaves the slot to the set once the server has refused the feather', () => {
      const manager = make(gear({ sets }), tubes({ restFor: () => 'hp' }));
      manager.onCharacter(at(6, 1242, wearing(CREST)), false);
      expect(sent).toEqual([`wear ${FEATHER}`]);
      manager.onBlock(
        { type: 'user-equipped-failed', groups: {} } as unknown as Block,
        `wear ${FEATHER}`
      );
      manager.onCharacter(at(6, 1242, wearing(CREST)), false);
      expect(sent).toEqual([`wear ${FEATHER}`, `wear ${PENDANT}`]);
    });

    it.each([true, false])(
      'puts back what no set names after a rest just outside, resists %s',
      (resists) => {
        let resting: 'hp' | null = null;
        const manager = make(
          gear({ sets: sets.slice(1), resists }),
          tubes({ restFor: () => resting })
        );
        manager.onCharacter(at(7, 982, wearing(CREST)), false);
        manager.onCharacter(at(6, 1242, wearing(FEATHER)), false);
        resting = 'hp';
        manager.onCharacter(at(7, 982, wearing(FEATHER)), false);
        manager.onCharacter(at(7, 982, wearing(PENDANT)), false);
        expect(sent).toEqual([`wear ${PENDANT}`]);
        resting = null;
        manager.onCharacter(at(7, 982, wearing(PENDANT)), false);
        expect(sent).toEqual([`wear ${PENDANT}`, `wear ${CREST}`]);
      }
    );

    /* The sapphire ring against the freezing cold (5242), 1,827 Paradigm rooms. */
    describe('with a ring', () => {
      const RINGS = ['ruby ring', 'jade ring', 'sapphire ring'];
      const cold: Partial<EquipmentSources> = {
        slotOf: (name) => (RINGS.includes(name) ? 'Finger' : null),
        exposureAt: (room) => ({
          hits: {},
          from: {},
          roomSpell: room === '1/2' ? { id: 5242, name: 'freezing cold' } : null
        }),
        placeItem: (item) => ({
          name: item.name,
          slot: 'finger',
          equipped: item.equipped,
          abilities: [],
          armour: { ac: 0, dr: 0 },
          negates: item.name === 'sapphire ring' ? [5242] : []
        })
      };
      const on = (...names: string[]): CarriedItem[] =>
        RINGS.map((name) => (names.includes(name) ? worn(name, 'Finger') : carried(name)));

      it('puts back the ring the player took off, read a line at a time', () => {
        const manager = make(noSets, cold);
        manager.onCharacter(at(1, 1, on('ruby ring', 'jade ring')), false);
        manager.onCharacter(at(1, 2, on('ruby ring', 'jade ring')), false);
        sent.length = 0;
        manager.onCharacter(at(1, 2, on('jade ring')), false);
        manager.onCharacter(at(1, 2, on('jade ring', 'sapphire ring')), false);
        sent.length = 0;
        manager.onCharacter(at(1, 1, on('jade ring', 'sapphire ring')), false);
        expect(sent).toEqual(['remove sapphire ring', 'wear ruby ring']);
      });

      it('with the room’s armour off, puts back the ring the player took off', () => {
        const manager = make(gear({ sets: [], resists: false }), cold);
        manager.onCharacter(at(1, 1, on('ruby ring', 'jade ring')), false);
        manager.onCharacter(at(1, 2, on('ruby ring')), false);
        manager.onCharacter(at(1, 2, on('ruby ring', 'sapphire ring')), false);
        expect(sent).toEqual([]);
        manager.onCharacter(at(1, 1, on('ruby ring', 'sapphire ring')), false);
        expect(sent).toEqual(['remove sapphire ring', 'wear jade ring']);
      });
    });

    it('puts back what the player took off for it, with no set written', () => {
      const manager = make(noSets, tubes());
      manager.onCharacter(at(7, 982, wearing(CREST)), false);
      manager.onCharacter(at(6, 1242, wearing(FEATHER)), false);
      expect(sent).toEqual([]);
      manager.onCharacter(at(7, 982, wearing(FEATHER)), false);
      expect(sent).toEqual([`wear ${CREST}`]);
    });
  });

  it('keeps the resisting tunic on while it stands in the room', () => {
    const manager = make(noSets, placeSources(20));
    manager.onCharacter(
      at(1, 2, [worn('leather tunic', 'Torso'), carried('skirts of flame')]),
      false
    );
    clock += 60_000;
    manager.onCharacter(
      at(1, 2, [carried('leather tunic'), worn('skirts of flame', 'Torso')]),
      false
    );
    expect(sent).toEqual(['wear skirts of flame']);
  });

  // The first test is the positive control: the same pack in the same room swaps at 20 a round.
  it('leaves the tunic alone where it saves less than the floor', () => {
    make(noSets, placeSources(4)).onCharacter(
      at(1, 2, [worn('leather tunic', 'Torso'), carried('skirts of flame')]),
      false
    );
    expect(sent).toEqual([]);
  });

  /* Festus, 2026-12-06: a main-gauche the ganghouse sort was carrying went on over his golden chalice. */
  it('wears nothing for the room while a trip carries items that are not the character’s', () => {
    make(noSets, { ...placeSources(20), carrying: () => true }).onCharacter(
      at(1, 2, [worn('leather tunic', 'Torso'), carried('skirts of flame')]),
      false
    );
    expect(sent).toEqual([]);
  });

  it('gives way to a set the player wrote for the slot, and goes over the default set', () => {
    const tunic = (when: GearSet['when']): GearConfig =>
      gear({ sets: [{ name: 'Tunic', when, mob: '', wear: ['leather tunic'] }] });
    const state = at(1, 2, [worn('leather tunic', 'Torso'), carried('skirts of flame')]);
    make(tunic('moving'), placeSources(20)).onCharacter(state, true);
    expect(sent).toEqual([]);
    // The room's armour goes over the default set.
    make(tunic('default'), placeSources(20)).onCharacter(state, true);
    expect(sent).toEqual(['wear skirts of flame']);
  });

  it('dresses for the room with gear sets off, and not with its own switch off', () => {
    const pack = [worn('leather tunic', 'Torso'), carried('skirts of flame')];
    make(gear({ enabled: false, sets: [] }), placeSources(20)).onCharacter(at(1, 2, pack), false);
    expect(sent).toEqual(['wear skirts of flame']);
    sent.length = 0;
    make(gear({ enabled: false, sets: [], resists: false }), placeSources(20)).onCharacter(
      at(1, 2, pack),
      false
    );
    expect(sent).toEqual([]);
  });

  it('forgets a replaced tunic the pack no longer holds', () => {
    const manager = make(noSets, placeSources(20));
    manager.onCharacter(
      at(1, 2, [worn('leather tunic', 'Torso'), carried('skirts of flame')]),
      false
    );
    expect(sent).toEqual(['wear skirts of flame']);
    // Sold while dressed: nothing to put back, and nothing said missing.
    manager.onCharacter(at(1, 3, [worn('skirts of flame', 'Torso')]), false);
    expect(sent).toEqual(['wear skirts of flame']);
    expect(notices.filter((line) => line.includes('leather tunic'))).toEqual([]);
  });

  it('puts back what someone else wore over the resisting tunic, not what it replaced', () => {
    const manager = make(noSets, placeSources(20));
    manager.onCharacter(
      at(1, 2, [worn('leather tunic', 'Torso'), carried('skirts of flame')]),
      false
    );
    // Better gear off the floor (todo 77) went on in its place, then the room was left.
    manager.onCharacter(
      at(1, 2, [carried('leather tunic'), carried('skirts of flame'), worn('chainmail', 'Torso')]),
      false
    );
    manager.onCharacter(
      at(1, 3, [carried('leather tunic'), worn('skirts of flame', 'Torso'), carried('chainmail')]),
      false
    );
    expect(sent.at(-1)).toBe('wear chainmail');
  });

  it('keeps the worn tunic on where the swap would give up armour, and says so once', () => {
    const sources = placeSources(20);
    const manager = make(noSets, {
      ...sources,
      placeItem: (item) => {
        const read = sources.placeItem!(item);
        return read?.name === 'leather tunic' ? { ...read, armour: { ac: 40, dr: 0 } } : read;
      }
    });
    const pack = [worn('leather tunic', 'Torso'), carried('skirts of flame')];
    manager.onCharacter(at(1, 2, pack), false);
    manager.onCharacter(at(1, 2, pack), false);
    expect(sent).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(
      /^Keeping leather tunic on against this room's desert heat: skirts of flame would cost .*-20\.$/
    );
  });

  it('names the room’s spell in the notice', () => {
    make(noSets, placeSources(20)).onCharacter(
      at(1, 2, [worn('leather tunic', 'Torso'), carried('skirts of flame')]),
      false
    );
    expect(notices).toEqual(["Wearing skirts of flame against this room's desert heat."]);
  });

  /*
   * Rayzor, 2026-12-09: a sapphire emblem went on in an empty lair room for a
   * spirit assassin the lair could spawn. Only a monster standing there counts.
   */
  const imp = {
    ...classifyOccupant('fire imp', { players: new Set<string>(), mob: () => undefined }),
    kind: 'mob' as const,
    mob: { profiles: [] } as Partial<MobEntity> as MobEntity
  };
  const impSources = (): Partial<EquipmentSources> => ({
    ...placeSources(0),
    exposureAt: (_room, monsters) =>
      monsters.some((mob) => mob.name === 'fire imp')
        ? {
            hits: { fire: 20 },
            from: { fire: [{ kind: 'mob', name: 'fire imp' }] },
            roomSpell: null
          }
        : { hits: {}, from: {}, roomSpell: null }
  });
  const withImp = (items: CarriedItem[]): CharacterState => {
    const state = at(1, 5, items);
    return { ...state, room: { ...state.room, occupants: [imp] } };
  };
  it('dresses for a monster once it is in the room, names it, and undresses when it is gone', () => {
    const manager = make(noSets, impSources());
    manager.onCharacter(
      at(1, 5, [worn('leather tunic', 'Torso'), carried('skirts of flame')]),
      false
    );
    expect(sent).toEqual([]);
    manager.onCharacter(
      withImp([worn('leather tunic', 'Torso'), carried('skirts of flame')]),
      false
    );
    expect(sent).toEqual(['wear skirts of flame']);
    expect(notices).toEqual(['Wearing skirts of flame against fire imp.']);
    manager.onCharacter(
      at(1, 5, [carried('leather tunic'), worn('skirts of flame', 'Torso')]),
      false
    );
    expect(sent).toEqual(['wear skirts of flame', 'wear leather tunic']);
  });

  /* Cretin, 2026-12-25: a passive aged titan his Min Monsters in Room had left alone. */
  describe('against a monster nobody here will fight', () => {
    const plain = (): CarriedItem[] => [worn('leather tunic', 'Torso'), carried('skirts of flame')];

    it('wears nothing for it until it is fought', () => {
      const manager = make(noSets, { ...impSources(), foes: () => [] });
      manager.onCharacter(withImp(plain()), false);
      expect(sent).toEqual([]);
      const state = withImp(plain());
      manager.onCharacter(
        { ...state, inCombat: true, combat: { ...state.combat, attackers: ['fire imp'] } },
        false
      );
      expect(sent).toEqual(['wear skirts of flame']);
    });

    it('keeps the armour on through the *Combat Off* its own wear causes, until the room is left', () => {
      const manager = make(noSets, { ...impSources(), foes: () => [] });
      const state = withImp(plain());
      manager.onCharacter(
        { ...state, inCombat: true, combat: { ...state.combat, attackers: ['fire imp'] } },
        false
      );
      const dressed = [carried('leather tunic'), worn('skirts of flame', 'Torso')];
      manager.onCharacter(withImp(dressed), false);
      expect(sent).toEqual(['wear skirts of flame']);
      const next = withImp(dressed);
      manager.onCharacter({ ...next, room: { ...next.room, number: 6 } }, false);
      expect(sent).toEqual(['wear skirts of flame', 'wear leather tunic']);
    });
  });

  /* The two places of a hand are filed under one slot, so the ring weighed
     against and the ring that comes off could differ, and the swap never ended. */
  describe('with two rings on', () => {
    const rings = (acs: Record<string, number>): Partial<EquipmentSources> => ({
      ...impSources(),
      slotOf: (name) => (name in acs ? 'Finger' : null),
      placeItem: (item) => ({
        name: item.name,
        slot: 'finger',
        equipped: item.equipped,
        abilities: item.name === 'ruby ring' ? [[RESIST_FIRE, 50]] : [],
        armour: { ac: acs[item.name] ?? 0, dr: 0 },
        negates: []
      })
    });
    /** Plays the server: applies each `wear` and `remove` a line at a time until nothing is sent. */
    const play = (
      manager: EquipmentManager,
      items: CarriedItem[],
      inRoom: boolean
    ): CarriedItem[] => {
      let pack = items;
      const read = (): void => manager.onCharacter(inRoom ? withImp(pack) : at(1, 5, pack), false);
      const set = (name: string, on: boolean): void => {
        pack = pack.map((item) =>
          item.name === name ? (on ? worn(name, 'Finger') : carried(name)) : item
        );
        read();
      };
      let next = sent.length;
      read();
      for (; next < sent.length && next < 20; next += 1) {
        clock += 1_000;
        const [verb, ...rest] = sent[next]!.split(' ');
        const on = pack.filter((item) => item.equipped);
        if (verb === 'wear' && on.length === 2) set(on[0]!.name, false);
        set(rest.join(' '), verb === 'wear');
      }
      return pack;
    };
    const wearing = (items: CarriedItem[]): string[] =>
      items.flatMap((item) => (item.equipped ? [item.name] : [])).sort();
    const pack = (first: string, second: string): CarriedItem[] => [
      worn(first, 'Finger'),
      worn(second, 'Finger'),
      carried('ruby ring')
    ];
    const both: GearSet[] = [
      { name: 'Default', when: 'default', mob: '', wear: ['jade ring', 'onyx ring'] }
    ];

    it.each([
      ['jade ring', 'onyx ring', both],
      ['onyx ring', 'jade ring', both],
      ['jade ring', 'onyx ring', []],
      ['onyx ring', 'jade ring', []]
    ])('leaves %s and %s on where the swap would cost one of them', (first, second, sets) => {
      const manager = make(
        gear({ sets }),
        rings({ 'jade ring': 1, 'onyx ring': 9, 'ruby ring': 3 })
      );
      play(manager, pack(first, second), true);
      expect(sent).toEqual([]);
    });

    it.each([
      ['jade ring', 'onyx ring', both],
      ['onyx ring', 'jade ring', both],
      ['jade ring', 'onyx ring', []],
      ['onyx ring', 'jade ring', []]
    ])('swaps one of %s and %s once, and puts that one back', (first, second, sets) => {
      const manager = make(
        gear({ sets }),
        rings({ 'jade ring': 1, 'onyx ring': 1, 'ruby ring': 3 })
      );
      const dressed = play(manager, pack(first, second), true);
      expect(wearing(dressed)).toContain('ruby ring');
      expect(sent.filter((command) => command.startsWith('wear'))).toEqual(['wear ruby ring']);
      expect(wearing(play(manager, dressed, false))).toEqual(['jade ring', 'onyx ring']);
      expect(sent.filter((command) => command.startsWith('wear'))).toHaveLength(2);
    });
  });

  /* `You have removed` is a line ahead of `You are now wearing`: Cretin's
     phoenix feather and Crest of Arlysia changed places several times a second. */
  describe('while a swap in the slot is half read', () => {
    const trading = (ac: number): Partial<EquipmentSources> => {
      const base = impSources();
      return {
        ...base,
        placeItem: (item) => {
          const read = base.placeItem!(item);
          return read?.name === 'leather tunic' ? { ...read, armour: { ac, dr: 0 } } : read;
        }
      };
    };
    const off = (): CarriedItem[] => [
      carried('chainmail'),
      carried('leather tunic'),
      carried('skirts of flame')
    ];

    it('chooses nothing against the slot as if it were bare', () => {
      const sets: GearSet[] = [
        { name: 'Default', when: 'default', mob: '', wear: ['leather tunic'] }
      ];
      const manager = make(gear({ sets }), trading(40));
      manager.onCharacter(
        withImp([worn('leather tunic', 'Torso'), carried('skirts of flame')]),
        false
      );
      manager.onCharacter(withImp(off()), false);
      expect(sent).not.toContain('wear skirts of flame');
      expect(notices.filter((line) => line.startsWith('Wearing skirts'))).toEqual([]);
    });

    it('reads the slot as bare once a listing shows it so', () => {
      const manager = make(noSets, trading(40));
      manager.onCharacter(
        withImp([worn('leather tunic', 'Torso'), carried('skirts of flame')]),
        false
      );
      const state = withImp(off());
      manager.onCharacter(state, false);
      expect(sent).toEqual([]);
      manager.onCharacter({ ...state, inventory: { ...state.inventory, listedAt: 2_000 } }, false);
      expect(sent).toEqual(['wear skirts of flame']);
    });

    // The positive control: in a slot bare since before the room, the same item goes on.
    it('still dresses a slot that was bare on arrival', () => {
      make(noSets, trading(40)).onCharacter(withImp(off()), false);
      expect(sent).toEqual(['wear skirts of flame']);
    });

    it('owes back what came off, chosen on the line between', () => {
      const manager = make(noSets, trading(20));
      manager.onCharacter(
        at(1, 5, [worn('leather tunic', 'Torso'), carried('skirts of flame')]),
        false
      );
      expect(sent).toEqual([]);
      manager.onCharacter(withImp([carried('leather tunic'), carried('skirts of flame')]), false);
      expect(sent).toEqual(['wear skirts of flame']);
      manager.onCharacter(
        at(1, 5, [carried('leather tunic'), worn('skirts of flame', 'Torso')]),
        false
      );
      expect(sent).toEqual(['wear skirts of flame', 'wear leather tunic']);
    });
  });
});
