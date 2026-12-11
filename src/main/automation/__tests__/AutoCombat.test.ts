import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AutoCombat, canStillHit, type AutoCombatEvents, type OpeningGuard } from '../AutoCombat';
import type { WeaponReach } from '../../../shared/reach';
import type { FledEntry } from '../../../shared/fled';
import type { Survival } from '../../../shared/survival';
import type { EngageDecision } from '../../../shared/automation';
import type { DecisionKind } from '../../../shared/decisionSettings';
import { CommandQueue } from '../CommandQueue';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { ANY, notesOf, sentence } from '../../app/copyMatch';
import {
  DEFAULT_CONFIG,
  type AutomationConfig,
  type CombatConfig,
  type SpellsConfig
} from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  partyMember,
  type Adventurer,
  type CharacterState,
  type RoomOccupant
} from '../../../shared/character';
import { classifyOccupant, type AlignmentCost, type MobDisposition } from '../../../shared/mobs';
import { laidFromTable, mergeMobRules } from '../../../shared/mobRules';
import type { Block } from '../../../shared/blocks';
import type { ItemEntity, MobEntity } from '../../../shared/entities';
import { GUARDED_BY_ABILITY } from '../../../shared/guards';
import { WEAPON_HAND } from '../../../shared/items';
import type { RealmFamily } from '../../../shared/realm';
import type { MobAttack, WorldSpell } from '../../../shared/world';
import type { AttackSpellLore } from '../../../shared/lore';
import { RealmLore } from '../../world/RealmLore';
import type { ProwessClass } from '../../../shared/prowess';

const PLAYED = (): string => 'orohost:2427';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  // No pacing in the way: these tests are about what is *proposed*, and the
  // queue's own pacing has its own tests.
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

const combat = (over: Partial<CombatConfig> = {}): CombatConfig => ({
  ...DEFAULT_CONFIG.automation.combat,
  ...over
});

/** One monster the realm data can place. */
function mob(
  name: string,
  disposition: MobDisposition,
  over: { uncertain?: boolean; costly?: AlignmentCost } = {}
): RoomOccupant {
  return classifyOccupant(name, {
    players: new Set<string>(),
    mob: () => ({
      disposition,
      uncertain: over.uncertain ?? false,
      costly: over.costly ?? 'never'
    })
  });
}

/** One blow a monster can land: a full-chance slot, a round's energy. */
const bite = (min: number, max: number, accuracy = 45): MobAttack => ({
  kind: 'melee',
  chance: 1,
  accuracy,
  min,
  max,
  energy: 1000
});

/** One hostile monster the realm can weigh: placed, with a fighting profile. */
function fighter(
  name: string,
  hp: number,
  attacks: MobAttack[],
  over: Partial<MobEntity> = {}
): RoomOccupant {
  const entity: MobEntity = {
    name,
    rawName: name,
    source: 'hybrid',
    charmed: false,
    disposition: 'hostile',
    uncertain: false,
    costly: 'never',
    hp,
    profiles: [{ attacks, casts: [] }],
    ...over
  };
  return { ...mob(name, 'hostile'), mob: entity };
}

/** One occupant nothing can place beyond what the name looks like. */
function unplaced(name: string): RoomOccupant {
  return classifyOccupant(name, { players: new Set<string>(), mob: () => undefined });
}

function player(name: string): RoomOccupant {
  return classifyOccupant(name, {
    players: new Set([name.toLowerCase()]),
    mob: () => undefined
  });
}

const who = (name: string, alignment: Adventurer['alignment']): Adventurer => ({
  name,
  alignment,
  title: null,
  flags: null,
  gang: null,
  provisional: false
});

/** A character standing in a room, in the realm. */
function state(over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Vaelor',
    ...over,
    room: { ...base.room, name: 'A Road', ...(over.room ?? {}) }
  };
}

function block(type: string, groups: Record<string, string> = {}): Block {
  return { seq: 1, at: 0, type, domain: 'combat', groups, text: '', confidence: 1 } as Block;
}

let sent: string[];
/** The decision each sent command carries, for the gear on its echo (todo 119). */
let kinds: Array<DecisionKind | undefined>;
let notices: string[];
/** The decision each notice carries, by its sentence. */
let noticeKinds: Map<string, DecisionKind | undefined>;
let decisions: EngageDecision[];
let queue: CommandQueue;
/** On the ground, as `Grounded.down` answers it (todo 760). */
let down: boolean;
/** The realm's speed (`RealmSpeed`). */
let speed: number;

beforeEach(() => {
  vi.useFakeTimers();
  down = false;
  speed = 1;
  sent = [];
  kinds = [];
  notices = [];
  noticeKinds = new Map();
  decisions = [];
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

function make(
  config: CombatConfig,
  enabled = true,
  spells?: SpellsConfig,
  realmClass?: () => ProwessClass & { family: RealmFamily | null },
  /** Whether the class can get into the shadows; undefined is unknown (todo 28). */
  canHide?: () => boolean | null,
  /** What the realm's wire taught about its attack spells (todo 820). */
  spellLore?: AttackSpellLore,
  /** What opening a fight is weighed against (`OpeningGuard`). */
  guard?: OpeningGuard,
  /** Further events, such as the weapon reach (todo 46). */
  extra: Partial<AutoCombatEvents> = {}
): AutoCombat {
  return new AutoCombat(
    config,
    enabled,
    queue,
    {
      notice: (m, kind) => {
        notices.push(m);
        noticeKinds.set(m, kind);
      },
      decided: (decision) => decisions.push(decision),
      ...(canHide === undefined ? {} : { canHide }),
      onTheGround: () => down,
      realmSpeed: () => speed,
      combatOn: () => true,
      ...extra
    },
    spells ?? DEFAULT_CONFIG.automation.spells,
    undefined,
    realmClass,
    spellLore,
    undefined,
    guard ?? null
  );
}

/** Built with the session's auto-combat switch answering `on` (`SessionSwitches`). */
function switched(config: CombatConfig, on: () => boolean): AutoCombat {
  return make(config, true, undefined, undefined, undefined, undefined, undefined, {
    combatOn: on
  });
}

/** Built with auto-combat switched off for the session. */
const switchedOff = (config: CombatConfig): AutoCombat => switched(config, () => false);

/** The refusals, as `target — reason` so a test reads like the card does. */
function refusals(): string[] {
  return decisions
    .filter((decision) => !decision.acted)
    .map((decision) => `${decision.target} — ${decision.refused ?? ''}`);
}

/** Runs the queue's pacing forward so whatever was proposed reaches `sent`. */
function drain(): void {
  vi.advanceTimersByTime(500);
}

describe('opening a fight', () => {
  it('attacks a monster the realm data says would have attacked anyway', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /* MegaMUD's PoliteAttacks: a monster a stranger was seen fighting is left to
     them, and the trace says whose it was. Joining is the default, as it is
     MegaMUD's own, so the switch is what makes a character stand aside. */
  it('leaves a monster somebody outside the party is already fighting, when told to', () => {
    const spokenFor = (at: number) =>
      state({
        room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] },
        combat: { ...EMPTY_CHARACTER.combat, claimed: { 'giant rat': { by: 'Rend', at } } }
      });
    const polite = make(combat({ politeAttacks: true }));
    polite.onCharacter(spokenFor(Date.now()));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `giant rat — ${t('automation.combat.refusedClaimed', { target: 'giant rat', player: 'Rend' })}`
    ]);

    // The default joins, which is MegaMUD's own `PoliteAttacks=0`.
    make(combat()).onCharacter(spokenFor(Date.now()));
    drain();
    expect(sent).toEqual(['a giant rat']);

    // And a sighting two minutes old says nothing about now, polite or not.
    sent = [];
    make(combat({ politeAttacks: true })).onCharacter(spokenFor(Date.now() - 120_000));
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  it('leaves a monster that only fights back alone', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('shopkeeper', 'passive')] } })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * The whole safety argument in one test. A player is never attacked, at any
   * setting: on a PvP realm the first blow opens a five-minute window in which
   * a disconnect is penalised and can kill, and the thing on the other end is a
   * person.
   */
  it('never attacks a player, even set to attack everything', () => {
    const auto = make(combat({ engage: 'all' }));
    auto.onCharacter(
      state({
        room: { ...EMPTY_CHARACTER.room, occupants: [player('Grimjaw')] },
        online: [who('Grimjaw', 'Villain')]
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * A capitalised stranger nothing has listed is `unknown`, and unknown is not
   * `mob`. A named quest NPC and a player who has not been listed yet look
   * identical from here.
   */
  it('never attacks something nothing has placed', () => {
    const auto = make(combat({ engage: 'all' }));
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [unplaced('Sheriff Lionheart')] } })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Twenty-one names in the shipped realm cover rows that disagree — `giant
   * rat` among them. The card shows the worst of them because a readout should;
   * a swing is an action, and taking one on a coin toss is how a client starts
   * a fight with the town priest's twin.
   */
  it('leaves a name the realm data disagrees with itself about', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [mob('giant rat', 'hostile', { uncertain: true })]
        }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /* `engage: likely` is how somebody takes the coin toss on purpose; naming
     the monster outright was the other way, and went with `prefer` (todo 00). */
  it('goes for an uncertain one when asked to take the coin toss', () => {
    const auto = make(combat({ engage: 'likely' }));
    auto.onCharacter(
      state({
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [mob('giant rat', 'hostile', { uncertain: true })]
        }
      })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /*
   * The trade the `likely` setting is: two of the shipped realm's `giant rat`
   * rows are ChaoticEvil and one is Good, and a name cannot say which is in
   * front of you. Taking it is a choice somebody makes, not a default.
   */
  it('takes an uncertain name when told to take the likely ones', () => {
    const auto = make(combat({ engage: 'likely' }));
    auto.onCharacter(
      state({
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [mob('giant rat', 'hostile', { uncertain: true })]
        }
      })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /*
   * Attacking a Good or LawfulGood monster costs ten evil points, cumulatively,
   * for as long as the character plays — `Mob.GetEPCostForAttacking`. That is
   * the character's standing rather than its health, and no setting spends it
   * unasked.
   */
  it('never attacks a monster the realm certainly calls good, even set to attack everything', () => {
    const auto = make(combat({ engage: 'all' }));
    auto.onCharacter(
      state({
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [mob('village dog', 'passive', { costly: 'always' })]
        }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * A name whose rows disagree about the *cost* is the same coin toss as one
   * whose rows disagree about the behaviour, and belongs to the same setting.
   * Refusing it outright is what would have made this not work on `giant rat`.
   */
  it('treats a name that only sometimes costs alignment as a guess, not a refusal', () => {
    const room = {
      ...EMPTY_CHARACTER.room,
      occupants: [mob('giant rat', 'hostile', { uncertain: true, costly: 'sometimes' })]
    };
    const cautious = make(combat());
    cautious.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual([]);

    const willing = make(combat({ engage: 'likely' }));
    willing.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /* `prefer` was the one door through this refusal and it went with the list
     (todo 00); `attackCostly` is the player's own switch for it (todo 118). */
  it('refuses a certainly costly one at every engage setting', () => {
    const auto = make(combat({ engage: 'all' }));
    auto.onCharacter(
      state({
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [mob('village dog', 'passive', { costly: 'always' })]
        }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('attacks a certainly costly one when the player says to spend the alignment', () => {
    const room = state({
      room: {
        ...EMPTY_CHARACTER.room,
        occupants: [mob('village dog', 'passive', { costly: 'always' })]
      }
    });
    const refusing = make(combat({ engage: 'all' }));
    refusing.onCharacter(room);
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `village dog — ${t('automation.combat.refusedCostly', { target: 'village dog' })}`
    ]);

    const spending = make(combat({ engage: 'all', attackCostly: true }));
    spending.onCharacter(room);
    drain();
    expect(sent).toEqual(['a village dog']);
  });

  it('attacks everything when asked to', () => {
    const auto = make(combat({ engage: 'all' }));
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('shopkeeper', 'passive')] } })
    );
    drain();
    expect(sent).toEqual(['a shopkeeper']);
  });

  it('starts nothing at all when told to only hit back', () => {
    const auto = make(combat({ engage: 'none' }));
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * Two of the seven monster alignments decide by how the realm ranks *this*
 * character, and an unknown standing makes those unknown rather than harmless.
 */
describe('a monster that decides by your standing', () => {
  const guard = { ...EMPTY_CHARACTER.room, occupants: [mob('town guard', 'hates-evil')] };

  it('is attacked when the roster says the realm calls this character an outlaw', () => {
    const auto = make(combat());
    auto.onCharacter(state({ room: guard, online: [who('Vaelor', 'Outlaw')] }));
    drain();
    expect(sent).toEqual(['a town guard']);
  });

  it('is left alone when the realm calls this character good', () => {
    const auto = make(combat());
    auto.onCharacter(state({ room: guard, online: [who('Vaelor', 'Good')] }));
    drain();
    expect(sent).toEqual([]);
  });

  it('is left alone while nothing has said how the realm ranks this character', () => {
    const auto = make(combat());
    auto.onCharacter(state({ room: guard }));
    drain();
    expect(sent).toEqual([]);
  });
});

describe('which one to go for', () => {
  const room = {
    ...EMPTY_CHARACTER.room,
    occupants: [mob('giant rat', 'hostile'), mob('wererat shaman', 'hostile')]
  };

  /* Neither has a realm row behind it, so there is nothing to weigh and the
     listing's order — the server's own — is all there is. */
  it('takes them in the order the room listed them when the realm can weigh neither', () => {
    const auto = make(combat());
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /* A 4.5-point bite over 30 hit points against a 20-point one over 40:
     the shaman costs more per hit point it has, and is listed second. */
  const weighed = {
    ...EMPTY_CHARACTER.room,
    occupants: [
      fighter('kobold thief', 30, [bite(1, 8, 15)]),
      fighter('wererat shaman', 40, [bite(10, 30, 60)])
    ]
  };

  it('takes the most dangerous first, whatever the room order', () => {
    const auto = make(combat());
    auto.onCharacter(state({ room: weighed }));
    drain();
    expect(sent).toEqual(['a wererat shaman']);
  });

  /* Smith's rule: 50 a round over 3,000 hit points is thirty rounds of
     taking the rat's 30 as well; the rat is a round or two and then gone. */
  it('ends the fight that costs most per hit point, not the biggest hitter', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [
            fighter('ogre', 3000, [bite(40, 60)]),
            fighter('giant rat', 100, [bite(25, 35)])
          ]
        }
      })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /* Unknown is never the reassuring answer: something the realm cannot
     weigh is not assumed lighter than something it can. */
  it('goes first for one the realm cannot weigh', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [fighter('thug', 28, [bite(2, 11)]), mob('stranger', 'hostile')]
        }
      })
    );
    drain();
    expect(sent).toEqual(['a stranger']);
  });

  it('says why, with the figures the order was decided on', () => {
    const auto = make(combat());
    auto.onCharacter(state({ room: weighed }));
    drain();
    const acted = decisions.find((decision) => decision.acted);
    expect(acted?.target).toBe('wererat shaman');
    expect(acted?.because).toMatch(
      sentence('automation.combat.whyMostDangerous', {
        count: 2,
        perRound: ANY,
        costs: t('automation.combat.costByHealth', { hp: 40 }),
        hazards: ANY
      })
    );
  });

  /* The character's own side of the arithmetic: a sheet `prowess` can read, a
     sword in hand, the class row the sheet does not print, and the server's
     family — the four things `verdictFor` needs before rounds are knowable. */
  const armed = () => ({ combat: 4, magery: null, crits: 0, family: 'greatermud' as const });
  const sword: ItemEntity = {
    name: 'short sword',
    source: 'hybrid',
    slot: 'Weapon Hand',
    equipped: true,
    charges: null,
    kind: 'weapon',
    weapon: { min: 5, max: 12, speed: 20, strength: 30 }
  };
  const swordsman = (room: CharacterState['room']): CharacterState =>
    state({
      room,
      progress: {
        ...EMPTY_CHARACTER.progress,
        level: 10,
        agility: 60,
        intellect: 50,
        charm: 55,
        willpower: 50,
        health: 60,
        strength: 55
      },
      inventory: { ...EMPTY_CHARACTER.inventory, items: [sword] }
    });

  /* Once the order is decided on rounds, the sentence names rounds — not the
     health the ranking stopped using. */
  it('names the rounds and the health the fight costs when it ranked on them', () => {
    const auto = make(combat(), true, undefined, armed);
    auto.onCharacter(swordsman(weighed));
    drain();
    const acted = decisions.find((decision) => decision.acted);
    expect(acted?.because).toMatch(
      sentence('automation.combat.whyMostDangerous', {
        count: 2,
        perRound: ANY,
        costs: t('automation.combat.costBound', { rounds: ANY, cost: ANY }),
        hazards: ANY
      })
    );
    expect(acted?.because).not.toContain(t('automation.combat.costByHealth', { hp: 40 }));
  });

  /* The monster's own armour reaches the roll. Two fighters alike in every
     way but one in plate: it turns blows away, takes more rounds to remove,
     and so costs more per round of the time it takes — second, whatever the
     room order says. With `{}` as the target every monster was unarmoured. */
  it('prices the monster’s armour into the rounds, so the armoured one waits', () => {
    const auto = make(combat(), true, undefined, armed);
    auto.onCharacter(
      swordsman({
        ...EMPTY_CHARACTER.room,
        occupants: [
          fighter('armoured thug', 60, [bite(4, 9)], { armour: 400 }),
          fighter('thug', 60, [bite(4, 9)])
        ]
      })
    );
    drain();
    expect(sent).toEqual(['a thug']);
  });

  it('skips one it was told never to attack', () => {
    const auto = make(combat({ mobRules: [{ mob: 'giant rat', treat: 'never' }] }));
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual(['a wererat shaman']);
  });

  /* Both sides go through `mobKey`, as the ranking's rows already did: a row
     typed on the settings screen has not been through `normalizeCombat` yet,
     and a refusal that did nothing until the file was reloaded would be the
     control lying about itself while somebody watched it. */
  it('leaves it alone however the row spelled the name', () => {
    const auto = make(combat({ mobRules: [{ mob: 'The Giant Rat', treat: 'never' }] }));
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual(['a wererat shaman']);
  });
});

describe('refusing to start one', () => {
  const room = { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] };

  it('does nothing at all while it is switched off', () => {
    const auto = switchedOff(combat());
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual([]);
  });

  it('does nothing while all automation is switched off', () => {
    const auto = make(combat(), false);
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual([]);
  });

  it('does nothing before the character is in the realm', () => {
    const auto = make(combat());
    auto.onCharacter(state({ room, phase: 'authenticating' }));
    drain();
    expect(sent).toEqual([]);
  });

  it('does not open a second fight on the thing it is already swinging at', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({
        room,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * But being *in* a fight with nothing named to swing at is not a reason to
   * stand still, and it used to be. Killing one monster in a room holding two
   * clears the target and leaves the fight running; with `inCombat` as the
   * guard the client stood in it doing nothing until the server ended it.
   */
  it('picks a new target when a fight is running and nothing is named', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({ room, inCombat: true, combat: { ...EMPTY_CHARACTER.combat, engaged: true } })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /*
   * There is no health floor on *opening* a fight (todo 13): the goal of the
   * game is survival, and a character that will not swing at what is swinging
   * at it is not safer. Low health is the retreat's business and the rest's,
   * and both act on the character rather than on the decision to engage.
   */
  it('opens a fight at low health, because the floor on opening is gone', () => {
    const auto = make(combat({}));
    auto.onCharacter(state({ room, vitals: { ...EMPTY_CHARACTER.vitals, hp: 20, hpMax: 100 } }));
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  it('refuses when the room holds more monsters than it was told to take on', () => {
    const auto = make(combat({ maxMobs: 1 }));
    auto.onCharacter(
      state({
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [mob('giant rat', 'hostile'), mob('kobold thief', 'hostile')]
        }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * The switch is the player's and nothing overrides it (the user,
   * 2026-10-02): a route, a lap and a quest run used to fight with it off,
   * and Festus walked into guardian wolves and swung at them.
   */
  it('fights nothing with the block switched off', () => {
    const auto = switchedOff(combat());
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual([]);
    expect(auto.switchedOn).toBe(false);
  });

  it('does not hit back with the block switched off', () => {
    const auto = switchedOff(combat({ engage: 'none' }));
    auto.onCharacter(
      state({
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['giant rat'] }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /* The positive control: the same blow with the block on. */
  it('still hits back with the block on', () => {
    const auto = make(combat({ engage: 'none' }));
    auto.onCharacter(
      state({
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['giant rat'] }
      })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  it('fights again once the player turns the switch back on', () => {
    let on = false;
    const auto = switched(combat(), () => on);
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual([]);
    on = true;
    expect(auto.switchedOn).toBe(true);
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /* With automation off, only what the player types is ever sent. */
  it('fights nothing when automation itself is off', () => {
    const auto = make(combat(), false);
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual([]);
    expect(auto.switchedOn).toBe(false);
  });

  /*
   * Running away outranks fighting, and this is where that is enforced: a
   * client that ran from a room and swung on the way out would have spent the
   * escape and stayed in the fight.
   */
  it('starts nothing while an escape is in flight', () => {
    const auto = make(combat());
    auto.noteRetreating(true);
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Coalesced by intent, not by text: a status line arrives every few hundred
   * milliseconds and each one is a fresh look at the same room.
   */
  it('asks once for one monster however many times the room is republished', () => {
    const auto = make(combat());
    const here = state({ room });
    auto.onCharacter(here);
    auto.onCharacter(here);
    auto.onCharacter(here);
    drain();
    expect(sent).toEqual(['a giant rat']);
  });
});

/*
 * The walker's question, and the answer has to be the same one `engage` would
 * give — a beat held for a fight that is never opened is 4.5 seconds a lap, and
 * a step taken out of a room a fight *is* about to open in is the fight walked
 * out of. Both read `acting`, the player's two switches, so the two cannot
 * disagree.
 */
describe('the beat a walk takes for it', () => {
  const room = { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] };

  /* With the switch off nothing is opened, so the walker holds no beat for it. */
  it('is not asked for with the switch off', () => {
    expect(switchedOff(combat()).quarry(state({ room }))).toBe(false);
  });

  it('is asked for with the switch on', () => {
    expect(make(combat()).quarry(state({ room }))).toBe(true);
  });

  /* Every other gate is the engage path's own, so the two cannot disagree. */
  it('is not asked for where the fight would be refused anyway', () => {
    const auto = make(combat({ engage: 'none' }));
    expect(auto.quarry(state({ room }))).toBe(false);
  });

  it('is not asked for in a room too small for engage to open in', () => {
    const auto = make(combat({ engage: 'all', minMobs: 2 }));
    expect(auto.quarry(state({ room }))).toBe(false);
    const two = { ...room, occupants: [...room.occupants, mob('kobold', 'hostile')] };
    expect(auto.quarry(state({ room: two }))).toBe(true);
  });

  it('is not asked for in a room with nothing in it worth stopping for', () => {
    const auto = make(combat());
    expect(auto.quarry(state())).toBe(false);
  });
});

describe('hitting back', () => {
  it('attacks whatever is hitting this character', () => {
    const auto = make(combat({ engage: 'none' }));
    auto.onCharacter(
      state({
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['giant rat'] }
      })
    );
    drain();
    // `engage: none` and a fight already running: this is the one thing that
    // still acts, because something is already swinging.
    expect(sent).toEqual(['a giant rat']);
  });

  /* The tracker lists attackers most recent first; that says which swung
     last, not which is dangerous. */
  it('hits back at the most dangerous of several attackers, not the last to swing', () => {
    const auto = make(combat({ engage: 'none' }));
    auto.onCharacter(
      state({
        inCombat: true,
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [
            fighter('kobold thief', 30, [bite(1, 8, 15)]),
            fighter('wererat shaman', 40, [bite(10, 30, 60)])
          ]
        },
        combat: {
          ...EMPTY_CHARACTER.combat,
          engaged: true,
          attackers: ['kobold thief', 'wererat shaman']
        }
      })
    );
    drain();
    expect(sent).toEqual(['a wererat shaman']);
    expect(kinds).toEqual(['hit-back-pick']);
  });

  it('says nothing back once this character has a target of its own', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({
        inCombat: true,
        combat: {
          ...EMPTY_CHARACTER.combat,
          engaged: true,
          target: 'giant rat',
          attackers: ['kobold thief']
        }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Somebody hitting this character does not make them a thing to swing at
   * unasked. Starting a PvP fight is the one decision this module will not make.
   */
  it('does not hit a player back', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({
        inCombat: true,
        online: [who('Grimjaw', 'Villain')],
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['Grimjaw'] }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Not even this, while an escape is in flight. The move is sent first — it is in
   * the emergency band — so an attack queued behind it lands after the
   * character has moved and opens a fight in the room it ran *into*.
   */
  it('does not hit back while an escape is in flight', () => {
    const auto = make(combat());
    auto.noteRetreating(true);
    auto.onCharacter(
      state({
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['giant rat'] }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('can be switched off on its own', () => {
    const auto = make(combat({ retaliate: false, engage: 'none' }));
    auto.onCharacter(
      state({
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['giant rat'] }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * A step is unanswered, so whatever is swinging is in a room being left and
   * hitting it back would cross the move on the wire. Right, and right for
   * about as long as a command takes to be acknowledged.
   */
  it('does not hit back while a step is still waiting for its room', () => {
    const auto = make(combat());
    auto.noteMovePending(true);
    auto.onCharacter(
      state({
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['giant rat'] }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * **And the bound on it is not here any more** (2026-09-03).
   *
   * This module used to keep its own eight-second clock and say so when it
   * lapsed, because a step nothing ever answers held this gate shut for the
   * rest of the session. That was true and it was the wrong place: five other
   * things gate on the same fact — the escape, `Walker.start`,
   * `LoopRunner.advance` and the walk home — and none of them had a clock, so
   * a lost step let auto-combat recover after eight seconds and left the
   * character unable to run away, walk a route or run a loop all evening.
   *
   * The bound is on the claim now (`Expectations.expire`), so every consumer
   * recovers together and one notice says which step was given up on. What is
   * asserted here is only that this gate follows the fact it is handed.
   */
  it('follows the fact it is handed, and keeps no clock of its own', () => {
    const auto = make(combat());
    auto.noteMovePending(true);
    const beset = state({
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['slime beast'] }
    });
    auto.onCharacter(beset);
    drain();
    expect(sent).toEqual([]);

    // Time alone does not open it: the claim's own bound is what does, and it
    // arrives here as `noteMovePending(false)`.
    vi.advanceTimersByTime(60_000);
    auto.onCharacter({ ...beset, vitals: { ...beset.vitals, hp: 300 } });
    drain();
    expect(sent).toEqual([]);

    auto.noteMovePending(false);
    auto.onCharacter({ ...beset, vitals: { ...beset.vitals, hp: 299 } });
    drain();
    expect(sent).toEqual(['a slime beast']);
  });
});

describe('what to swing with', () => {
  const room = { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] };

  it('uses the configured attack verb', () => {
    const auto = make(combat({ attack: 'bash' }));
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual(['bash giant rat']);
  });

  /* Once per fight: spending it is the point of having it. */
  it('spends the opener on the first blow and not the next one', () => {
    const auto = make(combat({ opener: 'bs' }));
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual(['bs giant rat']);
    expect(kinds).toEqual(['opener']);

    // The fight ends, and another starts with something else in the room.
    auto.onCharacter(state({ room, inCombat: true }));
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('kobold thief', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['bs giant rat', 'bs kobold thief']);
  });

  /*
   * A backstab from a character the server can see is **not refused** — it is
   * silently downgraded: `AttackCommand.cs:408` clears `CanBackstab` when `bs`
   * arrives from somebody neither sneaking nor hiding, and `Room.cs:681` gives
   * it an ordinary round. So spending the opener there buys exactly what
   * `attack` buys, and the opener is held instead.
   */
  it('does not spend a backstab opener on a character the realm can see', () => {
    const auto = make(combat({ opener: 'bs' }));
    auto.onCharacter(state({ room, stealth: 'seen' }));
    drain();
    expect(sent).toEqual(['a giant rat']);
    expect(kinds).toEqual(['attack-target']);
    expect(
      notices.filter((n) => n === t('automation.combat.openerNeedsStealth', { verb: 'bs' }))
    ).toHaveLength(1);
    expect(noticeKinds.get(t('automation.combat.openerNeedsStealth', { verb: 'bs' }))).toBe(
      'opener'
    );
  });

  /*
   * And a class that cannot get into the shadows at all never lands one
   * (todo 28). `combat.opener` survives a reroll: a profile set up for a
   * Ninja was still asking for `bs` as a Mage, a Priest and a Witchunter, and
   * each was told why it was withheld *this time* — advice none of them could
   * take. Read from the realm's class row, not from the momentary state.
   */
  it('drops a backstab opener the class can never use, and says why once', () => {
    const auto = make(combat({ opener: 'bs' }), true, undefined, undefined, () => false);
    // Sneaking, which is the state the stealth gate would let through.
    auto.onCharacter(state({ room, stealth: 'sneaking' }));
    auto.onCharacter(state({ room, stealth: 'sneaking' }));
    drain();
    expect(sent).toEqual(['a giant rat']);
    expect(
      notices.filter((n) => n === t('automation.combat.openerWrongClass', { verb: 'bs' }))
    ).toHaveLength(1);
  });

  /* Unknown class never refuses, the rule every threshold here follows. */
  it('keeps the opener while the class is unread', () => {
    const auto = make(combat({ opener: 'bs' }), true, undefined, undefined, () => null);
    auto.onCharacter(state({ room, stealth: 'sneaking' }));
    drain();
    expect(sent).toEqual(['bs giant rat']);
  });

  /*
   * `unknown` is nobody having said, and it never refuses — the rule every
   * threshold in this client follows. Hiding is not tracked on `Stealth` at
   * all (no success line for `hide` has ever been captured), so a hidden
   * character reads `unknown` and keeps its backstab.
   */
  it('spends it on a character nobody has said anything about', () => {
    const auto = make(combat({ opener: 'bs' }));
    auto.onCharacter(state({ room, stealth: 'unknown' }));
    drain();
    expect(sent).toEqual(['bs giant rat']);
  });

  /* And an opener that has nothing to do with stealth is unaffected. */
  it('spends a jumpkick opener whatever the realm can see', () => {
    const auto = make(combat({ opener: 'ju' }));
    auto.onCharacter(state({ room, stealth: 'seen' }));
    drain();
    expect(sent).toEqual(['ju giant rat']);
  });

  /*
   * A fight that is running sends nothing of its own. The round verbs that
   * used to cycle here went on 2026-09-02: no class asks the realm for its
   * attack each round (captures/032 — one `bs ha`, then 94 lines of unprompted
   * jumpkicks), so every one of them was a command spent to be answered by
   * nothing, out of the budget the fight is being fought with. What is left on
   * the tick is the attack spell, which genuinely is one cast a round, and the
   * room re-read.
   */
  it('sends nothing on the mid-round tick for a fighter with no spell', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 0 }));
    auto.onCharacter(
      state({
        room,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
      })
    );
    for (let i = 0; i < 6; i += 1) auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Re-reading the room, which is the correction rather than the source: the
   * server volunteers an arrival and an experience line, and this catches
   * whatever those miss. It is the backstop for the failure that made the whole
   * of this worth fixing — a monster killed out of the room stayed in the list
   * and was attacked once a round for as long as the fight lasted.
   */
  it('re-reads the room every few rounds while fighting', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 2 }));
    auto.onCharacter(
      state({
        room,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
      })
    );
    for (let round = 0; round < 4; round += 1) {
      auto.onBlock(block('mob-hits'));
      vi.advanceTimersByTime(200);
    }
    drain();
    // A bare Enter, not `l`: the same block, without telling everybody in the
    // room that this character is looking around. See `REREAD_ROOM`.
    expect(sent).toEqual(['', '']);
    expect(kinds).toEqual(['room-refresh', 'room-refresh']);
  });

  /*
   * Todo 833: a look held back by the player's half-typed line has not been
   * sent, so it spends nothing; the count restarts when it goes.
   */
  it('counts the rounds from when the look is sent, not when it is asked for', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 2 }));
    auto.onCharacter(
      state({
        room,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
      })
    );
    queue.noteTyping(true);
    for (let round = 0; round < 3; round += 1) {
      auto.onBlock(block('mob-hits'));
      vi.advanceTimersByTime(200);
    }
    expect(sent).toEqual([]);
    queue.noteTyping(false);
    drain();
    // Held three rounds and sent once; the rounds it waited through are not spent.
    expect(sent).toEqual(['']);
    auto.onBlock(block('mob-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['']);
    auto.onBlock(block('mob-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['', '']);
  });

  /*
   * And the count is rounds **between looks**, not rounds of one fight.
   *
   * It restarted with every `*Combat Off*` — the very event that makes the
   * room list stale — so a room of four monsters fought one at a time, three
   * or four rounds each, got no look at all: every fight ended before the
   * third round was counted and took the count with it (live, 2026-09-14,
   * Rhudaur Town Centre, 134 fights and 113 looks where the setting asks for
   * one every three rounds).
   */
  it('counts the rounds between looks across the fights they fall in', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 3 }));
    const fighting = (inCombat: boolean) =>
      state({
        room,
        inCombat,
        combat: {
          ...EMPTY_CHARACTER.combat,
          engaged: inCombat,
          target: inCombat ? 'giant rat' : null
        }
      });

    auto.onCharacter(fighting(true));
    for (let round = 0; round < 2; round += 1) {
      auto.onBlock(block('mob-hits'));
      vi.advanceTimersByTime(200);
    }
    drain();
    expect(sent).toEqual([]);

    // The monster dies and the next one in the room is engaged a moment later.
    auto.onCharacter(fighting(false));
    auto.onCharacter(fighting(true));
    auto.onBlock(block('mob-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['']);
  });

  /*
   * A monster goes on hitting a character lying mortally wounded, and each
   * blow arms the round clock, which ticks on the last state the session
   * handed over: the one standing (todo 760). Down, the round sends nothing;
   * up, the same blows are rounds again.
   */
  it('keeps no rounds while the character is on the ground', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 1 }));
    auto.onCharacter(
      state({
        room,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
      })
    );
    down = true;
    for (let round = 0; round < 3; round += 1) {
      auto.onBlock(block('mob-hits'));
      vi.advanceTimersByTime(200);
    }
    drain();
    expect(sent).toEqual([]);

    down = false;
    auto.onBlock(block('mob-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['']);
  });

  it('never re-reads the room when it was not asked to', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 0 }));
    auto.onCharacter(
      state({
        room,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
      })
    );
    for (let round = 0; round < 6; round += 1) {
      auto.onBlock(block('mob-hits'));
      vi.advanceTimersByTime(200);
    }
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * The refusal is printed *in the room*, so a client that kept sending a verb
 * the character cannot use would announce it once a fight. The opener is what
 * is matched against one now that the round verbs are gone.
 */
describe('a verb the realm refuses', () => {
  it('is dropped for the rest of the session, and said once', () => {
    const auto = make(combat({ opener: 'bash' }));
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['bash giant rat']);

    auto.onBlock(block('attack-refused', { skill: 'bashing' }));
    // A fight with something else, so the opener is available again.
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('kobold thief', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['bash giant rat', 'a giant rat', 'a kobold thief']);
    expect(
      notices.filter((n) => n === t('automation.combat.verbRefused', { verb: 'bash' }))
    ).toHaveLength(1);
    expect(noticeKinds.get(t('automation.combat.verbRefused', { verb: 'bash' }))).toBe(
      'attack-verb'
    );
  });

  /* orohost, logs/2026-10-05_14-39-59_main:722: a Mage set to `kic` was beaten from 38 to 7 health by a thug, refused each time. */
  it('turns a refused attack into the plain one', () => {
    const auto = make(combat({ attack: 'kic' }));
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['kic giant rat']);

    // The plain attack goes on the refusal itself: nothing is fighting, and the rat swings.
    auto.onBlock(block('attack-refused', { skill: 'kicking' }));
    drain();
    expect(sent).toEqual(['kic giant rat', 'a giant rat']);
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('kobold thief', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['kic giant rat', 'a giant rat', 'a kobold thief']);
    expect(notices).toEqual([t('automation.combat.attackStandsIn', { verb: 'kick', plain: 'a' })]);
  });

  /* Todo 47: a blank attack is the one chosen per monster; a blank opener is none (2026-11-12). */
  it('fights with the chosen attack after a typed opener, and the plain one where the chosen is refused', () => {
    const asked: string[] = [];
    const auto = new AutoCombat(combat({ attack: '', opener: 'ju' }), true, queue, {
      notice: (m) => notices.push(m),
      attackWord: (target) => {
        asked.push(target);
        return 'pu';
      },
      onTheGround: () => down,
      combatOn: () => true,
      realmSpeed: () => speed
    });
    const rat = state({
      room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] }
    });
    auto.onCharacter(rat);
    drain();
    expect(sent).toEqual(['ju giant rat']);
    // A blank opener: the chosen attack opens, and its refusal is the attack's.
    auto.configure(combat({ attack: '', opener: '' }), true);
    auto.reset();
    auto.onCharacter(rat);
    drain();
    expect(sent).toEqual(['ju giant rat', 'pu giant rat']);
    expect(asked).toContain('giant rat');
    auto.onBlock(block('attack-refused', { skill: 'punching' }));
    drain();
    expect(sent).toEqual(['ju giant rat', 'pu giant rat', 'a giant rat']);
    expect(kinds).toEqual(['opener', 'attack-target', 'attack-target']);
    expect(notices).toEqual([t('automation.combat.attackStandsIn', { verb: 'punch', plain: 'a' })]);
  });

  it('attacks with the plain attack when the attack is blank and nothing chooses one', () => {
    const auto = make(combat({ attack: '' }));
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /* The wait for an attack's answer is a bound on an attack nobody answered,
     at the realm's speed: orohost runs five rounds to the server's one. */
  it('sends an unanswered attack again after the wait at the realm speed, not before', () => {
    const rat = state({
      room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] }
    });
    speed = 5;
    const auto = make(combat());
    auto.onCharacter(rat);
    drain();
    vi.advanceTimersByTime(400);
    auto.onCharacter(rat);
    expect(sent).toEqual(['a giant rat']);
    vi.advanceTimersByTime(200);
    auto.onCharacter(rat);
    expect(sent).toEqual(['a giant rat', 'a giant rat']);
  });

  it("waits the whole 4 s where the realm runs at the server's speed (the control)", () => {
    const rat = state({
      room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] }
    });
    const auto = make(combat());
    auto.onCharacter(rat);
    drain();
    vi.advanceTimersByTime(600);
    auto.onCharacter(rat);
    expect(sent).toEqual(['a giant rat']);
  });

  /* An answer that rules nothing out leaves the same attack next in the
     chain: it is not sent straight back, only once the wait has run. */
  it('does not send straight back an attack the answer changed nothing about', () => {
    const rat = state({
      room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] }
    });
    const auto = make(combat());
    auto.onCharacter(rat);
    drain();
    auto.onBlock(block('spell-ineffective'));
    drain();
    expect(sent).toEqual(['a giant rat']);
    vi.advanceTimersByTime(4000);
    auto.onCharacter(rat);
    expect(sent).toEqual(['a giant rat', 'a giant rat']);
  });

  it('says a refused opener is dropped, after the attack was refused too', () => {
    const auto = make(combat({ attack: 'kic', opener: 'ju' }));
    auto.onBlock(block('attack-refused', { skill: 'kicking' }));
    auto.onBlock(block('attack-refused', { skill: 'jumpkicking' }));
    expect(notices).toEqual([
      t('automation.combat.attackStandsIn', { verb: 'kick', plain: 'a' }),
      t('automation.combat.verbRefused', { verb: 'jumpkick' })
    ]);
  });

  /* The config says `bs`; the realm says `backstab`. Same verb. */
  it('recognises the verb through the realm’s abbreviations', () => {
    const auto = make(combat({ opener: 'bs' }));
    auto.onBlock(block('attack-refused', { skill: 'backstab' }));
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /*
   * And the backstab refusal is about the **weapon**, not the character:
   * `AttackCommand.cs:115` reads `WeaponSlot.EquippedItem.CanBackstab` where
   * every other arm of that switch reads `GetAbility`.
   *
   * Reported 2026-09-11 out of the player's own log — `bs du` holding a golden
   * pike answered `You may not backstab with this weapon!`, the pike was
   * swapped for an ice crystal falchion that backstabs perfectly well, and
   * every fight for the rest of the session opened with plain `attack`.
   */
  describe('a refusal the realm blamed on the weapon', () => {
    const holding = (weapon: string, room?: CharacterState['room']): CharacterState =>
      state({
        ...(room === undefined ? {} : { room }),
        inventory: {
          ...EMPTY_CHARACTER.inventory,
          items: [
            {
              name: weapon,
              source: 'wire',
              slot: WEAPON_HAND,
              equipped: true,
              charges: null
            }
          ]
        }
      });
    const rat = { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] };

    it('comes back the moment the hand holds something else', () => {
      const auto = make(combat({ opener: 'bs' }));
      auto.onCharacter(holding('golden pike'));
      auto.onBlock(block('attack-refused', { skill: 'backstab', weapon: 'this weapon' }));

      // Still the pike, so still refused.
      auto.onCharacter(holding('golden pike', rat));
      drain();
      expect(sent).toEqual(['a giant rat']);

      // `You are now holding ice crystal falchion.`, and the first fight ends
      // so the opener is available again.
      auto.onCharacter({ ...holding('ice crystal falchion', rat), inCombat: true });
      auto.onCharacter(
        holding('ice crystal falchion', {
          ...EMPTY_CHARACTER.room,
          occupants: [mob('kobold thief', 'hostile')]
        })
      );
      drain();
      expect(sent).toEqual(['a giant rat', 'bs kobold thief']);
      expect(
        notices.filter((n) => n === t('automation.combat.verbBack', { verb: 'bs' }))
      ).toHaveLength(1);
    });

    /*
     * A refusal taken before any listing named the weapon is still a weapon's
     * refusal, not the character's — collapsing the two made it permanent.
     */
    it('is released by the first listing that names a weapon', () => {
      const auto = make(combat({ opener: 'bs' }));
      auto.onBlock(block('attack-refused', { skill: 'backstab', weapon: 'this weapon' }));
      auto.onCharacter(holding('ice crystal falchion', rat));
      drain();
      expect(sent).toEqual(['bs giant rat']);
    });

    /*
     * What the backstab gear set asks (todo 02): a weapon's refusal is what the
     * set exists to change, so it still answers yes; the character's does not.
     */
    it('still opens with a backstab after the weapon was refused, not the character', () => {
      const falchion = ['ice crystal falchion'];
      expect(make(combat({ opener: 'ju' })).opensWithBackstab(falchion)).toBe(false);
      expect(make(combat({ opener: 'bs' }), false).opensWithBackstab(falchion)).toBe(false);
      const weapon = make(combat({ opener: 'bs' }));
      expect(weapon.opensWithBackstab(falchion)).toBe(true);
      weapon.onCharacter(holding('golden pike'));
      weapon.onBlock(block('attack-refused', { skill: 'backstab', weapon: 'this weapon' }));
      expect(weapon.opensWithBackstab(falchion)).toBe(true);
      // The set's own weapon refused: kept after the hand changes, or every
      // fight would wear it to be refused again.
      expect(weapon.opensWithBackstab(['golden pike'])).toBe(false);
      weapon.onCharacter(holding('ice crystal falchion'));
      expect(weapon.opensWithBackstab(['golden pike'])).toBe(false);

      const character = make(combat({ opener: 'bs' }));
      character.onBlock(block('attack-refused', { skill: 'backstab' }));
      expect(character.opensWithBackstab(falchion)).toBe(false);
      const mage = make(combat({ opener: 'bs' }), true, undefined, undefined, () => false);
      expect(mage.opensWithBackstab(falchion)).toBe(false);
    });

    /* And a class refusal is not released by a weapon change. */
    it('does not release a refusal the realm blamed on the character', () => {
      const auto = make(combat({ opener: 'bash' }));
      auto.onBlock(block('attack-refused', { skill: 'bashing' }));
      auto.onCharacter(holding('ice crystal falchion', rat));
      drain();
      expect(sent).toEqual(['a giant rat']);
    });
  });
});

/*
 * The attack is landing and doing nothing, and what to do about it is a
 * judgement with a character on the end of it. It is ranked on the Alerts card
 * and deliberately not echoed into the terminal — the server has already said
 * the words, in the room, in full.
 */
describe('what is said out loud, and what is not', () => {
  /*
   * The server has already said the words, in the room, in full. A client that
   * repeated them with a frame around them would be the mistake
   * `command-not-understood` already taught.
   */
  it('does not repeat a weapon-has-no-effect line into the terminal', () => {
    const auto = make(combat());
    auto.onBlock(block('attack-ineffective', { weapon: 'weapon', target: 'golem' }));
    expect(notices).toEqual([]);
  });

  /*
   * Nor an attack. The arbiter already puts every command it sends into the
   * terminal and the trace records the reason, so a notice per swing would be a
   * console full of them over a grind. An escape is announced because it is rare,
   * has a cooldown and moves the character.
   */
  it('does not announce every swing', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
    expect(notices).toEqual([]);
  });
});

describe('what survives what', () => {
  const fighting = () =>
    state({
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
    });

  /* Within a session it is a fact about the class, so it holds across fights. */
  it('keeps a refusal across a fight ending', () => {
    const auto = make(combat({ opener: 'bash' }));
    auto.onCharacter(fighting());
    auto.onBlock(block('attack-refused', { skill: 'bashing' }));

    // The fight ends and another starts.
    auto.onCharacter(state());
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
    expect(
      notices.filter((n) => n === t('automation.combat.verbRefused', { verb: 'bash' }))
    ).toHaveLength(1);
  });

  /*
   * A new connection forgets it, and the asymmetry is the argument: a session
   * can be pointed at a different character, and forgetting costs one refusal
   * announced in the room and corrects itself, while remembering wrongly leaves
   * a verb silently never sent with nothing on screen to say why.
   */
  it('forgets a refusal on a new connection', () => {
    const auto = make(combat({ opener: 'bash' }));
    auto.onBlock(block('attack-refused', { skill: 'bashing' }));
    auto.reset();

    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['bash giant rat']);
  });
});

/*
 * The one spell that is not a rule.
 *
 * `automation.rules` covers "cast this when that" and covers it better; what a
 * guard cannot express is *when* — the mid-round tick, ~100 ms after the last
 * swing, which is what decides whether the spell lands inside the round or
 * after it. That window belongs to this module, so the attack spell does too.
 */
describe('casting in a fight', () => {
  const fighting = () =>
    state({
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' },
      vitals: { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' }
    });

  /*
   * *Auto Choose Best Spell* (todo 09): the round spell is derived from the
   * book and the realm's figures. The reviewer's example — a lightning-
   * resisting monster — never sees the bolt.
   */
  it('derives the round spell from the book, skipping what the target resists, and says so once', () => {
    const realm = (name: string) =>
      (
        ({
          'lightning bolt': {
            id: 8,
            name: 'lightning bolt',
            short: 'lbol',
            level: 8,
            mana: 3,
            targets: 8,
            power: [40, 60],
            element: 'lightning'
          },
          'fire jet': {
            id: 9,
            name: 'fire jet',
            short: 'fjet',
            level: 6,
            mana: 5,
            targets: 8,
            power: [30, 55],
            element: 'fire'
          }
        }) as Record<string, WorldSpell>
      )[name] ?? null;
    const auto = new AutoCombat(
      combat({ engage: 'none' }),
      true,
      queue,
      { notice: (m) => notices.push(m), onTheGround: () => down, combatOn: () => true },
      { ...DEFAULT_CONFIG.automation.spells, autoChoose: true, minMana: 0 },
      realm
    );
    const target: MobEntity = {
      name: 'mutant',
      rawName: 'mutant',
      source: 'hybrid',
      charmed: false,
      disposition: 'hostile',
      uncertain: false,
      costly: 'never',
      hp: 100,
      abilities: [[66, 100]]
    };
    const fight = state({
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'mutant', targetEntity: target },
      vitals: { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' },
      progress: { ...EMPTY_CHARACTER.progress, level: 10 },
      spellbook: [
        { name: 'lightning bolt', short: 'lbol', level: 8, cost: 3 },
        { name: 'fire jet', short: 'fjet', level: 6, cost: 5 }
      ]
    });
    const choseFireJet = sentence('automation.spells.choseHardest', {
      spell: 'fire jet',
      min: ANY,
      max: ANY,
      expected: ANY,
      perRound: ANY,
      cost: ANY
    });
    auto.onCharacter(fight);
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['fjet mutant']);
    expect(kinds).toEqual(['auto-choose-spell']);
    expect(notices.filter((n) => choseFireJet.test(n))).toHaveLength(1);
    // Said once: the next round repeats the choice and not the sentence.
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(notices.filter((n) => choseFireJet.test(n))).toHaveLength(1);
  });

  /*
   * Todo 54: `TargetHealth.remaining` is a share of the bar. Handed to the
   * choice as hit points, every spell's least roll finished 0.8 of a point,
   * so the cheapest spell won every round of every fight with a known maximum.
   */
  it('chooses against the hit points left, not the share of the bar', () => {
    const realm = (name: string) =>
      (
        ({
          'magic missile': {
            id: 7,
            name: 'magic missile',
            short: 'mmis',
            level: 1,
            mana: 1,
            targets: 8,
            power: [5, 10]
          },
          'fire jet': {
            id: 9,
            name: 'fire jet',
            short: 'fjet',
            level: 6,
            mana: 5,
            targets: 8,
            power: [30, 55],
            element: 'fire'
          }
        }) as Record<string, WorldSpell>
      )[name] ?? null;
    const round = (remaining: number): string[] => {
      sent.length = 0;
      const auto = new AutoCombat(
        combat({ engage: 'none' }),
        true,
        queue,
        { notice: (m) => notices.push(m), onTheGround: () => down, combatOn: () => true },
        { ...DEFAULT_CONFIG.automation.spells, autoChoose: true, minMana: 0 },
        realm
      );
      auto.onCharacter(
        state({
          inCombat: true,
          combat: {
            ...EMPTY_CHARACTER.combat,
            engaged: true,
            target: 'mutant',
            health: {
              name: 'mutant',
              max: 100,
              source: 'realm',
              span: null,
              damage: { mine: 0, others: 0 },
              remaining,
              observed: null,
              sinceLook: null
            }
          },
          vitals: { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' },
          progress: { ...EMPTY_CHARACTER.progress, level: 10 },
          spellbook: [
            { name: 'magic missile', short: 'mmis', level: 1, cost: 1 },
            { name: 'fire jet', short: 'fjet', level: 6, cost: 5 }
          ]
        })
      );
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      return [...sent];
    };
    // 80 left: nothing kills it in one cast, so the hardest hitter.
    expect(round(0.8)).toEqual(['fjet mutant']);
    // 4 left: the cheapest spell whose least roll finishes it (the control).
    expect(round(0.04)).toEqual(['mmis mutant']);
  });

  it('asks for the book once when the choice has none to read', () => {
    let asked = 0;
    const auto = new AutoCombat(
      combat({ engage: 'none' }),
      true,
      queue,
      {
        notice: (m) => notices.push(m),
        needBook: () => (asked += 1),
        onTheGround: () => down,
        combatOn: () => true
      },
      { ...DEFAULT_CONFIG.automation.spells, autoChoose: true, minMana: 0 }
    );
    const fight = state({
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' },
      vitals: { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' },
      spellbook: null
    });
    auto.onCharacter(fight);
    auto.onBlock(block('user-hits'));
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual([]);
    expect(asked).toBe(1);
    expect(notices).toContain(t('automation.spells.noBookYet'));
  });

  it('casts the attack spell on the mid-round tick', () => {
    const auto = make(combat({ engage: 'none' }), true, {
      attack: 'ma',
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0.15,
      healMinMana: 0.15,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      autoChoose: false
    });
    auto.onCharacter(fighting());
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['ma giant rat']);
  });

  /* The refused half of a round on the ground: the cast (`CastCommand`, todo 760). */
  it('casts nothing while the character is on the ground, and casts once up', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 0 }), true, {
      ...DEFAULT_CONFIG.automation.spells,
      attack: 'ma',
      autoChoose: false,
      minMana: 0
    });
    auto.onCharacter(fighting());
    down = true;
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual([]);
    down = false;
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['ma giant rat']);
  });

  it('names what it is casting at, so it cannot fall back to the last target', () => {
    const auto = make(combat({ engage: 'none' }), true, {
      attack: 'ice blade',
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0,
      healMinMana: 0,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      autoChoose: false
    });
    auto.onCharacter(fighting());
    auto.onBlock(block('mob-hits'));
    vi.advanceTimersByTime(200);
    drain();
    // The whole spell name, not a first word: the server matches on a prefix,
    // so `ice` would cast whatever begins with it.
    expect(sent).toEqual(['ice blade giant rat']);
  });

  it('casts nothing when the mana is not there', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 0 }), true, {
      attack: 'ma',
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0.9,
      healMinMana: 0.9,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      autoChoose: false
    });
    auto.onCharacter(fighting());
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual([]);
  });

  /* Unknown is not empty. The same asymmetry every threshold here uses. */
  it('casts when no maximum has arrived to compare against', () => {
    const auto = make(combat({ engage: 'none' }), true, {
      attack: 'ma',
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0.9,
      healMinMana: 0.9,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      autoChoose: false
    });
    auto.onCharacter(
      state({
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
      })
    );
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['ma giant rat']);
  });

  /*
   * A caster that asks for no room re-read used to get no mid-round tick at
   * all — so the spell would never have been sent.
   */
  it('arms the round tick for a caster that re-reads no room', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 0 }), true, {
      attack: 'ma',
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0,
      healMinMana: 0,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      autoChoose: false
    });
    auto.onCharacter(fighting());
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['ma giant rat']);
  });

  it('casts nothing when no spell is configured', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 0 }));
    auto.onCharacter(fighting());
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * The room spell — MegaMUD's MultAttack. Chosen over the single-target
   * spell when the fight is crowded enough, cast bare because that is how the
   * wire shows an area cast (`pclo` → `You cast poison cloud on the room!`,
   * captures/131), and holding its own mana floor above the ordinary one.
   */
  describe('the crowd spell', () => {
    const spells = (over: Partial<SpellsConfig> = {}): SpellsConfig => ({
      attack: 'ma',
      areaAttack: 'poison cloud',
      areaMinMobs: 3,
      areaMinMana: 0.35,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0.15,
      healMinMana: 0.15,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      autoChoose: false,
      ...over
    });
    const crowded = (mobCount: number, mana = 40) =>
      state({
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' },
        vitals: { ...EMPTY_CHARACTER.vitals, mana, manaMax: 100, manaType: 'MA' },
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: Array.from({ length: mobCount }, (_, i) =>
            mob(i === 0 ? 'giant rat' : `giant rat ${i}`, 'hostile')
          )
        }
      });

    it('casts the single-target spell when the room is not crowded', () => {
      const auto = make(combat({ engage: 'none' }), true, spells());
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
    });

    /* MegaMUD's FailoverSpellAttacks: the server says the round spell has no
       effect on this target, so the fallback stands in for the rest of the
       fight rather than the same immune spell being paid for every round. */
    /* These run several rounds, so the room re-read `refreshRounds` sends on
       the third is switched off: what is under test is what a round *casts*. */
    const rounds = () => combat({ engage: 'none', refreshRounds: 0 });

    it('casts the fallback once the round spell is refused as having no effect', () => {
      const auto = make(rounds(), true, spells({ attackFallback: 'mmis' }));
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
      auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat', 'mmis giant rat']);
      expect(notices).toContain(
        t('automation.combat.spellIneffective', { spell: 'ma', fallback: 'mmis' })
      );
    });

    /* The server goes on casting a spell with no effect for as long as it is
       the character's attack, so with no fallback the round changes to the
       attack verb — once, and said once. */
    it('hands the fight to the attack verb with no fallback, and says so once', () => {
      const auto = make(rounds(), true, spells());
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
      auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat', 'a giant rat']);
      expect(
        notices.filter(
          (line) => line === t('automation.combat.spellIneffectiveNoFallback', { spell: 'ma' })
        )
      ).toHaveLength(1);
    });

    /* `Your spell has no effect on` ends the character's attack with no
       `*Combat Off*` (`BreakCombat(false)`), and the tracker ends the fight on
       it. The rat is still swinging, so it is hit back on the state that line
       makes: Rayzor stood a round at 6 hit points waiting for the next tick. */
    it('hits the monster back on the fight the no-effect line ended, not a round later', () => {
      const auto = make(rounds(), true, spells());
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
      auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
      drain();
      expect(sent).toEqual(['ma giant rat']);
      auto.onCharacter({ ...crowded(1), inCombat: false, combat: EMPTY_CHARACTER.combat });
      drain();
      expect(sent).toEqual(['ma giant rat', 'a giant rat']);
    });

    /* A spell the realm could not keep is ruled out by this fight's book
       alone, so the break must not empty it, or the rat is hit back with it. */
    it('keeps the book the no-effect line wrote when it hits back', () => {
      const auto = make(rounds(), true, spells({ attackFallback: 'mmis' }));
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
      auto.onCharacter({ ...crowded(1), inCombat: false, combat: EMPTY_CHARACTER.combat });
      drain();
      expect(sent).toEqual(['ma giant rat', 'mmis giant rat']);
    });

    /* MegaMUD's MaxCastCnt, counted on the server's own repeats: a fizzle is
       not a cast and needs nothing sent, since the server casts again next
       round by itself (todo 816); the cap spent, the round changes to `a`. */
    it('stops casting after the configured casts per target', () => {
      const auto = make(rounds(), true, spells({ attackCasts: 1 }));
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('combat-status', { status: 'Engaged' }));
      auto.onBlock(block('spell-failed'));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
      auto.onBlock(block('spell-cast', { caster: 'You', spell: 'ma', target: 'giant rat' }));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat', 'a giant rat']);
    });

    /* A heal confirmed in the same window is a different spell and spends
       nothing of the round spell's count. */
    it('counts only the spell it proposed', () => {
      const auto = make(rounds(), true, spells({ attackCasts: 1 }));
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('spell-cast', { caster: 'You', spell: 'minor healing' }));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
    });

    /* The fight over — an Off that answers no attack — the next monster's
       fight is its own, with the whole cap to spend. */
    it('starts the count again on a new target', () => {
      const auto = make(rounds(), true, spells({ attackCasts: 1 }));
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('spell-cast', { caster: 'You', spell: 'ma', target: 'giant rat' }));
      auto.onBlock(block('combat-status', { status: 'Off' }), null);
      const next = crowded(1);
      auto.onCharacter({ ...next, combat: { ...next.combat, target: 'kobold thief' } });
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat', 'ma kobold thief']);
    });

    it('casts the crowd spell bare at the threshold', () => {
      const auto = make(combat({ engage: 'none' }), true, spells());
      auto.onCharacter(crowded(3));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['poison cloud']);
    });

    it('falls back to the single-target spell under the crowd floor', () => {
      // 20% mana: under the crowd floor (35%), above the ordinary one (15%).
      const auto = make(combat({ engage: 'none' }), true, spells());
      auto.onCharacter(crowded(3, 20));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
    });

    /* Unknown is not empty — the same asymmetry the single spell keeps. */
    it('casts the crowd spell when no maximum has arrived', () => {
      const auto = make(combat({ engage: 'none' }), true, spells());
      const noMana = crowded(3);
      auto.onCharacter({
        ...noMana,
        vitals: { ...noMana.vitals, mana: null, manaMax: null }
      });
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['poison cloud']);
    });

    /* A shopkeeper is not a reason to gas the room: the crowd is threats,
       never bare mobs. */
    it('does not count a passive bystander toward the crowd', () => {
      const auto = make(combat({ engage: 'none' }), true, spells());
      const room = crowded(1);
      auto.onCharacter({
        ...room,
        room: {
          ...room.room,
          occupants: [
            ...room.room.occupants,
            mob('shopkeeper', 'passive'),
            mob('guard dog', 'passive')
          ]
        }
      });
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
    });

    /*
     * The ten evil points are a cost to the character and no setting spends
     * them unasked — the refusal `choose` makes one monster at a time, made
     * for the whole room, because a room spell hits everything standing in it.
     */
    it('refuses the crowd spell while a good monster stands in the room', () => {
      const auto = make(combat({ engage: 'none' }), true, spells());
      const room = crowded(3);
      auto.onCharacter({
        ...room,
        room: {
          ...room.room,
          occupants: [...room.room.occupants, mob('white knight', 'passive', { costly: 'always' })]
        }
      });
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
    });
  });
});

/*
 * Todo 816: an attack spell opens the fight in place of `a`, and the server
 * casts it every round from then on — GreaterMUD wire, vaelor2 2026-09-01:
 * `harm k`, `*Combat Off*`, `*Combat Engaged*`, then `You cast harm at tall
 * kobold thief for 15 damage!` twice in the next round, nothing typed.
 */
describe('an attack spell opens the fight', () => {
  const caster = (over: Partial<SpellsConfig> = {}): SpellsConfig => ({
    ...DEFAULT_CONFIG.automation.spells,
    attack: 'harm',
    autoChoose: false,
    minMana: 0,
    ...over
  });
  const fights = (over: Partial<CombatConfig> = {}) => combat({ refreshRounds: 0, ...over });
  const room = { ...EMPTY_CHARACTER.room, occupants: [mob('tall kobold thief', 'hostile')] };
  const vitals = (mana: number) => ({
    ...EMPTY_CHARACTER.vitals,
    mana,
    manaMax: 100,
    manaType: 'MA' as const
  });
  const standing = (mana = 40) => state({ room, vitals: vitals(mana) });
  const fighting = (mana = 40) =>
    state({
      room,
      vitals: vitals(mana),
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'tall kobold thief' }
    });
  /** One of the server's own casts, as the wire prints it: a blow. */
  const repeat = (auto: AutoCombat, spell = 'harm') =>
    auto.onBlock(
      block('user-hits', {
        attacker: 'You',
        line: `cast ${spell} at tall kobold thief`,
        damage: '15'
      })
    );
  const round = () => {
    vi.advanceTimersByTime(200);
    drain();
  };
  /** The engagement the opener's cast is answered with, and the state it leaves. */
  const engaged = (auto: AutoCombat, mana = 40) => {
    auto.onBlock(block('combat-status', { status: 'Engaged' }));
    auto.onCharacter(fighting(mana));
  };

  it('casts at the monster instead of attacking it', () => {
    const auto = make(fights(), true, caster());
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['harm tall kobold thief']);
  });

  /* `Your spell has no effect on` answers the opening cast before any
     engagement (`BreakCombat(false)`), so nothing is fighting, and the engage
     cooldown the cast armed held the attack back until the monster swung:
     five seconds a slime on paramud (Rayzor, 2026-10-06). The engagement
     that followed then cast the same spell again. */
  it('opens again with the attack verb on the no-effect line itself', () => {
    const auto = make(fights(), true, caster());
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['harm tall kobold thief']);
    auto.onBlock(block('spell-ineffective', { target: 'tall kobold thief' }));
    drain();
    expect(sent).toEqual(['harm tall kobold thief', 'a tall kobold thief']);
    engaged(auto);
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual(['harm tall kobold thief', 'a tall kobold thief']);
  });

  it('leaves the opening to the player when the cast that had no effect was theirs', () => {
    const auto = make(fights(), true, caster());
    auto.onCharacter({
      ...standing(),
      spellbook: [{ name: 'harm', short: 'harm', level: 1, cost: 1 }]
    });
    drain();
    auto.noteUserCommand('harm tall kobold thief');
    auto.onBlock(block('spell-ineffective', { target: 'tall kobold thief' }));
    drain();
    expect(sent).toEqual(['harm tall kobold thief']);
  });

  it('sends nothing more while the server repeats the spell', () => {
    const auto = make(fights(), true, caster());
    auto.onCharacter(standing());
    drain();
    engaged(auto);
    for (let i = 0; i < 3; i += 1) {
      repeat(auto);
      round();
    }
    expect(sent).toEqual(['harm tall kobold thief']);
  });

  it("counts the server's repeats toward the cap, then changes to the attack verb once", () => {
    const auto = make(fights(), true, caster({ attackCasts: 2 }));
    auto.onCharacter(standing());
    drain();
    engaged(auto);
    repeat(auto);
    round();
    expect(sent).toEqual(['harm tall kobold thief']);
    repeat(auto);
    round();
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual(['harm tall kobold thief', 'a tall kobold thief']);
  });

  /* A cast into a fight answers `*Combat Off*` and `*Combat Engaged*`: the
     Off is its own, so neither the count nor the engage cooldown goes. */
  it('keeps the count and the cooldown through its own re-engagement', () => {
    const auto = make(fights(), true, caster({ attackCasts: 2 }));
    auto.onCharacter(standing());
    drain();
    engaged(auto);
    repeat(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'harm tall kobold thief');
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['harm tall kobold thief']);
    engaged(auto);
    repeat(auto);
    round();
    expect(sent).toEqual(['harm tall kobold thief', 'a tall kobold thief']);
  });

  /* `DoMagicRound` casts nothing a round the pool cannot pay for, and the
     character would stand in the fight doing nothing. */
  it('changes to the attack verb when the mana floor is reached', () => {
    const auto = make(fights(), true, caster({ minMana: 0.3 }));
    auto.onCharacter(standing(60));
    drain();
    engaged(auto, 20);
    repeat(auto);
    round();
    expect(sent).toEqual(['harm tall kobold thief', 'a tall kobold thief']);
    expect(kinds).toEqual(['spell-opener', 'round-change']);
  });

  it('opens with the class opener, and the round changes to the spell', () => {
    const auto = make(fights({ opener: 'bs' }), true, caster());
    auto.onCharacter(standing());
    drain();
    auto.onCharacter(fighting());
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual(['bs tall kobold thief', 'harm tall kobold thief']);
    expect(kinds).toEqual(['opener', 'attack-spell']);
  });

  it('does not backstab a monster its row says not to', () => {
    const rules = [{ mob: 'tall kobold thief', treat: 'default' as const, noBackstab: true }];
    const auto = make(fights({ opener: 'bs', mobRules: rules }));
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['a tall kobold thief']);
  });

  it('fights a monster with the spell its row names, at most as often as it says', () => {
    const rules = [
      { mob: 'tall kobold thief', treat: 'default' as const, cast: { spell: 'mmis', times: 1 } }
    ];
    const auto = make(fights({ mobRules: rules }), true, caster());
    auto.onCharacter(standing());
    drain();
    auto.onCharacter(fighting());
    repeat(auto, 'mmis');
    round();
    expect(sent).toEqual(['mmis tall kobold thief', 'harm tall kobold thief']);
  });

  /* The room spell opens only a room crowded enough for it (the crowded case is Cretin's, below). */
  it('opens a room too small for the room spell with the attack', () => {
    const auto = make(
      fights(),
      true,
      caster({ attack: '', areaAttack: 'pclo', areaMinMobs: 2, areaMinMana: 0 })
    );
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['a tall kobold thief']);
  });

  /*
   * Cretin at the bats (OCI, 2026-11-30): flash, the precast, ended the
   * fight, the hit back was a sunbolt, and the fireball waited; then a fresh
   * fight at four bats opened on a sunbolt. A precast is off the round, so
   * the room spell goes right behind it, a crowded room opens on both, and a
   * fight a cast broke is hit back with the round's own spell.
   */
  describe('the room spell behind its precast, and after a break', () => {
    const bats = ['vampire bat', 'angry vampire bat', 'fat vampire bat'];
    const cave = (count: number) => ({
      ...EMPTY_CHARACTER.room,
      occupants: bats.slice(0, count).map((name) => mob(name, 'hostile'))
    });
    const mage = (areaPrecast: string) =>
      caster({ attack: 'sbol', areaAttack: 'fbal', areaPrecast, areaMinMobs: 3, areaMinMana: 0 });
    const inCave = (target: string | null, count = 3, inCombat = target !== null) =>
      state({
        room: cave(count),
        vitals: vitals(80),
        inCombat,
        combat: {
          ...EMPTY_CHARACTER.combat,
          engaged: inCombat,
          target,
          attackers: bats.slice(0, count)
        }
      });
    /** The fight opened on `count` bats: what went out. */
    const opened = (areaPrecast: string, count = 3): AutoCombat => {
      const auto = make(fights(), true, mage(areaPrecast));
      auto.onCharacter(state({ room: cave(count), vitals: vitals(80) }));
      drain();
      return auto;
    };
    /** Flash and fireball opened the fight, flash's Off and confirmation read, no engagement yet. */
    const flashed = (): AutoCombat => {
      const auto = opened('flas');
      auto.onBlock(block('combat-status', { status: 'Off' }), 'flas');
      auto.onBlock(block('spell-cast', { caster: 'You', spell: 'flas' }));
      auto.onCharacter(inCave(null));
      drain();
      expect(sent).toEqual(['flas', 'fbal']);
      return auto;
    };

    it('opens a crowded room on the precast, the room spell right behind it', () => {
      opened('flas');
      expect(sent).toEqual(['flas', 'fbal']);
    });

    it('opens on a lone monster with the single-target spell (the control)', () => {
      opened('flas', 1);
      expect(sent).toEqual(['sbol vampire bat']);
    });

    it('casts both the round a third monster comes in', () => {
      const auto = opened('flas', 2);
      expect(sent).toEqual(['sbol vampire bat']);
      auto.onBlock(block('combat-status', { status: 'Engaged' }));
      auto.onCharacter(inCave('vampire bat', 3));
      auto.onBlock(block('user-hits'));
      round();
      expect(sent).toEqual(['sbol vampire bat', 'flas', 'fbal']);
    });

    it('hits nothing back after the precast’s Off, since the room spell is on its way', () => {
      const auto = flashed();
      // The room spell's engagement names nobody; the fight goes on with it.
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      auto.onBlock(block('mob-hits'));
      round();
      expect(sent).toEqual(['flas', 'fbal']);
    });

    it('hits the fight back once the room spell’s wait runs out unanswered', () => {
      const auto = flashed();
      vi.advanceTimersByTime(tuning().combat.engageCooldownMs + 1);
      auto.onCharacter(inCave(null));
      drain();
      expect(sent).toEqual(['flas', 'fbal', 'fbal']);
    });

    it('changes to the single-target spell once the crowd is too small for the room spell', () => {
      const auto = flashed();
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      auto.onBlock(block('mob-hits'));
      round();
      // The control: three bats keep the fireball.
      expect(sent).toEqual(['flas', 'fbal']);
      auto.onCharacter(inCave(null, 2, true));
      auto.onBlock(block('mob-hits'));
      round();
      expect(sent).toEqual(['flas', 'fbal', 'sbol vampire bat']);
    });

    it('hits a fight a cast broke back with the room spell', () => {
      const auto = opened('');
      expect(sent).toEqual(['fbal']);
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      auto.onBlock(block('combat-status', { status: 'Off' }), 'blur');
      auto.onCharacter(inCave(null));
      drain();
      expect(sent).toEqual(['fbal', 'fbal']);
    });

    it('hits a lone monster back with the single-target spell (the control)', () => {
      const auto = opened('', 1);
      auto.onBlock(block('combat-status', { status: 'Engaged' }));
      auto.onCharacter(inCave('vampire bat', 1));
      auto.onBlock(block('combat-status', { status: 'Off' }), 'blur');
      auto.onCharacter(inCave(null, 1));
      drain();
      expect(sent).toEqual(['sbol vampire bat', 'sbol vampire bat']);
    });
  });

  /*
   * Todo 828: a MajorMUD server goes on casting the room spell into an empty
   * room, and MegaMUD breaks it there only. A change of attack waiting when
   * the last monster goes would be sent at nothing, so the break replaces it.
   */
  describe('the room spell once the room is empty', () => {
    const emptied = (family: RealmFamily): AutoCombat => {
      const auto = make(
        fights(),
        true,
        caster({ attack: '', areaAttack: 'pclo', areaMinMobs: 1, areaMinMana: 0 }),
        () => ({ combat: null, magery: null, crits: 0, family })
      );
      auto.onCharacter(standing());
      drain();
      engaged(auto);
      auto.onBlock(block('user-hits'));
      round();
      expect(sent).toEqual(['pclo']);
      // A round's change of attack, held behind a half-typed line.
      queue.noteTyping(true);
      queue.enqueue({
        command: 'a tall kobold thief',
        priority: 'combat',
        coalesceKey: 'round-attack',
        reason: 'waiting'
      });
      auto.onCharacter(state({ ...fighting(), room: { ...room, occupants: [] } }));
      queue.noteTyping(false);
      drain();
      return auto;
    };

    it('breaks it on a MajorMUD realm, in place of the waiting attack', () => {
      emptied('majormud');
      expect(sent).toEqual(['pclo', 'break']);
    });

    it('leaves it to a GreaterMUD server, which breaks it itself (the control)', () => {
      emptied('greatermud');
      expect(sent).toEqual(['pclo', 'a tall kobold thief']);
    });
  });

  /* The player's spell is theirs: with nothing configured, a round must not
     put the character back on melee (816 review). */
  it("leaves the player's own spell alone with none configured", () => {
    const auto = make(fights(), true, caster({ attack: '' }));
    const book = [{ name: 'harm', short: 'harm', level: 1, cost: 1 }];
    auto.onCharacter({ ...fighting(), spellbook: book });
    auto.noteUserCommand('harm tall');
    auto.onBlock(block('user-hits'));
    round();
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual([]);
  });

  /*
   * An instant spell breaks the fight it is cast into and engages nothing
   * (`Player.cs:6044-6049`), so its Off is no re-engagement: the monster is
   * owed its attack back at once (todo 03). A combat spell's Off is followed
   * by its engagement, which keeps the cooldown (the control).
   */
  describe('a cast whose Off the next line explains', () => {
    const book = [
      { name: 'hold person', short: 'hold', level: 1, cost: 1 },
      { name: 'harm', short: 'harm', level: 1, cost: 1 }
    ];
    const opened = (auto: AutoCombat) => {
      auto.onCharacter({ ...standing(), spellbook: book });
      drain();
      auto.onCharacter({ ...fighting(), spellbook: book });
    };

    it('re-engages at once after an instant spell cast into the fight', () => {
      const auto = make(fights());
      opened(auto);
      auto.onBlock(block('combat-status', { status: 'Off' }), 'hold tall kobold thief');
      auto.onBlock(
        block('spell-cast', { caster: 'You', spell: 'hold person', target: 'tall kobold thief' })
      );
      auto.onCharacter({ ...standing(), spellbook: book });
      drain();
      expect(sent).toEqual(['a tall kobold thief', 'a tall kobold thief']);
    });

    it('keeps the cooldown when the engagement follows', () => {
      const auto = make(fights());
      opened(auto);
      auto.onBlock(block('combat-status', { status: 'Off' }), 'harm tall kobold thief');
      auto.onBlock(block('status-line'));
      auto.onBlock(block('combat-status', { status: 'Engaged' }));
      auto.onCharacter({ ...standing(), spellbook: book });
      drain();
      expect(sent).toEqual(['a tall kobold thief']);
    });
  });

  /* A cast answered by its own result before any engagement is instant: it
     no longer opens a fight, and is cast each round instead. */
  it('learns an instant attack spell from its answer, and stops opening with it', () => {
    const book = [{ name: 'hold person', short: 'hold', level: 1, cost: 1 }];
    const auto = make(fights(), true, caster({ attack: 'hold person' }));
    auto.onCharacter({ ...standing(), spellbook: book });
    drain();
    expect(sent).toEqual(['hold tall kobold thief']);
    auto.onBlock(
      block('spell-cast', { caster: 'You', spell: 'hold person', target: 'tall kobold thief' })
    );
    expect(notices).toContain(t('automation.combat.spellInstant', { spell: 'hold person' }));
    const rat = {
      ...EMPTY_CHARACTER.room,
      name: 'A Lane',
      occupants: [mob('small rat', 'hostile')]
    };
    auto.onCharacter(state({ room: rat, vitals: vitals(40), spellbook: book }));
    drain();
    expect(sent).toEqual(['hold tall kobold thief', 'a small rat']);
    const onRat = state({
      room: rat,
      vitals: vitals(40),
      spellbook: book,
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'small rat' }
    });
    auto.onCharacter(onRat);
    auto.onBlock(block('user-hits'));
    round();
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual([
      'hold tall kobold thief',
      'a small rat',
      'hold small rat',
      'hold small rat'
    ]);
  });

  it('keeps opening with a spell whose engagement answers it', () => {
    const book = [{ name: 'harm', short: 'harm', level: 1, cost: 1 }];
    const auto = make(fights(), true, caster());
    auto.onCharacter({ ...standing(), spellbook: book });
    drain();
    auto.onBlock(block('combat-status', { status: 'Engaged' }));
    repeat(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), null);
    const rat = {
      ...EMPTY_CHARACTER.room,
      name: 'A Lane',
      occupants: [mob('small rat', 'hostile')]
    };
    auto.onCharacter(state({ room: rat, vitals: vitals(40), spellbook: book }));
    drain();
    expect(sent).toEqual(['harm tall kobold thief', 'harm small rat']);
    // No instant verdict of any kind, for any spell: the repeat answers nothing.
    expect(
      notesOf(
        notices,
        'automation.combat.spellInstant',
        'automation.combat.spellInstantUnkept',
        'automation.combat.spellInstantRemembered'
      )
    ).toEqual([]);
  });

  /*
   * The kill's `*Combat Off*` answers the bare prompt, and lands after the
   * next monster's cast went but before its echo (rayzor, paramud,
   * 2026-10-14). That cast is the next fight's: forgotten, it was sent again
   * and the server's own repeat read as its answer, marking it instant.
   */
  it('keeps a cast sent ahead of the last fight’s Off, and never sends it twice', () => {
    const book = [{ name: 'harm', short: 'harm', level: 1, cost: 1 }];
    const auto = make(fights(), true, caster());
    auto.onCharacter({ ...standing(), spellbook: book });
    drain();
    auto.onBlock(block('combat-status', { status: 'Engaged' }), 'harm tall kobold thief');
    repeat(auto);
    const rat = {
      ...EMPTY_CHARACTER.room,
      name: 'A Lane',
      occupants: [mob('small rat', 'hostile')]
    };
    auto.onCharacter(state({ room: rat, vitals: vitals(40), spellbook: book }));
    drain();
    expect(sent).toEqual(['harm tall kobold thief', 'harm small rat']);
    // A bare prompt answers nothing (`tailAfterPrompt`).
    auto.onBlock(block('combat-status', { status: 'Off' }), null);
    auto.onBlock(block('status-line'), null);
    auto.onBlock(block('combat-status', { status: 'Engaged' }), 'harm small rat');
    auto.onCharacter(
      state({
        room: rat,
        vitals: vitals(40),
        spellbook: book,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'small rat' }
      })
    );
    auto.onBlock(block('user-hits', { attacker: 'You', line: 'cast harm at small rat' }));
    round();
    auto.onBlock(block('user-hits', { attacker: 'You', line: 'cast harm at small rat' }));
    round();
    expect(sent).toEqual(['harm tall kobold thief', 'harm small rat']);
    expect(
      notesOf(notices, 'automation.combat.spellInstant', 'automation.combat.spellInstantUnkept')
    ).toEqual([]);
  });

  /*
   * Todo 820: what the wire taught is the realm's, kept in `RealmLore` beside
   * the death sentences, so the one misjudged opening is paid once per realm
   * rather than once per connection. Each `launch` is a fresh store over the
   * same file, as the next start of the client is.
   */
  describe('an instant spell, remembered per realm', () => {
    const book = [
      { name: 'hold person', short: 'hold', level: 1, cost: 1 },
      { name: 'harm', short: 'harm', level: 1, cost: 1 }
    ];
    let dir: string;
    let file: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-instants-'));
      file = path.join(dir, 'mob-lore.json');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const launch = () => new RealmLore({ file, saveDelayMs: 0 });
    /** One connection: a fresh unit opening on the kobold, and what it sent. */
    const connect = (lore: RealmLore, attack: string): { auto: AutoCombat; opened: string[] } => {
      sent = [];
      const auto = make(
        fights(),
        true,
        caster({ attack }),
        undefined,
        undefined,
        lore.forRealm('greatermud', undefined, PLAYED)
      );
      auto.onCharacter({ ...standing(), spellbook: book });
      drain();
      return { auto, opened: [...sent] };
    };
    /** The first connection pays the one opening and learns the spell instant. */
    const learnHold = (): void => {
      const lore = launch();
      const { auto, opened } = connect(lore, 'hold person');
      expect(opened).toEqual(['hold tall kobold thief']);
      auto.onBlock(
        block('spell-cast', { caster: 'You', spell: 'hold person', target: 'tall kobold thief' })
      );
      lore.flush();
    };

    it('opens the next connection with the melee verb, and says why once', () => {
      learnHold();
      notices = [];
      const { auto, opened } = connect(launch(), 'hold person');
      expect(opened).toEqual(['a tall kobold thief']);
      auto.onCharacter({ ...fighting(), spellbook: book });
      auto.onBlock(block('user-hits'));
      round();
      const said = notices.filter((line) => line.includes('hold person'));
      expect(said).toEqual([
        t('automation.combat.spellInstantRemembered', { spell: 'hold person' })
      ]);
    });

    it('still opens with a spell this realm never answered instantly (the control)', () => {
      learnHold();
      expect(connect(launch(), 'harm').opened).toEqual(['harm tall kobold thief']);
    });

    it('is forgotten with the realm lore, when the player deletes the file', () => {
      learnHold();
      expect(fs.existsSync(file)).toBe(true);
      fs.rmSync(file);
      expect(connect(launch(), 'hold person').opened).toEqual(['hold tall kobold thief']);
    });
  });

  /*
   * `Your spell has no effect on <monster>.` is kept for the realm, so the
   * round it costs is paid once per monster rather than once a fight (the
   * user, 2026-10-06, after Rayzor cast harm at every acid slime).
   */
  describe('a spell with no effect, remembered per realm', () => {
    const book = [{ name: 'harm', short: 'harm', level: 1, cost: 1 }];
    const rat = state({
      room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] },
      vitals: vitals(40)
    });
    let dir: string;
    let file: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-no-effect-'));
      file = path.join(dir, 'mob-lore.json');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const launch = () => new RealmLore({ file, saveDelayMs: 0 });
    /** One connection, standing in `room`, and the unit that opened there. */
    const connect = (
      lore: RealmLore,
      room: CharacterState = standing(),
      spellbook = book
    ): AutoCombat => {
      sent = [];
      const auto = make(
        fights(),
        true,
        caster(),
        undefined,
        undefined,
        lore.forRealm('greatermud', undefined, PLAYED)
      );
      auto.onCharacter({ ...room, spellbook });
      drain();
      return auto;
    };
    /** The first connection pays the round: harm, and the server's answer. */
    const learnHarm = (): void => {
      const lore = launch();
      const auto = connect(lore);
      expect(sent).toEqual(['harm tall kobold thief']);
      auto.onBlock(block('spell-ineffective', { target: 'tall kobold thief' }));
      lore.flush();
    };

    it('says the first time that it is kept', () => {
      learnHarm();
      expect(notices).toContain(
        t('automation.combat.spellNoEffectKept', { spell: 'harm', target: 'tall kobold thief' })
      );
    });

    it('opens the next connection with the attack verb, and says why', () => {
      learnHarm();
      notices = [];
      connect(launch());
      expect(sent).toEqual(['a tall kobold thief']);
      expect(notices).toContain(
        t('automation.combat.spellNoEffectHeard', { spell: 'harm', target: 'tall kobold thief' })
      );
    });

    /* `Your spell has no effect against this monster!` is a guard that moved
       in to protect the target (`Player.cs:6195`): nothing about the target. */
    it('keeps nothing from the sentence that names no monster', () => {
      const lore = launch();
      const auto = connect(lore);
      auto.onCharacter({ ...fighting(), spellbook: book });
      auto.onBlock(block('spell-ineffective'));
      lore.flush();
      connect(launch());
      expect(sent).toEqual(['harm tall kobold thief']);
    });

    it('still casts it at another monster (the control)', () => {
      learnHarm();
      connect(launch(), rat);
      expect(sent).toEqual(['harm giant rat']);
    });

    it("casts it again once the player's own cast lands, and says so", () => {
      learnHarm();
      const lore = launch();
      const auto = connect(lore);
      auto.noteUserCommand('harm tall kobold thief');
      auto.onBlock(
        block('user-hits', {
          attacker: 'You',
          line: 'cast harm at tall kobold thief',
          target: 'tall kobold thief',
          damage: '9'
        })
      );
      expect(notices).toContain(
        t('automation.combat.spellNoEffectForgotten', {
          spell: 'harm',
          target: 'tall kobold thief'
        })
      );
      lore.flush();
      connect(launch());
      expect(sent).toEqual(['harm tall kobold thief']);
    });

    /*
     * Todo 131, capture 2026-10-14_20-41-09_rayzor t=634508-635572: the
     * player's `turn grave` typed a room early, the room listed the monster,
     * and the line that answered the turn was blamed on the client's harm.
     */
    const turnBook = [...book, { name: 'turn undead', short: 'turn', level: 1, cost: 2 }];
    const kept = (lore: RealmLore): boolean =>
      lore.forRealm('greatermud', undefined, PLAYED).hasNoEffect('harm', 'tall kobold thief');

    it("sends nothing over the player's cast typed a room early, and blames it on nothing of its own", () => {
      const lore = launch();
      sent = [];
      const auto = make(
        fights(),
        true,
        caster(),
        undefined,
        undefined,
        lore.forRealm('greatermud', undefined, PLAYED)
      );
      auto.onCharacter({ ...state({ vitals: vitals(40) }), spellbook: turnBook });
      auto.noteUserCommand('turn tall');
      auto.onCharacter({ ...standing(), spellbook: turnBook });
      drain();
      expect(sent).toEqual([]);
      expect(refusals()).toContain(
        `tall kobold thief — ${t('automation.combat.refusedPlayerCast', { spell: 'turn' })}`
      );
      auto.onBlock(block('spell-ineffective', { target: 'tall kobold thief' }));
      expect(kept(lore)).toBe(false);
      // Answered, the fight opens with harm, not the attack verb.
      auto.onCharacter({ ...standing(), spellbook: turnBook });
      drain();
      expect(sent).toEqual(['harm tall kobold thief']);
    });

    it("opens once the player's cast fizzles", () => {
      const lore = launch();
      sent = [];
      const auto = make(
        fights(),
        true,
        caster(),
        undefined,
        undefined,
        lore.forRealm('greatermud', undefined, PLAYED)
      );
      auto.onCharacter({ ...state({ vitals: vitals(40) }), spellbook: turnBook });
      auto.noteUserCommand('turn tall');
      auto.onCharacter({ ...standing(), spellbook: turnBook });
      drain();
      expect(sent).toEqual([]);
      auto.onBlock(block('spell-failed', { spell: 'turn undead' }));
      auto.onCharacter({ ...standing(), spellbook: turnBook });
      drain();
      expect(sent).toEqual(['harm tall kobold thief']);
    });

    it('keeps neither spell when both were waiting for the answer, and says so', () => {
      const lore = launch();
      const auto = connect(lore, standing(), turnBook);
      expect(sent).toEqual(['harm tall kobold thief']);
      auto.noteUserCommand('turn tall');
      auto.onBlock(block('spell-ineffective', { target: 'tall kobold thief' }));
      expect(notices).toContain(
        t('automation.combat.spellNoEffectEither', { spells: 'harm and turn' })
      );
      expect(notices).not.toContain(
        t('automation.combat.spellNoEffectKept', { spell: 'harm', target: 'tall kobold thief' })
      );
      lore.flush();
      expect(kept(launch())).toBe(false);
      // Positive control: a lone harm answered the same way is kept (`learnHarm`).
      learnHarm();
      expect(kept(launch())).toBe(true);
    });

    it("forgets a kept refusal when any cast of the spell lands, the player's unrecorded", () => {
      learnHarm();
      const lore = launch();
      const auto = connect(lore);
      expect(sent).toEqual(['a tall kobold thief']);
      auto.onBlock(
        block('user-hits', {
          attacker: 'You',
          line: 'cast harm at tall kobold thief',
          target: 'tall kobold thief',
          damage: '21'
        })
      );
      expect(notices).toContain(
        t('automation.combat.spellNoEffectForgotten', {
          spell: 'harm',
          target: 'tall kobold thief'
        })
      );
      expect(kept(lore)).toBe(false);
    });
  });

  it('takes a spell the player cast as what the server repeats', () => {
    const auto = make(fights(), true, caster());
    const book = [{ name: 'harm', short: 'harm', level: 1, cost: 1 }];
    auto.onCharacter({ ...fighting(), spellbook: book });
    auto.noteUserCommand('harm tall');
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual([]);
  });
});

/*
 * The Arena loop and the break override, both captured live on 2026-08-26.
 * The mechanisms are documented on `endFight` and `noteUserCommand`.
 */
describe('asking once about one monster', () => {
  it('keeps the engage cooldown across the end of a fight', () => {
    // Re-attacking makes the server answer `*Combat Off*` then `*Combat
    // Engaged*`; clearing the cooldown on the Off half re-armed the very next
    // state change to ask again — ~10 wasted attacks a second, each resetting
    // the character's own combat round.
    const auto = make(combat());
    const rat = mob('small giant rat', 'hostile');
    const here = { ...EMPTY_CHARACTER.room, occupants: [rat] };

    auto.onCharacter(state({ room: here }));
    drain();
    expect(sent).toEqual(['a small giant rat']);

    // The server's pair: engaged, then off — the fight "ends" and the target
    // clears — then engaged again, off again, as fast as state changes come.
    for (let i = 0; i < 5; i += 1) {
      auto.onCharacter(state({ room: here, inCombat: true }));
      auto.onCharacter(state({ room: here, inCombat: false }));
      drain();
    }
    expect(sent).toEqual(['a small giant rat']);
  });

  /*
   * festus, 2026-09-23 (todo 03): `aa dustdevil`, then a lapsed `gbls` 167ms
   * later — an instant spell ends the fight — and the cooldown the `aa` had
   * just armed refused the re-engage until the dustdevil had swung twice.
   */
  it('re-engages at once when a cast, not an attack, ended the fight', () => {
    const auto = make(combat());
    const devil = mob('dustdevil', 'hostile');
    const here = { ...EMPTY_CHARACTER.room, occupants: [devil] };

    auto.onCharacter(state({ room: here }));
    drain();
    expect(sent).toEqual(['a dustdevil']);

    auto.onCharacter(
      state({
        room: here,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, target: 'dustdevil', engaged: true }
      })
    );
    auto.onBlock(block('combat-status', { status: 'Off' }), 'gbls');
    auto.onCharacter(state({ room: here, inCombat: false }));
    drain();
    expect(sent).toEqual(['a dustdevil', 'a dustdevil']);
  });

  it('keeps the cooldown when the Off answers the attack itself', () => {
    const auto = make(combat());
    const devil = mob('dustdevil', 'hostile');
    const here = { ...EMPTY_CHARACTER.room, occupants: [devil] };

    auto.onCharacter(state({ room: here }));
    drain();
    auto.onCharacter(
      state({
        room: here,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, target: 'dustdevil', engaged: true }
      })
    );
    // A re-attack's own pair, and a bare prompt's Off: neither releases it.
    auto.onBlock(block('combat-status', { status: 'Off' }), 'aa dustdevil');
    auto.onBlock(block('combat-status', { status: 'Off' }), null);
    auto.onCharacter(state({ room: here, inCombat: false }));
    drain();
    expect(sent).toEqual(['a dustdevil']);
  });

  it('releases the cooldown when the monster itself is gone', () => {
    // The arena spawns same-name monsters back to back. The cooldown is a
    // floor on asking about one individual, not a tax on the species: the
    // dead one leaving the room is what frees the name for the next arrival.
    const auto = make(combat());
    const rat = mob('giant rat', 'hostile');

    auto.onCharacter(state({ room: { ...EMPTY_CHARACTER.room, occupants: [rat] } }));
    drain();
    expect(sent).toEqual(['a giant rat']);

    // It dies: the experience line empties the room.
    auto.onCharacter(state({ room: { ...EMPTY_CHARACTER.room, occupants: [] } }));
    // A new giant rat walks in one second later.
    vi.advanceTimersByTime(1000);
    auto.onCharacter(state({ room: { ...EMPTY_CHARACTER.room, occupants: [rat] } }));
    drain();
    expect(sent).toEqual(['a giant rat', 'a giant rat']);
  });

  /*
   * The case the single-slot cooldown could not answer (todo 07). Two monsters
   * in the room, and `aa <mob>` is answered by `*Combat Off*` then `*Combat
   * Engaged*` — so between the two blocks the target is null and the room
   * looks like one nobody is fighting in. Attacking the second overwrote the
   * first's record, so the first read as never asked about, and the live
   * transcript shows `aa thin gnoll scout` / `aa gnoll scout` alternating once
   * a prompt for ever, neither monster ever swinging back.
   */
  it('does not alternate between two monsters in the room', () => {
    const auto = make(combat());
    const here = {
      ...EMPTY_CHARACTER.room,
      occupants: [mob('thin gnoll scout', 'hostile'), mob('gnoll scout', 'hostile')]
    };
    auto.onCharacter(state({ room: here }));
    drain();
    expect(sent).toHaveLength(1);
    const first = sent[0]!;

    /*
     * Twenty of the server's own answers: `*Combat Off*` and `*Combat Engaged*`
     * are one answer arriving as two blocks, and every Off used to be read as
     * a room with a free hand in it.
     *
     * Asserted on the **set** of things swung at rather than the count of
     * swings: re-asking about the *same* monster once the engage cooldown has
     * run out is the settled behaviour (an attack refused for a reason this
     * client cannot see leaves the room exactly as it was), and twenty drains
     * is twice that cooldown. The bug was never the count — it was that the
     * second monster was ever swung at at all.
     */
    for (let i = 0; i < 20; i += 1) {
      auto.onCharacter(state({ room: here, inCombat: false }));
      auto.onCharacter(
        state({
          room: here,
          inCombat: true,
          combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: first.slice(2) }
        })
      );
      drain();
    }
    expect([...new Set(sent)]).toEqual([first]);
  });

  it('goes for the other one once the first is dead, without waiting out a cooldown', () => {
    // The guard above must not become a tax on the next fight: a kill clears
    // the target, and the room still holds something worth swinging at.
    const auto = make(combat());
    const thin = mob('thin gnoll scout', 'hostile');
    const stout = mob('gnoll scout', 'hostile');
    auto.onCharacter(state({ room: { ...EMPTY_CHARACTER.room, occupants: [thin, stout] } }));
    drain();
    expect(sent).toHaveLength(1);
    // The one it went for dies and leaves the room.
    const dead = sent[0]!.slice(2);
    const left = [thin, stout].filter((who) => who.name !== dead);
    auto.onCharacter(state({ room: { ...EMPTY_CHARACTER.room, occupants: left } }));
    drain();
    expect(sent).toHaveLength(2);
    expect(sent[1]).not.toBe(sent[0]);
  });

  it('cancels a queued attack when its monster vanishes', () => {
    // The server holds output while the player has a half-typed line, so a
    // whole fight can arrive as one burst: an attack decided early in the
    // burst must not be sent at the corpse the burst also contains.
    const auto = make(combat());
    const rat = mob('giant rat', 'hostile');

    queue.noteTyping(true);
    auto.onCharacter(state({ room: { ...EMPTY_CHARACTER.room, occupants: [rat] } }));
    expect(sent).toEqual([]);
    auto.onCharacter(state({ room: { ...EMPTY_CHARACTER.room, occupants: [] } }));
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * One target, kept until it is dead (todo 00, 2026-09-23). Festus's desert
 * fight: the leader died, `aa saracen raider` went out, and each raider's
 * first swing before the engagement came back — the tracker files the newest
 * attacker first, and equal verdicts tie in that order — sent another `aa`,
 * three a round, every round, each cancelling the last.
 */
describe('one target until it is dead', () => {
  const raider = (name: string): RoomOccupant => fighter(name, 250, [bite(5, 18, 105)]);
  const desert = {
    ...EMPTY_CHARACTER.room,
    occupants: [
      raider('saracen raider'),
      raider('small saracen raider'),
      raider('fat saracen raider')
    ]
  };
  const swinging = (attackers: string[], target: string | null = null): CharacterState =>
    state({
      room: desert,
      inCombat: target !== null,
      combat: { ...EMPTY_CHARACTER.combat, engaged: target !== null, target, attackers }
    });

  it('does not open on each new attacker before the first attack is answered', () => {
    const auto = make(combat({ attack: 'aa', engage: 'hostile' }));
    auto.onCharacter(swinging([]));
    drain();
    expect(sent).toEqual(['aa saracen raider']);

    auto.onCharacter(swinging(['saracen raider']));
    auto.onCharacter(swinging(['small saracen raider', 'saracen raider']));
    auto.onCharacter(swinging(['fat saracen raider', 'small saracen raider', 'saracen raider']));
    drain();
    expect(sent).toEqual(['aa saracen raider']);
  });

  it('goes back to the same one after the fight drops, past the cooldown', () => {
    const auto = make(combat({ attack: 'aa', engage: 'hostile' }));
    auto.onCharacter(swinging([]));
    drain();
    auto.onCharacter(swinging([], 'saracen raider'));
    // A heal's `*Combat Off*` a round later: target and attackers cleared,
    // and the others' blows arrive newest first.
    vi.advanceTimersByTime(5_000);
    auto.onCharacter(swinging([]));
    auto.onCharacter(swinging(['fat saracen raider']));
    auto.onCharacter(swinging(['small saracen raider', 'fat saracen raider']));
    drain();
    expect(sent).toEqual(['aa saracen raider', 'aa saracen raider']);
    expect(decisions.filter((one) => one.acted).at(-1)?.because).toBe(
      t('automation.combat.whyStillOn', { target: 'saracen raider' })
    );
  });

  it('chooses afresh once it is dead', () => {
    const auto = make(combat({ attack: 'aa', engage: 'hostile' }));
    auto.onCharacter(swinging([]));
    drain();
    const rest = desert.occupants.filter((who) => who.name !== 'saracen raider');
    auto.onCharacter(state({ room: { ...desert, occupants: rest } }));
    drain();
    expect(sent).toEqual(['aa saracen raider', 'aa small saracen raider']);
  });

  it('keeps the one the player chose', () => {
    const auto = make(combat({ attack: 'aa', engage: 'hostile' }));
    auto.onCharacter(swinging([]));
    drain();
    auto.noteUserCommand('aa fat');
    vi.advanceTimersByTime(5_000);
    auto.onCharacter(swinging(['saracen raider']));
    drain();
    expect(sent).toEqual(['aa saracen raider', 'aa fat saracen raider']);
  });

  it('chooses afresh in a new room, whatever its monsters are called', () => {
    const auto = make(combat({ attack: 'aa', engage: 'hostile' }));
    auto.onCharacter(swinging([]));
    drain();
    expect(sent).toEqual(['aa saracen raider']);
    vi.advanceTimersByTime(5_000);
    // A step into the next `Scorching Desert`: a namesake, and a leader.
    auto.onCharacter(
      state({
        inCombat: true,
        room: {
          ...desert,
          arrival: 1,
          occupants: [
            raider('saracen raider'),
            fighter('fierce saracen leader', 350, [bite(8, 24, 110), bite(40, 80, 110)])
          ]
        },
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['saracen raider'] }
      })
    );
    drain();
    expect(sent).toEqual(['aa saracen raider', 'aa fierce saracen leader']);
  });

  /*
   * A monster that has not swung is one retaliation would be opening on, so
   * every refusal `choose` makes of it stands: the heavier one is not picked.
   */
  describe('weighing the whole fight passes the refusals opening would', () => {
    const ogre = (over: Partial<MobEntity> = {}): RoomOccupant =>
      fighter('orc warrior', 60, [bite(20, 60, 90)], over);
    const rat = fighter('giant rat', 20, [bite(1, 3, 20)]);
    const bitten = (occupants: RoomOccupant[], claimed = {}): CharacterState =>
      state({
        inCombat: true,
        room: { ...EMPTY_CHARACTER.room, occupants },
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['giant rat'], claimed }
      });

    it('positive control: the heavier bystander is taken first', () => {
      make(combat({ engage: 'hostile' })).onCharacter(bitten([ogre(), rat]));
      drain();
      expect(sent).toEqual(['a orc warrior']);
    });

    it('leaves a stranger’s monster to them', () => {
      make(combat({ engage: 'hostile', politeAttacks: true })).onCharacter(
        bitten([ogre(), rat], { 'orc warrior': { by: 'Rend', at: Date.now() } })
      );
      drain();
      expect(sent).toEqual(['a giant rat']);
    });

    it('leaves what a guard left alone protects', () => {
      const guard: RoomOccupant = {
        ...fighter('kobold thief', 30, [bite(1, 8, 15)]),
        mob: { ...fighter('kobold thief', 30, []).mob!, ids: [10] }
      };
      const ward = ogre({ ids: [20], abilities: [[GUARDED_BY_ABILITY, 10]] });
      make(
        combat({ engage: 'hostile', mobRules: [{ mob: 'kobold thief', treat: 'never' }] })
      ).onCharacter(bitten([guard, ward, rat]));
      drain();
      expect(sent).toEqual(['a giant rat']);
    });

    it('keeps to the caps', () => {
      make(combat({ engage: 'hostile', maxTargetHealth: 50 })).onCharacter(bitten([ogre(), rat]));
      make(combat({ engage: 'hostile', maxMonsterExperience: 100 })).onCharacter(
        bitten([ogre({ experience: 5_000 }), rat])
      );
      drain();
      expect(sent).toEqual(['a giant rat', 'a giant rat']);
    });
  });

  /* The first to swing is the order the server walks the room in, not the worst. */
  it('hits back at the worst of the whole fight, not the first to swing', () => {
    const auto = make(combat({ engage: 'hostile' }));
    auto.onCharacter(
      state({
        inCombat: true,
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [
            fighter('kobold thief', 30, [bite(1, 8, 15)]),
            fighter('wererat shaman', 40, [bite(10, 30, 60)])
          ]
        },
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['kobold thief'] }
      })
    );
    drain();
    expect(sent).toEqual(['a wererat shaman']);
  });
});

describe('a typed break', () => {
  /* Todo 145: switched off, "it resumes when you move or attack" was untrue. */
  it('says nothing about resuming when auto-combat is switched off', () => {
    switchedOff(combat()).noteUserCommand('break');
    expect(notices).not.toContain(t('automation.combat.standDown'));
    // Positive control: the same break with it switched on says it.
    make(combat()).noteUserCommand('break');
    expect(notices).toContain(t('automation.combat.standDown'));
  });

  it('stands engaging down until the player moves or attacks', () => {
    const auto = make(combat());
    const slime = mob('large acid slime', 'hostile');
    const here = { ...EMPTY_CHARACTER.room, occupants: [slime] };

    auto.onCharacter(state({ room: here }));
    drain();
    expect(sent).toEqual(['a large acid slime']);

    auto.noteUserCommand('break');
    expect(notices).toContain(t('automation.combat.standDown'));
    // The server answers the break with `*Combat Off*`; the monster is still
    // here and still hostile, and five seconds ago that re-opened the fight.
    vi.advanceTimersByTime(5000);
    auto.onCharacter(state({ room: here, inCombat: false }));
    drain();
    expect(sent).toEqual(['a large acid slime']);
  });

  it('stands hitting back down too', () => {
    // The monster still swinging is exactly what the player accepted by
    // breaking off — they are about to leave.
    const auto = make(combat({ engage: 'none' }));
    const slime = mob('large acid slime', 'hostile');
    const here = { ...EMPTY_CHARACTER.room, occupants: [slime] };

    auto.noteUserCommand('break');
    auto.onCharacter(
      state({
        room: here,
        combat: { ...EMPTY_CHARACTER.combat, attackers: ['large acid slime'] }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('ends the stand-down when the player attacks', () => {
    const auto = make(combat());
    const slime = mob('large acid slime', 'hostile');
    const here = { ...EMPTY_CHARACTER.room, occupants: [slime] };

    auto.onCharacter(state({ room: here }));
    drain();
    auto.noteUserCommand('break');
    vi.advanceTimersByTime(5000);
    // The player swings at something themselves: the fight is theirs again.
    auto.noteUserCommand('pu large acid slime');
    // The slime died to them; a new one arrives.
    auto.onCharacter(state({ room: { ...EMPTY_CHARACTER.room, occupants: [] } }));
    auto.onCharacter(state({ room: here }));
    drain();
    expect(sent).toEqual(['a large acid slime', 'a large acid slime']);
  });

  it('ends the stand-down when the player moves on', () => {
    const auto = make(combat());
    const slime = mob('large acid slime', 'hostile');

    auto.onCharacter(state({ room: { ...EMPTY_CHARACTER.room, occupants: [slime] } }));
    drain();
    auto.noteUserCommand('break');
    // A different room, holding a different monster of the same disposition.
    vi.advanceTimersByTime(1000);
    auto.onCharacter(
      state({
        room: {
          ...EMPTY_CHARACTER.room,
          name: 'A Different Road',
          occupants: [mob('cave rat', 'hostile')]
        }
      })
    );
    drain();
    expect(sent).toEqual(['a large acid slime', 'a cave rat']);
  });
});

/*
 * Assisting the leader: the leader's fight is the party's, so joining it is
 * not opening one — `engage: none` does not stop it — but every other refusal
 * stands, and the target has to be a monster still standing in the room.
 */
describe('fighting what the leader fights', () => {
  const member = (name: string) => partyMember(name, { health: 1 });
  const party = {
    ...DEFAULT_CONFIG.automation.party,
    assistLeader: true,
    defendParty: false,
    restWithLeader: false,
    askForHealBelow: 0
  };
  const following = (target: string, at = Date.now()) => ({
    following: 'Soul',
    members: [member('Vaelor'), member('Soul')],
    engaged: { Soul: { kind: 'mob' as const, target, at } },
    threatened: {}
  });
  /* The leader attacked everyone in the room: no monster named (todo 756). */
  const followingRoom = (at = Date.now()) => ({
    following: 'Soul',
    members: [member('Vaelor'), member('Soul')],
    engaged: { Soul: { kind: 'room' as const, at } },
    threatened: {}
  });

  it('swings at the leader’s target even when told to open nothing', () => {
    const auto = make({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' });
    auto.configure({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' }, true, undefined, party);
    auto.onCharacter(
      state({
        party: following('giant rat'),
        room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'passive')] }
      })
    );
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['a giant rat']);
    expect(kinds).toEqual(['assist-leader']);
  });

  it('does nothing when the leader’s target has left the room, or the sighting is stale', () => {
    const auto = make({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' });
    auto.configure({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' }, true, undefined, party);
    auto.onCharacter(
      state({ party: following('giant rat'), room: { ...EMPTY_CHARACTER.room, occupants: [] } })
    );
    auto.onCharacter(
      state({
        party: following('giant rat', Date.now() - 120_000),
        room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] }
      })
    );
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
  });

  /* The leader in a PvP fight is the leader's business. */
  it('never joins a fight against a player', () => {
    const auto = make({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' });
    auto.configure({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' }, true, undefined, party);
    auto.onCharacter(
      state({
        party: following('Grimjaw'),
        room: { ...EMPTY_CHARACTER.room, occupants: [player('Grimjaw')] }
      })
    );
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
  });

  it('picks its own monster when the leader attacks everyone in the room', () => {
    const auto = make({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' });
    auto.configure({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' }, true, undefined, party);
    auto.onCharacter(
      state({
        party: followingRoom(),
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [mob('kobold child', 'passive'), mob('cave bear', 'hostile')]
        }
      })
    );
    vi.advanceTimersByTime(500);
    // The same policy auto-combat opens a fight with: the passive child is left.
    expect(sent).toEqual(['a cave bear']);
  });

  it('says why when the leader attacks the room and nothing there is worth a swing', () => {
    const auto = make({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' });
    auto.configure({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' }, true, undefined, party);
    auto.onCharacter(
      state({
        party: followingRoom(),
        room: { ...EMPTY_CHARACTER.room, occupants: [mob('kobold child', 'passive')] }
      })
    );
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `kobold child — ${t('automation.combat.refusedNotHostile', { target: 'kobold child' })}`
    ]);
  });

  it('is off unless asked', () => {
    const auto = make({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' });
    auto.onCharacter(
      state({
        party: following('giant rat'),
        room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'passive')] }
      })
    );
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
  });
});

describe('defending the party', () => {
  const member = (name: string) => partyMember(name, { health: 1 });
  const party = {
    ...DEFAULT_CONFIG.automation.party,
    assistLeader: false,
    defendParty: true,
    restWithLeader: false,
    askForHealBelow: 0
  };
  /** Soul is being hit by `target`; nobody here follows anybody. */
  const threatened = (target: string, at = Date.now()) => ({
    following: null,
    members: [member('Vaelor'), member('Soul')],
    engaged: {},
    threatened: { Soul: { target, at } }
  });
  const defending = (engage: 'none' | 'hostile' = 'none') => {
    const config = { ...DEFAULT_CONFIG.automation.combat, engage };
    const auto = make(config);
    auto.configure(config, true, undefined, party);
    return auto;
  };

  /* The fight came to the party, so `engage: none` does not gate it — the
     same argument assisting the leader already makes. */
  it('swings at a monster attacking a member even when told to open nothing', () => {
    const auto = defending();
    auto.onCharacter(
      state({
        party: threatened('giant rat'),
        room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'passive')] }
      })
    );
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['a giant rat']);
    expect(kinds).toEqual(['defend-party']);
  });

  it('does nothing when the attacker has left the room, or the sighting is stale', () => {
    const auto = defending();
    auto.onCharacter(
      state({ party: threatened('giant rat'), room: { ...EMPTY_CHARACTER.room, occupants: [] } })
    );
    auto.onCharacter(
      state({
        party: threatened('giant rat', Date.now() - 120_000),
        room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] }
      })
    );
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
  });

  /* A person attacking a member is that member's PvP fight. */
  it('never joins a fight against a player', () => {
    const auto = defending();
    auto.onCharacter(
      state({
        party: threatened('Grimjaw'),
        room: { ...EMPTY_CHARACTER.room, occupants: [player('Grimjaw')] }
      })
    );
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
  });

  it('is off unless asked', () => {
    const auto = make({ ...DEFAULT_CONFIG.automation.combat, engage: 'none' });
    auto.onCharacter(
      state({
        party: threatened('giant rat'),
        room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'passive')] }
      })
    );
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
  });
});

/*
 * Eleven ways to decline to open a fight, and until this existed not one of
 * them said so. Answering *why did it walk past those two thugs* took replaying
 * a recorded session through a bespoke script and counting `rm` probes, for an
 * answer that was one line of configuration and invisible from everything the
 * client recorded.
 */
describe('saying why it did not open a fight', () => {
  const room = (...occupants: ReturnType<typeof mob>[]) =>
    state({ room: { ...EMPTY_CHARACTER.room, occupants } });

  it('names the count when there are more monsters than maxMobs', () => {
    const auto = make(combat({ maxMobs: 1 }));
    auto.onCharacter(room(mob('thug', 'hostile'), mob('nasty thug', 'hostile')));
    drain();
    expect(refusals()).toEqual([
      `thug — ${t('automation.combat.refusedMaxMobs', { here: 2, max: 1 })}`
    ]);
  });

  it('names the policy when engage is none', () => {
    const auto = make(combat({ engage: 'none' }));
    auto.onCharacter(room(mob('thug', 'hostile')));
    drain();
    expect(refusals()).toEqual([`thug — ${t('automation.combat.refusedEngageNone')}`]);
  });

  /* The reason belongs to the monster, not to a setting: at `likely` a passive
     one is simply not something the realm says will attack first. */
  it('names the monster when the realm does not say it attacks first', () => {
    const auto = make(combat());
    auto.onCharacter(room(mob('shopkeeper', 'passive')));
    drain();
    expect(refusals()).toEqual([
      `shopkeeper — ${t('automation.combat.refusedNotHostile', { target: 'shopkeeper' })}`
    ]);
  });

  /* Todo 856: MegaMUD's Enemy. Skinny's storm giants, Neutral in the realm,
     were stood beside at `engage: hostile` though he had listed them. */
  describe('a monster the player listed', () => {
    const giant = (experience?: number): RoomOccupant => {
      const base = mob('storm giant', 'passive');
      return {
        ...base,
        mob: {
          name: 'storm giant',
          rawName: 'storm giant',
          source: 'hybrid',
          charmed: false,
          disposition: 'passive',
          uncertain: false,
          costly: 'never',
          ...(experience === undefined ? {} : { experience })
        }
      };
    };
    const inRoom = (who: RoomOccupant): CharacterState =>
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [who] } });

    it('is attacked on sight though the realm says it waits, and the reason says so', () => {
      const auto = make(combat({ mobRules: [{ mob: 'storm giant', treat: 'default' }] }));
      auto.onCharacter(inRoom(giant()));
      drain();
      expect(sent).toEqual(['a storm giant']);
      expect(decisions.find((decision) => decision.acted)?.because).toMatch(
        sentence('automation.combat.whyListed', { why: ANY, target: 'storm giant' })
      );
    });

    it('is not attacked when the only row is one MegaMUD laid', () => {
      const laid = laidFromTable([{ mob: 'storm giant', treat: 'high' }]);
      const auto = make(combat({ mobRules: laid }));
      auto.onCharacter(inRoom(giant()));
      drain();
      expect(sent).toEqual([]);
      expect(refusals()).toEqual([
        `storm giant — ${t('automation.combat.refusedNotHostile', { target: 'storm giant' })}`
      ]);
    });

    it('is still refused at hostile when killing it may cost alignment', () => {
      const auto = make(combat({ mobRules: [{ mob: 'storm giant', treat: 'default' }] }));
      auto.onCharacter(inRoom({ ...giant(), costly: 'sometimes' }));
      drain();
      expect(sent).toEqual([]);
      expect(refusals()).toEqual([
        `storm giant — ${t('automation.combat.refusedUncertain', { target: 'storm giant' })}`
      ]);
    });

    /* 2026-10-23: Rayzor's `gravedigger` row never reached the room's `large
       gravedigger`, the server's modifier on the row's name, so he stood beside it. */
    it("is attacked under the server's modifier on its name", () => {
      const digger: RoomOccupant = {
        ...mob('large gravedigger', 'passive'),
        mob: { ...giant().mob!, name: 'gravedigger', rawName: 'large gravedigger' }
      };
      const rules = mergeMobRules(laidFromTable([{ mob: 'gravedigger', treat: 'never' }]), [
        { mob: 'gravedigger', treat: 'first' }
      ]);
      const auto = make(combat({ engage: 'likely', mobRules: rules }));
      auto.onCharacter(inRoom(digger));
      drain();
      expect(sent).toEqual(['a large gravedigger']);
    });

    it('is still refused by the experience cap', () => {
      const auto = make(
        combat({
          maxMonsterExperience: 500,
          mobRules: [{ mob: 'storm giant', treat: 'default' }]
        })
      );
      auto.onCharacter(inRoom(giant(90_000)));
      drain();
      expect(sent).toEqual([]);
      expect(refusals()[0]).toBe(
        `storm giant — ${t('automation.combat.refusedTooRich', { target: 'storm giant', exp: 90_000, cap: 500 })}`
      );
    });
  });

  /* 2026-10-04: a hunt sent to the drunken gamblers walked past them; the realm does not say they attack first. */
  it("opens on the hunt's monsters the realm does not say attack first, and on nothing else of that kind", () => {
    const auto = make(combat());
    auto.onCharacter(room(mob('short drunken gambler', 'passive')));
    drain();
    expect(sent).toEqual([]);
    auto.huntFor(['drunken gambler']);
    auto.onCharacter(
      room(mob('large drunken brawler', 'passive'), mob('short drunken gambler', 'passive'))
    );
    drain();
    expect(sent).toEqual(['a short drunken gambler']);
    // Ended: the hunt's monsters go back to the engage policy.
    sent.length = 0;
    auto.huntFor([]);
    auto.onCharacter(room(mob('short drunken gambler', 'passive')));
    drain();
    expect(sent).toEqual([]);
  });

  it("never opens on a hunt's monster that costs alignment", () => {
    const auto = make(combat());
    auto.huntFor(['young gypsy girl']);
    auto.onCharacter(room(mob('young gypsy girl', 'passive', { costly: 'always' })));
    drain();
    expect(sent).toEqual([]);
  });

  it('names a row set to never attack', () => {
    const auto = make(combat({ mobRules: [{ mob: 'thug', treat: 'never' }] }));
    auto.onCharacter(room(mob('thug', 'hostile')));
    drain();
    expect(refusals()).toEqual([
      `thug — ${t('automation.combat.refusedNever', { target: 'thug' })}`
    ]);
  });

  /*
   * An empty corridor is not a decision. A trace with a line for every room a
   * character walks through is the terminal again, which is the thing every
   * readout in this client exists instead of.
   */
  it('says nothing at all about a room with no monster in it', () => {
    const auto = make(combat({ engage: 'none' }));
    auto.onCharacter(state({}));
    drain();
    expect(decisions).toEqual([]);
  });

  /*
   * A status line arrives every few hundred milliseconds and the room does not
   * change between them.
   */
  it('says it once, not once per status line', () => {
    const auto = make(combat({ engage: 'none' }));
    const here = room(mob('thug', 'hostile'));
    auto.onCharacter(here);
    auto.onCharacter(here);
    auto.onCharacter(here);
    drain();
    expect(refusals()).toHaveLength(1);
  });

  /* And says it again when the answer changes. */
  it('says it again when a different monster is refused', () => {
    const auto = make(combat({ engage: 'none' }));
    auto.onCharacter(room(mob('thug', 'hostile')));
    auto.onCharacter(room(mob('orc rogue', 'hostile')));
    drain();
    expect(refusals()).toHaveLength(2);
  });

  /*
   * Both can be true at once, and the gate is the one that answers "why did
   * nothing happen" — it would have stopped a fight the policy was happy with.
   * Named against the monster `choose` stopped on, never against the room: the
   * trace's second column is a monster, and a place there would read as one.
   */
  it('names the gate over the policy, against the monster it looked at', () => {
    const auto = make(combat({ maxMobs: 1 }));
    auto.onCharacter(room(mob('shopkeeper', 'passive'), mob('farmer', 'passive')));
    drain();
    expect(refusals()).toEqual([
      `shopkeeper — ${t('automation.combat.refusedMaxMobs', { here: 2, max: 1 })}`
    ]);
  });

  it('records the fight it did open', () => {
    const auto = make(combat());
    auto.onCharacter(room(mob('thug', 'hostile')));
    drain();
    expect(decisions.filter((d) => d.acted).map((d) => d.target)).toEqual(['thug']);
  });
});

/*
 * Refusals about a **kind** of monster rather than a name.
 *
 * Before the room's occupants carried their realm rows, the only way to say
 * "not the skeletons" was to list every skeleton in the realm by name — and
 * two of these three facts (a death spell, a health figure) cannot be learned
 * by fighting carefully at all.
 */
describe('what the realm says about the kind', () => {
  /** A hostile the realm can place, with whatever row the case is about. */
  const known = (name: string, row: Partial<NonNullable<RoomOccupant['mob']>>): RoomOccupant => {
    const base = mob(name, 'hostile');
    return {
      ...base,
      mob: {
        name,
        rawName: name,
        source: 'hybrid',
        charmed: false,
        disposition: 'hostile',
        uncertain: false,
        costly: 'never',
        ...row
      }
    };
  };

  const inRoom = (...occupants: RoomOccupant[]): CharacterState =>
    state({ room: { ...EMPTY_CHARACTER.room, occupants } });

  it('declines anything over the health ceiling and takes what is under it', () => {
    const auto = make(combat({ engage: 'all', maxTargetHealth: 100 }));
    auto.onCharacter(inRoom(known('ancient dragon', { hp: 4000 }), known('giant rat', { hp: 12 })));
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /*
   * A monster the realm cannot place is not refused by these. `engage:
   * hostile` already declines it, and refusing here as well would make
   * `engage: all` do nothing at all on a realm this client has no data for.
   */
  it('does not refuse a monster the realm cannot place', () => {
    const auto = make(combat({ engage: 'all', maxTargetHealth: 10 }));
    auto.onCharacter(inRoom(unplaced('thing from the deep')));
    drain();
    expect(sent).toEqual(['a thing from the deep']);
  });

  /* Off is the shipped default, and off refuses nothing. Undead and a death
     spell are no longer refusals at all (todo 00): `avoid` says it by name. */
  it('refuses nothing while the ceiling is off', () => {
    const auto = make(combat({ engage: 'all' }));
    auto.onCharacter(inRoom(known('skeleton', { undead: true, deathSpell: 99, hp: 9000 })));
    drain();
    expect(sent).toEqual(['a skeleton']);
  });
});

/*
 * The two gates MegaMUD has that this client did not — its `MinMstrs` and
 * `MaxMstrExp` (measured 2026-09-02 from the installed MegaMUD 2.1's own
 * `Chars/sample.ini`).
 */
describe('the size of the room and the size of the monster', () => {
  const known = (name: string, row: Partial<NonNullable<RoomOccupant['mob']>>): RoomOccupant => ({
    ...mob(name, 'hostile'),
    mob: {
      name,
      rawName: name,
      source: 'hybrid',
      charmed: false,
      disposition: 'hostile',
      uncertain: false,
      costly: 'never',
      ...row
    }
  });
  const inRoom = (...occupants: RoomOccupant[]): CharacterState =>
    state({ room: { ...EMPTY_CHARACTER.room, occupants } });

  /*
   * The mirror of `maxMobs`: a character whose whole value is an area spell
   * spends the round and the mana on one monster for a fraction of what the
   * spell is for.
   */
  it('will not open in a room too small to be worth it', () => {
    const auto = make(combat({ engage: 'all', minMobs: 3 }));
    auto.onCharacter(inRoom(mob('giant rat', 'hostile'), mob('kobold', 'hostile')));
    drain();
    expect(sent).toEqual([]);

    sent.length = 0;
    const enough = make(combat({ engage: 'all', minMobs: 3 }));
    enough.onCharacter(
      inRoom(mob('giant rat', 'hostile'), mob('kobold', 'hostile'), mob('thug', 'hostile'))
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /*
   * A row's wait (the gravedigger at 11 mana): the bat beside it is fought,
   * then the gravedigger waits for half the mana, and nothing stops the fight
   * once it is opened.
   */
  describe('a row that waits for mana', () => {
    const rules = [{ mob: 'gravedigger', treat: 'default' as const, waitMana: 0.5 }];
    const at = (mana: number, ...who: RoomOccupant[]): CharacterState =>
      state({
        room: { ...EMPTY_CHARACTER.room, occupants: who },
        vitals: { ...EMPTY_CHARACTER.vitals, mana, manaMax: 100, manaType: 'MA' }
      });

    it('fights the rest of the room, then waits for its mana and opens on it there', () => {
      const auto = make(combat({ engage: 'all', mobRules: rules }));
      const both = at(11, mob('gravedigger', 'passive'), mob('bat', 'hostile'));
      expect(auto.waitingOn(both)).toBeNull();
      auto.onCharacter(both);
      drain();
      expect(sent).toEqual(['a bat']);

      sent.length = 0;
      const alone = make(combat({ engage: 'all', mobRules: rules }));
      const low = at(11, mob('gravedigger', 'passive'));
      expect(alone.quarry(low)).toBe(false);
      expect(alone.waitingOn(low)).toEqual({
        name: 'gravedigger',
        wait: { health: 0, mana: 0.5 }
      });
      alone.onCharacter(low);
      drain();
      expect(sent).toEqual([]);
      expect(refusals()[0]).toBe(
        `gravedigger — ${t('automation.combat.refusedWaitMana', { target: 'gravedigger', percent: 50 })}`
      );

      const ready = at(50, mob('gravedigger', 'passive'));
      expect(alone.waitingOn(ready)).toBeNull();
      alone.onCharacter(ready);
      drain();
      expect(sent).toEqual(['a gravedigger']);
    });

    it('asks for no rest for a monster another refusal holds back', () => {
      const auto = make(combat({ engage: 'all', politeAttacks: true, mobRules: rules }));
      const low = at(11, mob('gravedigger', 'passive'));
      expect(auto.waitingOn(low)?.name).toBe('gravedigger');
      const claimed = {
        ...low,
        combat: { ...low.combat, claimed: { gravedigger: { by: 'Rend', at: Date.now() } } }
      };
      expect(auto.waitingOn(claimed)).toBeNull();
    });

    it('asks for no rest with auto-combat off', () => {
      const off = switchedOff(combat({ engage: 'all', mobRules: rules }));
      expect(off.waitingOn(at(11, mob('gravedigger', 'passive')))).toBeNull();
    });
  });

  /*
   * MegaMUD's *Stop to kill if able* (todo 819): a row's `stopToKill` is not
   * walked past for want of company or for a stranger's claim, and nothing
   * else about the room changes.
   */
  describe('a stop to kill row', () => {
    const stop = [{ mob: 'cave bear', treat: 'default' as const, stopToKill: true }];

    it('is opened on in a room under the minimum, and nothing else there is', () => {
      const auto = make(combat({ engage: 'all', minMobs: 3, mobRules: stop }));
      const room = inRoom(mob('giant rat', 'hostile'), mob('cave bear', 'hostile'));
      expect(auto.quarry(room)).toBe(true);
      auto.onCharacter(room);
      drain();
      expect(sent).toEqual(['a cave bear']);

      // Control: the same room without the row is walked past.
      sent.length = 0;
      const plain = make(combat({ engage: 'all', minMobs: 3 }));
      expect(plain.quarry(room)).toBe(false);
      plain.onCharacter(room);
      drain();
      expect(sent).toEqual([]);
    });

    it('is fought whoever outside the party claimed it', () => {
      const claimed = state({
        room: { ...EMPTY_CHARACTER.room, occupants: [mob('cave bear', 'hostile')] },
        combat: {
          ...EMPTY_CHARACTER.combat,
          claimed: { 'cave bear': { by: 'Rend', at: Date.now() } }
        }
      });
      make(combat({ politeAttacks: true, mobRules: stop })).onCharacter(claimed);
      drain();
      expect(sent).toEqual(['a cave bear']);

      sent.length = 0;
      make(combat({ politeAttacks: true })).onCharacter(claimed);
      drain();
      expect(sent).toEqual([]);
    });

    it('still stops at the maximum, and opens on a monster that does not attack first', () => {
      const crowd = make(combat({ engage: 'all', maxMobs: 1, mobRules: stop }));
      const room = inRoom(mob('cave bear', 'hostile'), mob('giant rat', 'hostile'));
      expect(crowd.quarry(room)).toBe(false);
      crowd.onCharacter(room);
      drain();
      expect(refusals()[0]).toBe(
        `cave bear — ${t('automation.combat.refusedMaxMobs', { here: 2, max: 1 })}`
      );

      // The player wrote the row, so the bear is listed: opened on though passive (todo 856).
      sent.length = 0;
      const calm = make(combat({ engage: 'hostile', mobRules: stop }));
      calm.onCharacter(inRoom(mob('cave bear', 'passive')));
      drain();
      expect(sent).toEqual(['a cave bear']);
    });
  });

  it('declines a monster worth more experience than the cap', () => {
    const auto = make(combat({ engage: 'all', maxMonsterExperience: 500 }));
    auto.onCharacter(inRoom(known('ancient dragon', { experience: 90_000 })));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()[0]).toBe(
      `ancient dragon — ${t('automation.combat.refusedTooRich', { target: 'ancient dragon', exp: 90_000, cap: 500 })}`
    );
  });

  /* Unranked by the realm is not refused, for `maxTargetHealth`'s reason. */
  it('does not refuse a monster the realm gives no experience for', () => {
    const auto = make(combat({ engage: 'all', maxMonsterExperience: 1 }));
    auto.onCharacter(inRoom(unplaced('thing from the deep')));
    drain();
    expect(sent).toEqual(['a thing from the deep']);
  });
});

describe('a monster that protects another', () => {
  /** `who`, as realm rows `ids`, protected by the rows in `by` (`MonsGuards`). */
  function rows(who: RoomOccupant, ids: number[], by: number[] = []): RoomOccupant {
    return {
      ...who,
      mob: {
        ...who.mob!,
        ids,
        ...(by.length === 0
          ? {}
          : { abilities: by.map((row): [number, number] => [GUARDED_BY_ABILITY, row]) })
      }
    };
  }

  /** `who`, as a monster the realm says leaves this character alone. */
  function passive(who: RoomOccupant): RoomOccupant {
    return { ...who, disposition: 'passive', mob: { ...who.mob!, disposition: 'passive' } };
  }

  // The shaman is the one the weighing takes first ('which one to go for').
  const shaman = (by: number[]): RoomOccupant =>
    rows(fighter('wererat shaman', 40, [bite(10, 30, 60)]), [20], by);
  const kobold = rows(fighter('kobold thief', 30, [bite(1, 8, 15)]), [10]);

  function fightIn(occupants: RoomOccupant[], config = combat()): AutoCombat {
    const auto = make(config);
    auto.onCharacter(state({ room: { ...EMPTY_CHARACTER.room, occupants } }));
    drain();
    return auto;
  }

  /* `AttackCommand.cs`: the guard moves to protect, and the blow is its. */
  it('goes for the guard before what it protects, whatever the weighing says', () => {
    fightIn([kobold, shaman([10])]);
    expect(sent).toEqual(['a kobold thief']);
    expect(decisions.find((decision) => decision.acted)?.because).toBe(
      t('automation.combat.whyGuardFirst', { target: 'kobold thief', ward: 'wererat shaman' })
    );
  });

  it('weighs the room as before where nothing protects anything', () => {
    fightIn([kobold, shaman([])]);
    expect(sent).toEqual(['a wererat shaman']);
  });

  it('puts the guard ahead of the priority list too, since the server does', () => {
    fightIn(
      [kobold, shaman([10])],
      combat({ mobRules: [{ mob: 'wererat shaman', treat: 'first' }] })
    );
    expect(sent).toEqual(['a kobold thief']);
  });

  /* Attacking the shaman turns the kobold on the character anyway. */
  it('brings in a guard that would not start a fight when what it protects is attacked', () => {
    fightIn([passive(kobold), shaman([10])]);
    expect(sent).toEqual(['a kobold thief']);
    expect(decisions.find((decision) => decision.acted)?.because).toBe(
      t('automation.combat.whyGuardJoins', { target: 'kobold thief', ward: 'wererat shaman' })
    );
  });

  it('leaves a guard that would not start a fight when nothing it protects is attacked', () => {
    fightIn([passive(kobold), passive(shaman([10]))]);
    expect(sent).toEqual([]);
  });

  /* Only some of the kobold's rows protect: the server decides, rather than
     this client opening on a monster that may have left it alone. */
  it('does not bring in a guard the realm is only sure of for some of its rows', () => {
    fightIn([passive(rows(kobold, [10, 11])), shaman([10])]);
    expect(sent).toEqual(['a wererat shaman']);
  });

  // Listed first, so its reason is the one reported.
  it('declines what a refused guard protects, with the guard’s reason', () => {
    fightIn(
      [shaman([10]), kobold],
      combat({ mobRules: [{ mob: 'kobold thief', treat: 'never' }] })
    );
    expect(sent).toEqual([]);
    expect(refusals()).toContain(
      `wererat shaman — ${t('automation.combat.refusedGuarded', {
        target: 'wererat shaman',
        guard: 'kobold thief',
        why: t('automation.combat.refusedNever', { target: 'kobold thief' })
      })}`
    );
  });

  it('hits back at the guard first when both are swinging', () => {
    const auto = make(combat({ engage: 'none' }));
    auto.onCharacter(
      state({
        inCombat: true,
        room: { ...EMPTY_CHARACTER.room, occupants: [kobold, shaman([10])] },
        combat: {
          ...EMPTY_CHARACTER.combat,
          engaged: true,
          attackers: ['wererat shaman', 'kobold thief']
        }
      })
    );
    drain();
    expect(sent).toEqual(['a kobold thief']);
  });

  /* A hostile ward swings first; its guard has not landed a blow yet. */
  it('hits back at a guard standing here that has not swung yet', () => {
    // Hitting back is traced by the reason the command carries.
    const said: string[] = [];
    queue.dispose();
    queue = new CommandQueue(automation, {
      send: (command, intent) => {
        sent.push(command);
        said.push(intent.reason ?? '');
      }
    });
    const auto = make(combat({ engage: 'none' }));
    auto.onCharacter(
      state({
        inCombat: true,
        room: { ...EMPTY_CHARACTER.room, occupants: [shaman([10]), passive(kobold)] },
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['wererat shaman'] }
      })
    );
    drain();
    expect(sent).toEqual(['a kobold thief']);
    expect(said).toEqual([
      t('automation.combat.reason', {
        why: t('automation.combat.whyHitBackGuard', {
          target: 'kobold thief',
          ward: 'wererat shaman'
        })
      })
    ]);
  });

  it('does not hit back through a guard set to never attack', () => {
    const auto = make(
      combat({ engage: 'none', mobRules: [{ mob: 'kobold thief', treat: 'never' }] })
    );
    auto.onCharacter(
      state({
        inCombat: true,
        room: { ...EMPTY_CHARACTER.room, occupants: [shaman([10]), kobold] },
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['wererat shaman'] }
      })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /* `orc warlord` ← `orc captain` ← `orc lieutenant`, the lieutenant left
     alone: the captain cannot be fought, so neither can what it protects. */
  it('declines the whole chain behind a refused guard', () => {
    fightIn(
      [
        rows(fighter('orc warlord', 300, [bite(10, 20)]), [724], [725]),
        rows(fighter('orc captain', 200, [bite(8, 16)]), [725], [727]),
        rows(fighter('orc lieutenant', 150, [bite(6, 12)]), [727])
      ],
      combat({ mobRules: [{ mob: 'orc lieutenant', treat: 'never' }] })
    );
    expect(sent).toEqual([]);
  });
});

/*
 * Todo 818: MegaMUD's relationships as rows of `combat.mobRules` beside the
 * bands — friend, escape, hang up — and its *Not Hostile* on a banded row.
 * Each refusal has its control: the same room with no row.
 */
describe('a row that says what a monster is', () => {
  const room = (...occupants: RoomOccupant[]) => ({ ...EMPTY_CHARACTER.room, occupants });
  const rows = (...mobRules: CombatConfig['mobRules']) => combat({ mobRules });
  const swungAtBy = (name: string, ...occupants: RoomOccupant[]) =>
    state({
      room: room(...occupants),
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: [name] }
    });

  it('opens on a monster no row names (the control)', () => {
    const auto = make(combat());
    auto.onCharacter(state({ room: room(mob('giant rat', 'hostile')) }));
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  it('never opens on a friend, and says why', () => {
    const auto = make(rows({ mob: 'giant rat', treat: 'friend' }));
    auto.onCharacter(state({ room: room(mob('giant rat', 'hostile')) }));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `giant rat — ${t('automation.combat.refusedFriend', { target: 'giant rat' })}`
    ]);
  });

  it('does not hit a friend back, and does hit back one it would escape', () => {
    const friendly = make(rows({ mob: 'giant rat', treat: 'friend' }));
    friendly.onCharacter(swungAtBy('giant rat', mob('giant rat', 'hostile')));
    drain();
    expect(sent).toEqual([]);

    const dreaded = make(rows({ mob: 'black ooze', treat: 'escape' }));
    dreaded.onCharacter(swungAtBy('black ooze', mob('black ooze', 'hostile')));
    drain();
    expect(sent).toEqual(['a black ooze']);
  });

  /* MegaMUD's Avoid (2026-11-30, the sandworm on OCI): not attacked until it attacks. */
  it('walks past a monster set to avoid, and hits it back once it swings', () => {
    const auto = make(rows({ mob: 'sandworm', treat: 'avoid' }));
    auto.onCharacter(state({ room: room(mob('sandworm', 'hostile')) }));
    drain();
    expect(refusals()).toEqual([
      `sandworm — ${t('automation.combat.refusedAvoidRow', { target: 'sandworm' })}`
    ]);
    expect(sent).toEqual([]);

    auto.onCharacter(swungAtBy('sandworm', mob('sandworm', 'hostile')));
    drain();
    expect(sent).toEqual(['a sandworm']);
  });

  /* MegaMUD's Flee: *any other monsters are ignored* while it stands here. */
  it('opens nothing beside a monster whose row says to escape or hang up', () => {
    const fled = make(rows({ mob: 'black ooze', treat: 'escape' }));
    fled.onCharacter(
      state({ room: room(mob('giant rat', 'hostile'), mob('black ooze', 'hostile')) })
    );
    const hung = make(rows({ mob: 'stalker', treat: 'hangup' }));
    hung.onCharacter(state({ room: room(mob('giant rat', 'hostile'), mob('stalker', 'hostile')) }));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `giant rat — ${t('automation.combat.refusedBesideEscape', { target: 'black ooze' })}`,
      `giant rat — ${t('automation.combat.refusedBesideHangup', { target: 'stalker' })}`
    ]);
  });

  /* MegaMUD's Not Hostile: opened on only by *Attack Non-Hostiles*, `engage: all`. */
  it('does not open on a monster its row says does not attack first, and says both words', () => {
    const auto = make(rows({ mob: 'thug', treat: 'default', notHostile: true }));
    auto.onCharacter(state({ room: room(mob('thug', 'hostile')) }));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `thug — ${t('automation.combat.refusedRowNotHostileOverRealm', { target: 'thug' })}`
    ]);
  });

  it('opens on it at engage all', () => {
    const auto = make(
      combat({ engage: 'all', mobRules: [{ mob: 'thug', treat: 'default', notHostile: true }] })
    );
    auto.onCharacter(state({ room: room(mob('thug', 'hostile')) }));
    drain();
    expect(sent).toEqual(['a thug']);
  });

  /* A joiner is one certain to attack on sight: the row says this one will not. */
  it('does not bring in a monster its row says does not attack first when hitting back', () => {
    const ogre = fighter('orc warrior', 60, [bite(20, 60, 90)]);
    const rat = fighter('giant rat', 20, [bite(1, 3, 20)]);
    const bitten = () =>
      state({
        inCombat: true,
        room: room(ogre, rat),
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['giant rat'] }
      });
    make(combat({ engage: 'hostile' })).onCharacter(bitten());
    make(rows({ mob: 'orc warrior', treat: 'default', notHostile: true })).onCharacter(bitten());
    drain();
    expect(sent).toEqual(['a orc warrior', 'a giant rat']);
  });

  /* Hitting back is not opening, and bringing in what has not swung is (818, on review). */
  it('brings nothing in beside a monster it would escape', () => {
    const ogre = fighter('orc warrior', 60, [bite(20, 60, 90)]);
    const ooze = fighter('black ooze', 20, [bite(1, 3, 20)]);
    const bitten = () =>
      state({
        inCombat: true,
        room: room(ogre, ooze),
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['black ooze'] }
      });
    make(combat({ engage: 'hostile' })).onCharacter(bitten());
    make(rows({ mob: 'black ooze', treat: 'escape' })).onCharacter(bitten());
    drain();
    expect(sent).toEqual(['a orc warrior', 'a black ooze']);
  });
});

/*
 * 816's review, taken in 818: the backstab trace names the row only when the
 * row was the hold, not a spent or a refused opener.
 */
describe('why a backstab did not open', () => {
  const noBackstab = [{ mob: 'giant rat', treat: 'default' as const, noBackstab: true }];
  const rat = () =>
    state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } });
  /** Why the rat was picked, before anything is said about the opener. */
  const ranked = t('automation.combat.whyRankedAlone', { target: 'giant rat', band: 'default' });
  let said: string[];
  const reasons = () => said;
  beforeEach(() => {
    said = [];
    queue.dispose();
    queue = new CommandQueue(automation, {
      send: (command, intent) => {
        sent.push(command);
        said.push(intent.reason ?? '');
      }
    });
  });

  it('says the row withheld it, where it did', () => {
    const auto = make(combat({ opener: 'bs', mobRules: noBackstab }));
    auto.onCharacter(rat());
    expect(reasons()).toEqual([
      t('automation.combat.reason', {
        why: t('automation.combat.whyNoBackstab', { why: ranked, target: 'giant rat' })
      })
    ]);
  });

  it('does not blame the row for a backstab the realm refused', () => {
    const auto = make(combat({ opener: 'bs', mobRules: noBackstab }));
    auto.onBlock(block('attack-refused', { skill: 'backstab' }));
    auto.onCharacter(rat());
    expect(reasons()).toHaveLength(1);
    expect(reasons()).toEqual([t('automation.combat.reason', { why: ranked })]);
  });
});

/*
 * 816's review, taken in 818: a combat spell's Off and its Engaged can have a
 * guard's `moves to protect`, a prompt or any broadcast between them
 * (`Player.cs:6083-6188`); only the cast's own result, or the server moving on
 * to another command, says the fight broke.
 */
describe('what follows a cast’s Off', () => {
  const book = [
    { name: 'hold person', short: 'hold', level: 1, cost: 1 },
    { name: 'harm', short: 'harm', level: 1, cost: 1 }
  ];
  const kobold = { ...EMPTY_CHARACTER.room, occupants: [mob('tall kobold thief', 'hostile')] };
  const standing = () => state({ room: kobold, spellbook: book });
  const opened = (auto: AutoCombat) => {
    auto.onCharacter(standing());
    drain();
    auto.onCharacter(
      state({
        room: kobold,
        spellbook: book,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'tall kobold thief' }
      })
    );
  };
  const broadcast = () =>
    ({ ...block('player-arrives'), domain: 'room', text: 'Rend walks into the room.' }) as Block;

  it('keeps the fight through a broadcast before the engagement', () => {
    const auto = make(combat({ refreshRounds: 0 }));
    opened(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'harm tall kobold thief');
    auto.onBlock(broadcast(), null);
    auto.onBlock(block('combat-status', { status: 'Engaged' }), null);
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['a tall kobold thief']);
  });

  it('reads the fight as broken when the server answers the next command with none', () => {
    const auto = make(combat({ refreshRounds: 0 }));
    opened(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'hold tall kobold thief');
    auto.onBlock(broadcast(), null);
    auto.onBlock(block('unknown'), 'l');
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['a tall kobold thief', 'a tall kobold thief']);
  });
});

/*
 * festus, 2026-10-03 (todo 22; `2026-10-03_17-51-16_festus.mudcap.jsonl`
 * t=874079): an angry blood skeleton walked into Overgrown Forest Trail as
 * Festus stepped in at 319/319. The room's fight, replayed, is survived 13% of
 * the time, and the opening was turned down on `openAbove`; the skeleton
 * swung first 1,490 ms later. Auto-combat opens by the player's rules whatever
 * the odds (the user, 2026-10-03); the odds price a planned route.
 */
describe('opening a fight whatever the odds', () => {
  const skeleton = fighter('angry blood skeleton', 300, [bite(40, 110)]);
  const at = (hp: number): CharacterState =>
    state({
      vitals: { ...EMPTY_CHARACTER.vitals, hp, hpMax: 319 },
      progress: { ...EMPTY_CHARACTER.progress, level: 27 },
      room: { ...EMPTY_CHARACTER.room, name: 'Overgrown Forest Trail', occupants: [skeleton] }
    });
  const guard = (fled: FledEntry[] = []): OpeningGuard => ({ fled: () => fled });
  /*
   * The guard the capture's build had, with the replay's figure: what it asked
   * before opening. Nothing reads `opening` now; a build that did refuses here.
   */
  const deadly = {
    fled: () => [],
    opening: () => ({ survives: 0.13, worstRound: 156 }) as unknown as Survival
  } as OpeningGuard;
  const festus = (with_: OpeningGuard = deadly): AutoCombat =>
    make(
      combat({ attack: 'aa', engage: 'hostile' }),
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      with_
    );

  it('waits for the step, then attacks on the line that answers it, at full health', () => {
    const auto = festus();
    auto.noteMovePending(true);
    auto.onCharacter(at(319));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `angry blood skeleton — ${t('automation.combat.refusedMovePending')}`
    ]);

    auto.noteMovePending(false);
    auto.onCharacter(at(319));
    drain();
    expect(sent).toEqual(['aa angry blood skeleton']);
  });

  it('attacks hurt as well, with nothing rested towards first', () => {
    festus().onCharacter(at(120));
    drain();
    expect(sent).toEqual(['aa angry blood skeleton']);
  });

  /*
   * festus, 2026-10-04 (`2026-10-04_14-06-00_festus.mudcap.jsonl` t=149702
   * and t=234847): run from a large blood skeleton at level 27 at 13:55, it
   * followed him into the next room twice and was turned down as run from;
   * the hit-back went out only after its first round.
   */
  it('attacks a monster it ran from that attacks on sight', () => {
    const fled = [{ name: 'angry blood skeleton', level: 27, at: Date.now() }];
    festus(guard(fled)).onCharacter(at(319));
    drain();
    expect(sent).toEqual(['aa angry blood skeleton']);
  });

  it('leaves alone a passive monster it ran from, until it is two levels past it', () => {
    const golem: RoomOccupant = {
      ...fighter('stone golem', 300, [bite(40, 110)], { disposition: 'passive' }),
      disposition: 'passive'
    };
    const here = (level: number): CharacterState => ({
      ...at(319),
      progress: { ...EMPTY_CHARACTER.progress, level },
      room: { ...at(319).room, occupants: [golem] }
    });
    const auto = make(
      combat({ attack: 'aa', engage: 'all' }),
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      guard([{ name: 'stone golem', level: 27, at: Date.now() }])
    );
    auto.onCharacter(here(27));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `stone golem — ${t('automation.combat.refusedFled', { target: 'stone golem', level: 27, until: 29 })}`
    ]);
    auto.onCharacter(here(29));
    drain();
    expect(sent).toEqual(['aa stone golem']);
  });

  // 2026-10-22, the user: the word the server puts on a name never matters.
  it('leaves alone another spawn of the row it ran from, whatever word it wears', () => {
    const golem = fighter('stone golem', 300, [bite(40, 110)], { disposition: 'passive' });
    const small: RoomOccupant = {
      ...golem,
      name: 'small stone golem',
      disposition: 'passive',
      mob: { ...golem.mob!, name: 'stone golem', rawName: 'small stone golem' }
    };
    const auto = make(
      combat({ attack: 'aa', engage: 'all' }),
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      guard([{ name: 'stone golem', level: 27, at: Date.now() }])
    );
    auto.onCharacter({
      ...at(319),
      progress: { ...EMPTY_CHARACTER.progress, level: 27 },
      room: { ...at(319).room, occupants: [small] }
    });
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `small stone golem — ${t('automation.combat.refusedFled', { target: 'stone golem', level: 27, until: 29 })}`
    ]);
  });

  it('reads the levels and the minutes from the combat settings', () => {
    const golem: RoomOccupant = {
      ...fighter('stone golem', 300, [bite(40, 110)], { disposition: 'passive' }),
      disposition: 'passive'
    };
    const here = (level: number): CharacterState => ({
      ...at(319),
      progress: { ...EMPTY_CHARACTER.progress, level },
      room: { ...at(319).room, occupants: [golem] }
    });
    const ranAt = Date.now() - 5 * 60_000;
    const build = (over: Partial<CombatConfig>) =>
      make(
        combat({ attack: 'aa', engage: 'all', ...over }),
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        guard([{ name: 'stone golem', level: 27, at: ranAt }])
      );
    // Five levels wanted: two past is still left alone.
    build({ fledLevels: 5 }).onCharacter(here(29));
    drain();
    expect(sent).toEqual([]);
    // Forgotten after four minutes, and it was five minutes ago.
    build({ fledLevels: 5, fledForgetMinutes: 4 }).onCharacter(here(29));
    drain();
    expect(sent).toEqual(['aa stone golem']);
  });
});

/*
 * festus, 2026-10-03 (todo 20; `2026-10-03_10-53-22_festus.mudcap.jsonl`
 * t=9688784): three monsters in Forest Trail, the zombie swung, `aa big
 * stitched zombie` went out and `mihe` behind it. The server answered the heal
 * `*Combat Off*` alone, the tracker emptied the fight, and the next `aa` was
 * weighed as opening a new fight at 190 of 319, refused on the odds, and went
 * out only at the zombie's next swing five seconds later.
 */
describe('a fight a heal broke', () => {
  const trail = {
    ...EMPTY_CHARACTER.room,
    name: 'Forest Trail',
    occupants: [
      fighter('big stitched zombie', 300, [bite(20, 80)]),
      fighter('big skeletal acid beast', 300, [bite(10, 40)]),
      fighter('small scythe skeleton', 120, [bite(5, 15)])
    ]
  };
  const at = (over: Partial<CharacterState> = {}): CharacterState =>
    state({
      vitals: { ...EMPTY_CHARACTER.vitals, hp: 190, hpMax: 319 },
      room: trail,
      ...over
    });
  const fight = (target: string | null, attackers: string[]): CharacterState =>
    at({
      inCombat: target !== null,
      combat: { ...EMPTY_CHARACTER.combat, engaged: target !== null, target, attackers }
    });
  const all = ['big stitched zombie', 'big skeletal acid beast', 'small scythe skeleton'];
  /* Opening on nothing, so every `aa` here is the broken fight hit back. */
  const festus = (): AutoCombat => make(combat({ attack: 'aa', engage: 'none' }));
  const swungAt = (auto: AutoCombat): void => {
    auto.onCharacter(fight(null, ['big stitched zombie']));
    drain();
    expect(sent).toEqual(['aa big stitched zombie']);
    auto.onCharacter(fight('big stitched zombie', all));
  };

  it('goes back at the monster at once after the heal', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'mihe');
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual(['aa big stitched zombie', 'aa big stitched zombie']);
  });

  it('would not open the same room afresh (the control)', () => {
    const auto = festus();
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toHaveLength(1);
  });

  it('owes nothing once the fight is engaged again', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'mihe');
    auto.onCharacter(fight(null, []));
    auto.onCharacter(fight('big stitched zombie', []));
    drain();
    // The re-engaged fight ends on its own Off, answering the attack.
    auto.onBlock(block('combat-status', { status: 'Off' }), 'aa big stitched zombie');
    vi.advanceTimersByTime(tuning().combat.engageCooldownMs);
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual(['aa big stitched zombie', 'aa big stitched zombie']);
  });

  it('owes nothing to a fight the player broke off', () => {
    const auto = festus();
    swungAt(auto);
    auto.noteUserCommand('break');
    auto.onBlock(block('combat-status', { status: 'Off' }), 'break');
    auto.onCharacter(fight(null, []));
    vi.advanceTimersByTime(tuning().combat.breakStandoffMs + 1);
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual(['aa big stitched zombie']);
    // The control: a blow after the stand-down is still hit back.
    auto.onCharacter(fight(null, ['big stitched zombie']));
    drain();
    expect(sent).toEqual(['aa big stitched zombie', 'aa big stitched zombie']);
  });

  /* The teleport's `break` (`FleeGoto`, yang 2026-11-25): refused again, the fight is still here. */
  it('goes back at the monster after a break the client sent itself', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'break');
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual(['aa big stitched zombie', 'aa big stitched zombie']);
  });

  it('owes nothing in the next room', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'mihe');
    auto.onCharacter(at({ room: { ...trail, arrival: 1 } }));
    drain();
    expect(sent).toEqual(['aa big stitched zombie']);
  });
});

/*
 * Drain when hurt (todo 841, from fatavatar `89e3584`): a necrolyte's
 * `vampiric assault` and `necromantic storm` hurt the monster and heal the
 * caster (`Spell.cs:1418`), and stand in for the attack spells below
 * `drainBelow` until health is back to `drainTo`.
 */
describe('draining when hurt', () => {
  const spells = (over: Partial<SpellsConfig> = {}): SpellsConfig => ({
    ...DEFAULT_CONFIG.automation.spells,
    attack: 'ma',
    drain: 'aslt',
    drainBelow: 0.5,
    drainTo: 0.7,
    minMana: 0,
    ...over
  });
  const fight = (hp: number, mobCount = 1): CharacterState =>
    state({
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' },
      vitals: { ...EMPTY_CHARACTER.vitals, hp, hpMax: 100, mana: 80, manaMax: 100, manaType: 'MA' },
      room: {
        ...EMPTY_CHARACTER.room,
        occupants: Array.from({ length: mobCount }, (_, i) =>
          mob(i === 0 ? 'giant rat' : `giant rat ${i}`, 'hostile')
        )
      }
    });
  const round = (auto: AutoCombat, at: CharacterState): void => {
    auto.onCharacter(at);
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
  };
  const rounds = (): CombatConfig => combat({ engage: 'none', refreshRounds: 0 });
  const starts = t('automation.spells.drainStarts', { below: 50, to: 70 });

  it('casts the attack spell over the line and the drain under it, and says so', () => {
    const auto = make(rounds(), true, spells());
    round(auto, fight(90));
    expect(notices).not.toContain(starts);
    round(auto, fight(40));
    expect(sent).toEqual(['ma giant rat', 'aslt giant rat']);
    expect(kinds).toEqual(['attack-spell', 'drain-standin']);
    expect(notices).toContain(starts);
    expect(noticeKinds.get(starts)).toBe('drain-standin');
  });

  // Every change of spell restarts the round, so a drain lifting health just
  // over the line must not flip the fight back.
  it('keeps draining until health is back to drainTo', () => {
    const auto = make(rounds(), true, spells());
    round(auto, fight(40));
    round(auto, fight(60));
    expect(sent).toEqual(['aslt giant rat']);
    round(auto, fight(75));
    expect(sent).toEqual(['aslt giant rat', 'ma giant rat']);
    expect(notices).toContain(t('automation.spells.drainEnds'));
  });

  it('goes back at drainBelow when drainTo is 0', () => {
    const auto = make(rounds(), true, spells({ drainTo: 0 }));
    round(auto, fight(40));
    round(auto, fight(55));
    expect(sent).toEqual(['aslt giant rat', 'ma giant rat']);
  });

  it('never drains on an unknown maximum, or with drainBelow at 0', () => {
    const unknown = make(rounds(), true, spells());
    round(unknown, { ...fight(10), vitals: { ...fight(10).vitals, hpMax: null } });
    const off = make(rounds(), true, spells({ drainBelow: 0 }));
    round(off, fight(10));
    expect(sent).toEqual(['ma giant rat', 'ma giant rat']);
    expect(notices).not.toContain(starts);
  });

  it('says nothing about draining when no drain is set', () => {
    const auto = make(rounds(), true, spells({ drain: '' }));
    round(auto, fight(40));
    expect(sent).toEqual(['ma giant rat']);
    expect(notices).not.toContain(starts);
  });

  it('casts the room drain instead of the room spell in a crowd', () => {
    const auto = make(
      rounds(),
      true,
      spells({ areaAttack: 'pclo', areaDrain: 'nsto', areaMinMana: 0 })
    );
    round(auto, fight(90, 3));
    round(auto, fight(40, 3));
    expect(sent).toEqual(['pclo', 'nsto']);
  });

  // No room drain: the single drain heals, the room spell does not.
  it('casts the single drain ahead of the room spell when no room drain is set', () => {
    const auto = make(rounds(), true, spells({ areaAttack: 'pclo', areaMinMana: 0 }));
    round(auto, fight(40, 3));
    expect(sent).toEqual(['aslt giant rat']);
  });

  // `vampiric assault` affects the living only; against the undead the server
  // says it has no effect, and the fight goes back to the ordinary choice.
  it('goes back to the attack spell once the drain has no effect on the target', () => {
    const auto = make(rounds(), true, spells());
    round(auto, fight(40));
    auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
    round(auto, fight(40));
    expect(sent).toEqual(['aslt giant rat', 'ma giant rat']);
    expect(notices).toContain(t('automation.combat.drainIneffective', { spell: 'aslt' }));
  });

  describe('with Auto Choose on and the drain field blank', () => {
    const rows: Record<string, WorldSpell> = {
      'vampiric assault': {
        id: 1438,
        name: 'vampiric assault',
        short: 'aslt',
        level: 35,
        mana: 10,
        targets: 8,
        power: [5, 5],
        abilities: [[8, 0]]
      } as WorldSpell,
      'fire jet': {
        id: 9,
        name: 'fire jet',
        short: 'fjet',
        level: 6,
        mana: 5,
        targets: 8,
        power: [30, 55]
      } as WorldSpell,
      // A hit that ends in a heal on the caster: a drain by its EndCast.
      'soul rend': {
        id: 20,
        name: 'soul rend',
        short: 'rend',
        level: 30,
        mana: 10,
        targets: 8,
        power: [5, 5],
        abilities: [
          [17, 0],
          [151, 21]
        ]
      } as WorldSpell,
      // The same, cast at the room: Auto Choose weighs single targets only.
      'necromantic storm': {
        id: 899,
        name: 'necromantic storm',
        short: 'nsto',
        level: 30,
        mana: 10,
        targets: 12,
        power: [5, 5],
        abilities: [[8, 0]]
      } as WorldSpell
    };
    const byId = (id: number): WorldSpell | null =>
      id === 21
        ? ({ id: 21, name: 'suck the life force', abilities: [[18, 0]] } as WorldSpell)
        : null;
    const choosing = (): AutoCombat =>
      new AutoCombat(
        rounds(),
        true,
        queue,
        { notice: (m) => notices.push(m), onTheGround: () => false, combatOn: () => true },
        spells({ attack: '', drain: '', autoChoose: true }),
        (name) => rows[name] ?? null,
        undefined,
        undefined,
        byId
      );
    const booked = (hp: number, book: string[]): CharacterState => ({
      ...fight(hp),
      progress: { ...EMPTY_CHARACTER.progress, level: 40 },
      spellbook: book.map((name) => ({
        name,
        short: rows[name]?.short ?? null,
        level: rows[name]?.level ?? 1,
        cost: rows[name]?.mana ?? 1
      })) as CharacterState['spellbook']
    });

    it('picks the drain from the spell list', () => {
      const auto = choosing();
      round(auto, booked(90, ['vampiric assault', 'fire jet']));
      round(auto, booked(40, ['vampiric assault', 'fire jet']));
      expect(sent).toEqual(['fjet giant rat', 'aslt giant rat']);
      expect(notices).toContain(starts);
    });

    it('picks a drain known by what it ends in', () => {
      const auto = choosing();
      round(auto, booked(40, ['soul rend', 'fire jet']));
      expect(sent).toEqual(['rend giant rat']);
      expect(notices).toContain(starts);
    });

    it('says nothing about draining when the spell list holds no drain it could pick', () => {
      const auto = choosing();
      round(auto, booked(40, ['fire jet']));
      round(auto, booked(40, ['fire jet', 'necromantic storm']));
      expect(sent).toEqual(['fjet giant rat']);
      expect(notices).not.toContain(starts);
    });
  });
});

/*
 * Todo 74: an attack queued before a death went out in the temple
 * (*Your command had no effect.*), and one while mortally wounded was refused.
 */
describe('an attack asked again at the send', () => {
  const here = (
    hp: number | null,
    occupants: string[],
    attackers: string[] = []
  ): CharacterState => ({
    ...EMPTY_CHARACTER,
    vitals: { ...EMPTY_CHARACTER.vitals, hp },
    room: {
      ...EMPTY_CHARACTER.room,
      occupants: occupants.map((name) => ({ name, kind: 'mob' }) as never)
    },
    combat: { ...EMPTY_CHARACTER.combat, attackers }
  });

  it('still goes with the monster in the room, or swinging at the character', () => {
    expect(canStillHit(here(40, ['mad wizard']), 'mad wizard')).toBe(true);
    expect(canStillHit(here(40, [], ['mad wizard']), 'mad wizard')).toBe(true);
  });

  it('is dropped once the character is down or the monster is not here', () => {
    expect(canStillHit(here(-4, ['mad wizard']), 'mad wizard')).toBe(false);
    expect(canStillHit(here(57, []), 'mad wizard')).toBe(false);
  });
});

/*
 * A monster the realm data says to avoid (`MobAvoid`) is not opened on, but is
 * hit back once it swings and joined when the leader fights it. festus killed
 * the sleazy shopkeeper, who has no attacks, for 0 experience (2026-10-04).
 */
describe('a monster the realm data says to avoid', () => {
  const shopkeeper = () =>
    fighter('sleazy shopkeeper', 100, [], { profiles: [], avoid: 'no-experience' });
  const statue = fighter('obsidian statue', 300, [bite(8, 30, 100)], { avoid: 'no-experience' });
  const alone = (who: RoomOccupant) =>
    state({ room: { ...EMPTY_CHARACTER.room, occupants: [who] } });

  it('is not opened on, and says why', () => {
    const auto = make(combat());
    auto.onCharacter(alone(shopkeeper()));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `sleazy shopkeeper — ${t('automation.combat.refusedAvoided', {
        target: 'sleazy shopkeeper',
        why: t('automation.avoid.noExperience')
      })}`
    ]);
  });

  /* The positive control: the player's own row says to fight it. */
  it('is opened on when the player’s row lists it', () => {
    const auto = make(combat({ mobRules: [{ mob: 'sleazy shopkeeper', treat: 'default' }] }));
    auto.onCharacter(alone(shopkeeper()));
    drain();
    expect(sent).toEqual(['a sleazy shopkeeper']);
  });

  it('is hit back once it swings', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({
        inCombat: true,
        room: { ...EMPTY_CHARACTER.room, occupants: [statue] },
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['obsidian statue'] }
      })
    );
    drain();
    expect(sent).toEqual(['a obsidian statue']);
  });

  it('is not joined into another fight before it swings', () => {
    const ogre = (over: Partial<MobEntity> = {}): RoomOccupant =>
      fighter('orc warrior', 60, [bite(20, 60, 90)], over);
    const bitten = (over: Partial<MobEntity> = {}): CharacterState =>
      state({
        inCombat: true,
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [ogre(over), fighter('giant rat', 20, [bite(1, 3, 20)])]
        },
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, attackers: ['giant rat'] }
      });
    // The positive control: unmarked, the heavier bystander is taken first.
    make(combat()).onCharacter(bitten());
    make(combat()).onCharacter(bitten({ avoid: 'no-experience' }));
    drain();
    expect(sent).toEqual(['a orc warrior', 'a giant rat']);
  });

  it('is joined when the leader attacks it', () => {
    const auto = make(combat());
    auto.configure(combat(), true, undefined, {
      ...DEFAULT_CONFIG.automation.party,
      assistLeader: true
    });
    auto.onCharacter(
      state({
        party: {
          ...EMPTY_CHARACTER.party,
          following: 'Brackle',
          engaged: { Brackle: { kind: 'mob', target: 'sleazy shopkeeper', at: Date.now() } }
        },
        room: { ...EMPTY_CHARACTER.room, occupants: [shopkeeper()] }
      })
    );
    drain();
    expect(sent).toEqual(['a sleazy shopkeeper']);
  });

  it('is fought when it attacks a party member', () => {
    const auto = make(combat());
    auto.configure(combat(), true, undefined, {
      ...DEFAULT_CONFIG.automation.party,
      assistLeader: false,
      defendParty: true
    });
    auto.onCharacter(
      state({
        party: {
          ...EMPTY_CHARACTER.party,
          threatened: { Brackle: { target: 'obsidian statue', at: Date.now() } }
        },
        room: { ...EMPTY_CHARACTER.room, occupants: [statue] }
      })
    );
    drain();
    expect(sent).toEqual(['a obsidian statue']);
  });
});

/*
 * A weapon that cannot hurt the monster (todo 46). The realm's rows answer
 * before the attack (`weaponReach`); the server's own `Your weapon has no
 * effect against this monster!` answers after it, with this hand.
 */
describe('a weapon that cannot hurt the monster', () => {
  const golem = { ...EMPTY_CHARACTER.room, occupants: [mob('stone golem', 'hostile')] };
  const holding = (weapon: string): CharacterState =>
    state({
      room: golem,
      inventory: {
        ...EMPTY_CHARACTER.inventory,
        items: [{ name: weapon, source: 'wire', slot: WEAPON_HAND, equipped: true, charges: null }]
      }
    });
  const reaching = (answer: WeaponReach, wielded: string[] = []) =>
    make(combat(), true, undefined, undefined, undefined, undefined, undefined, {
      reach: () => answer,
      wield: (_state, weapon) => wielded.push(weapon)
    });

  it('does not open on a monster nothing carried can hurt, and says why', () => {
    const auto = reaching({ kind: 'cannot' });
    auto.onCharacter(holding('club'));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `stone golem — ${t('automation.combat.refusedCannotHurt', { target: 'stone golem' })}`
    ]);
  });

  it('puts the carried weapon that can in hand before the attack', () => {
    const wielded: string[] = [];
    const auto = reaching({ kind: 'swap', weapon: 'golden pike' }, wielded);
    auto.onCharacter(holding('club'));
    drain();
    expect(wielded).toEqual(['golden pike']);
    expect(sent).toEqual(['a stone golem']);
  });

  it('takes nothing from the pack with Swap Weapon When Immune off, and says why', () => {
    const wielded: string[] = [];
    const auto = make(
      combat({ swapWeapons: false }),
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        reach: () => ({ kind: 'swap', weapon: 'golden pike' }),
        wield: (_state, weapon) => wielded.push(weapon)
      }
    );
    auto.onCharacter(holding('club'));
    drain();
    expect(wielded).toEqual([]);
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `stone golem — ${t('automation.combat.refusedCannotHurt', { target: 'stone golem' })}`
    ]);
  });

  it('lets a set-up attack spell open on a monster the hand cannot hurt', () => {
    const spells = {
      ...DEFAULT_CONFIG.automation.spells,
      attack: 'harm',
      autoChoose: false,
      minMana: 0
    };
    const auto = make(combat(), true, spells, undefined, undefined, undefined, undefined, {
      reach: () => ({ kind: 'cannot' })
    });
    const mana = { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' as const };
    auto.onCharacter({ ...holding('club'), vitals: mana });
    drain();
    expect(sent).toEqual(['harm stone golem']);
    expect(refusals()).toEqual([]);
  });

  it('stops attacking once the server says the hand has no effect, until the hand changes', () => {
    const auto = reaching({ kind: 'unknown' });
    auto.onCharacter(holding('club'));
    drain();
    expect(sent).toEqual(['a stone golem']);
    auto.onBlock(block('attack-ineffective', { weapon: 'weapon', target: 'monster' }));

    vi.advanceTimersByTime(tuning().combat.engageCooldownMs + 1);
    auto.onCharacter(holding('club'));
    drain();
    expect(sent).toEqual(['a stone golem']);

    // Positive control: another weapon in hand, and the attack goes again.
    auto.onCharacter(holding('golden pike'));
    drain();
    expect(sent).toEqual(['a stone golem', 'a stone golem']);
  });
});

/*
 * A boss this character is flagged for (the realm's handoff to client
 * developers, 2026-12-06, section 3; no capture until 2026-12-20). The room
 * marks it `(Petrified)`, every attack on it is refused, and the other
 * monsters in the room are fought as usual.
 */
describe('a boss this character is flagged for', () => {
  const room = (...names: string[]): CharacterState['room'] => ({
    ...EMPTY_CHARACTER.room,
    occupants: names.map((name) => mob(name, 'hostile'))
  });

  it('is not attacked while the room marks it petrified, and the one beside it is', () => {
    const alone = make(combat());
    alone.onCharacter(state({ room: room('ancient dragon (Petrified)') }));
    drain();
    expect(sent).toEqual([]);

    const auto = make(combat());
    auto.onCharacter(state({ room: room('ancient dragon (Petrified)', 'orc guard') }));
    drain();
    expect(sent).toEqual(['a orc guard']);
  });

  it('stops attacking a monster the server refuses, for the time it states, and says so', () => {
    const auto = make(combat());
    auto.onCharacter(state({ room: room('ancient dragon') }));
    drain();
    expect(sent).toEqual(['a ancient dragon']);
    auto.onBlock(block('attack-forbidden', { target: 'ancient dragon', left: '42m' }));
    expect(notices).toContain(
      t('automation.combat.bossFlagged', { target: 'ancient dragon', left: '42m' })
    );

    vi.advanceTimersByTime(tuning().combat.engageCooldownMs + 1);
    auto.onCharacter(state({ room: room('ancient dragon') }));
    drain();
    expect(sent).toEqual(['a ancient dragon']);

    // Positive control: past the high end of 42m the same monster is attacked again.
    vi.advanceTimersByTime(43 * 60 * 1000);
    auto.onCharacter(state({ room: room('ancient dragon') }));
    drain();
    expect(sent).toEqual(['a ancient dragon', 'a ancient dragon']);
  });

  it('does not open on a boss the kill just flagged, before the room shows the tag', () => {
    const auto = make(combat());
    auto.onBlock(block('boss-flagged', { target: 'ancient dragon', left: '5h' }));
    auto.onCharacter(state({ room: room('ancient dragon') }));
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * Attacking last in a party (`AttackLast`): a member's attack is answered with
 * the fight's own attack at their monster, and nothing else is sent for it.
 */
describe('attacking last', () => {
  const member = (name: string) => partyMember(name, { health: 1 });
  const fighting = (target: string | null = 'giant rat'): CharacterState =>
    state({
      inCombat: target !== null,
      combat: { ...EMPTY_CHARACTER.combat, engaged: target !== null, target },
      party: { ...EMPTY_CHARACTER.party, members: [member('Vaelor'), member('Soul')] },
      room: {
        ...EMPTY_CHARACTER.room,
        occupants: [mob('giant rat', 'hostile'), mob('orc rogue', 'hostile')]
      }
    });
  const attackingLast = (attackLast: boolean, settings: CombatConfig = combat()): AutoCombat => {
    const auto = make(settings);
    auto.configure(settings, true, undefined, { ...DEFAULT_CONFIG.automation.party, attackLast });
    return auto;
  };

  it('attacks again after a member attacks, at the member’s monster', () => {
    const auto = attackingLast(true);
    auto.onCharacter(fighting());
    drain();
    expect(sent).toEqual([]);
    auto.onBlock(block('player-attacks', { attacker: 'Soul', target: 'orc rogue.' }));
    drain();
    expect(sent).toEqual(['a orc rogue']);
    expect(kinds).toEqual(['attack-last']);
  });

  // The user, 2026-10-25: whatever this character was fighting, or nothing.
  it('answers a member opening a fight this character is not in', () => {
    const auto = attackingLast(true);
    auto.onCharacter(fighting(null));
    drain();
    sent.length = 0;
    kinds.length = 0;
    auto.onBlock(block('player-attacks', { attacker: 'Soul', target: 'orc rogue.' }));
    drain();
    expect(sent).toEqual(['a orc rogue']);
    expect(kinds).toEqual(['attack-last']);
  });

  // On review: a switch is an opening, and passes what one does.
  it('switches only past the gates an opening passes, and traces the decline', () => {
    const fleeing = combat({ mobRules: [{ mob: 'black ooze', treat: 'escape' }] });
    const auto = attackingLast(true, fleeing);
    const beside = fighting('orc rogue');
    const withOoze: CharacterState = {
      ...beside,
      room: { ...beside.room, occupants: [...beside.room.occupants, mob('black ooze', 'hostile')] }
    };
    auto.onCharacter(withOoze);
    drain();
    sent.length = 0;
    decisions.length = 0;
    // An escape row's monster stands here: nothing is opened beside it.
    auto.onBlock(block('player-attacks', { attacker: 'Soul', target: 'orc rogue.' }));
    drain();
    expect(sent).toEqual(['a orc rogue']);
    // That was the monster already fought; a switch to the rat is declined, said.
    auto.onBlock(block('player-attacks', { attacker: 'Soul', target: 'giant rat.' }));
    drain();
    expect(sent).toEqual(['a orc rogue']);
    expect(decisions.at(-1)).toMatchObject({ target: 'giant rat', acted: false });
  });

  // The user, 2026-12-08: `bs` turns the monster as `aa` does, so the backstab is not thrown away.
  describe('a backstabber', () => {
    const waiting = (stealth: CharacterState['stealth']): CharacterState =>
      state({
        stealth,
        party: { ...EMPTY_CHARACTER.party, members: [member('Vaelor'), member('Soul')] },
        room: { ...EMPTY_CHARACTER.room, occupants: [mob('orc rogue', 'passive')] }
      });

    it('answers with the backstab its fight still owes, then the attack', () => {
      const auto = attackingLast(true, combat({ opener: 'bs' }));
      auto.onCharacter(waiting('sneaking'));
      drain();
      expect(sent).toEqual([]);
      auto.onBlock(block('player-attacks', { attacker: 'Soul', target: 'orc rogue.' }));
      drain();
      expect(sent).toEqual(['bs orc rogue']);
      expect(kinds).toEqual(['attack-last']);
      // The opener is spent: the next answer in the fight is the attack, still in the shadows.
      auto.onCharacter({ ...waiting('sneaking'), inCombat: true });
      auto.onBlock(block('player-attacks', { attacker: 'Soul', target: 'orc rogue.' }));
      drain();
      expect(sent).toEqual(['bs orc rogue', 'a orc rogue']);
    });

    it('says a backstab the monster’s row withholds, and attacks', () => {
      const said: string[] = [];
      queue.dispose();
      queue = new CommandQueue(automation, {
        send: (command, intent) => {
          sent.push(command);
          said.push(intent.reason ?? '');
        }
      });
      const rows = [{ mob: 'orc rogue', treat: 'default' as const, noBackstab: true }];
      const auto = attackingLast(true, combat({ opener: 'bs', mobRules: rows }));
      // In a fight it did not open, so the switch to the member's monster still owes the backstab.
      auto.onCharacter({ ...fighting(), stealth: 'sneaking' });
      drain();
      expect(sent).toEqual([]);
      auto.onBlock(block('player-attacks', { attacker: 'Soul', target: 'orc rogue.' }));
      drain();
      expect(sent).toEqual(['a orc rogue']);
      const why = t('automation.party.reasonAttackLast', { member: 'Soul', target: 'orc rogue' });
      expect(said).toEqual([
        t('automation.combat.reason', {
          why: t('automation.combat.whyNoBackstab', { why, target: 'orc rogue' })
        })
      ]);
    });

    it('answers with the attack where the realm can see it', () => {
      const auto = attackingLast(true, combat({ opener: 'bs' }));
      auto.onCharacter(waiting('seen'));
      drain();
      expect(sent).toEqual([]);
      auto.onBlock(block('player-attacks', { attacker: 'Soul', target: 'orc rogue.' }));
      drain();
      expect(sent).toEqual(['a orc rogue']);
    });
  });

  it('sends nothing for a member’s attack with the setting off', () => {
    const off = attackingLast(false);
    off.onCharacter(fighting());
    off.onBlock(block('player-attacks', { attacker: 'Soul', target: 'giant rat.' }));
    drain();
    expect(sent).toEqual([]);
    // Positive control: the same attack with the setting on.
    const on = attackingLast(true);
    on.onCharacter(fighting());
    on.onBlock(block('player-attacks', { attacker: 'Soul', target: 'giant rat.' }));
    drain();
    expect(sent).toEqual(['a giant rat']);
  });
});
