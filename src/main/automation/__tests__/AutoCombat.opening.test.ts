/**
 * AutoCombat: opening a fight, choosing the target, refusing and saying why.
 * Helpers and hooks: `AutoCombat.harness.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoCombat, type OpeningGuard } from '../AutoCombat';
import type { RowDecline, WeaponReach } from '../../../shared/reach';
import type { FledEntry } from '../../../shared/fled';
import type { Survival } from '../../../shared/survival';
import { CommandQueue } from '../CommandQueue';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { ANY, sentence } from '../../app/copyMatch';
import { DEFAULT_CONFIG, type CombatConfig } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  NO_AFFLICTIONS,
  type CharacterState,
  type PartyMember,
  type RoomOccupant
} from '../../../shared/character';
import { laidFromTable, mergeMobRules } from '../../../shared/mobRules';
import type { ItemEntity, MobEntity } from '../../../shared/entities';
import { GUARDED_BY_ABILITY } from '../../../shared/guards';
import { WEAPON_HAND } from '../../../shared/items';
import { RowArms } from '../RowArms';
import { menacePlayerOf } from '../../../shared/verdict';
import {
  automation,
  bite,
  block,
  combat,
  decisions,
  drain,
  fighter,
  make,
  mob,
  player,
  notices,
  queue,
  refusals,
  sent,
  setQueue,
  setSent,
  state,
  switched,
  switchedOff,
  unplaced,
  useAutoCombatHarness,
  walking,
  who
} from './AutoCombat.harness';

useAutoCombatHarness();

describe('opening a fight', () => {
  it('attacks a monster the realm data says would have attacked anyway', () => {
    const auto = make(combat());
    auto.onCharacter(
      state({ room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] } })
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /* Soul on themajorbbs, 2026-12-28: afraid, 21 `aa beholder` in 105 s, each refused. */
  it('opens nothing while afraid, and says so', () => {
    const auto = make(combat());
    const room = { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] };
    auto.onCharacter(state({ room, afflictions: { ...NO_AFFLICTIONS, afraid: 'yes' } }));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([`giant rat — ${t('automation.combat.refusedAfraid')}`]);
    // The positive control: the fear gone, the same room is opened on.
    auto.onCharacter(state({ room, afflictions: { ...NO_AFFLICTIONS, afraid: 'no' } }));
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
    setSent([]);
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

/* Issue 32: MegaMUD's Attack In Reverse Order, for a partner on another script. */
describe('attacking in reverse order', () => {
  // The weighing takes the shaman, listed first; reversed, the kobold is.
  const occupants = [
    fighter('wererat shaman', 40, [bite(10, 30, 60)]),
    fighter('kobold thief', 30, [bite(1, 8, 15)])
  ];
  const following = { ...EMPTY_CHARACTER.party, following: 'Brackle' };
  const joined = {
    ...EMPTY_CHARACTER.party,
    members: [{ name: 'Soul', invited: false } as PartyMember]
  };

  function fightIn(
    attackReverse: boolean,
    party: CharacterState['party'] | null,
    config = combat(),
    room = occupants
  ): void {
    const auto = make(config);
    auto.configure(config, true, undefined, { ...DEFAULT_CONFIG.automation.party, attackReverse });
    const here = { ...EMPTY_CHARACTER.room, occupants: room };
    auto.onCharacter(state(party === null ? { room: here } : { party, room: here }));
    drain();
  }

  const because = (): string | undefined => decisions.find((decision) => decision.acted)?.because;

  it('takes the last listed first while following or joined, and says why', () => {
    fightIn(true, following);
    fightIn(true, joined);
    expect(sent).toEqual(['a kobold thief', 'a kobold thief']);
    expect(because()).toBe(
      t('automation.combat.whyReversed', { target: 'kobold thief', count: 2 })
    );
  });

  it('weighs the room as before out of a party, or with the option off', () => {
    fightIn(true, null);
    fightIn(false, following);
    expect(sent).toEqual(['a wererat shaman', 'a wererat shaman']);
  });

  it('keeps a band ahead of the reversed order, and names the band', () => {
    fightIn(true, following, combat({ mobRules: [{ mob: 'wererat shaman', treat: 'high' }] }));
    expect(sent).toEqual(['a wererat shaman']);
    expect(because()).toBe(
      t('automation.combat.whyRanked', { target: 'wererat shaman', band: 'high', count: 2 })
    );
  });

  it('says the reversal decided a tie inside a written band', () => {
    const rules = combat({
      mobRules: [
        { mob: 'wererat shaman', treat: 'high' },
        { mob: 'kobold thief', treat: 'high' }
      ]
    });
    fightIn(true, following, rules);
    expect(sent).toEqual(['a kobold thief']);
    expect(because()).toBe(
      t('automation.combat.whyReversed', { target: 'kobold thief', count: 2 })
    );
  });

  it('still goes for a guard before what it protects', () => {
    const [shaman, kobold] = occupants as [RoomOccupant, RoomOccupant];
    const ward = {
      ...kobold,
      mob: { ...kobold.mob!, abilities: [[GUARDED_BY_ABILITY, 20] as [number, number]] }
    };
    const guard = { ...shaman, mob: { ...shaman.mob!, ids: [20] } };
    fightIn(true, following, combat(), [guard, ward]);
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

  it('does nothing while the session only moves, its switch left on', () => {
    let moveOnly = true;
    const extra = { moveOnly: () => moveOnly };
    const auto = make(combat(), true, undefined, undefined, undefined, undefined, undefined, extra);
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual([]);
    // Positive control: the same room with the pause over is fought.
    moveOnly = false;
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual(['a giant rat']);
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

  it('refuses on a route when the room holds more monsters than it was told to take on', () => {
    const auto = walking(combat({ maxMobs: 1 }));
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
   * Issue 31: Max Monsters in Room counts only on a route or a loop (Ray,
   * 2026-12-24). Drizzt stepped into six dark-elves by hand and stood beside
   * Alanon, who fought them alone; a walk that has arrived, at a boss for one,
   * fights whatever the room holds.
   */
  it('counts the monsters only while a route or a loop is under way', () => {
    let underway = true;
    const auto = walking(combat({ maxMobs: 1 }), () => underway);
    const crowded = state({
      room: {
        ...EMPTY_CHARACTER.room,
        occupants: [mob('giant rat', 'hostile'), mob('kobold thief', 'hostile')]
      }
    });
    expect(auto.quarry(crowded)).toBe(false);
    auto.onCharacter(crowded);
    drain();
    expect(refusals()).toEqual([
      `giant rat — ${t('automation.combat.refusedMaxMobs', { here: 2, max: 1 })}`
    ]);
    expect(sent).toEqual([]);

    underway = false;
    expect(auto.quarry(crowded)).toBe(true);
    auto.onCharacter(crowded);
    drain();
    expect(sent).toEqual(['a giant rat']);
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
    const auto = walking(combat({ engage: 'all', minMobs: 2 }));
    expect(auto.quarry(state({ room }))).toBe(false);
    const two = { ...room, occupants: [...room.occupants, mob('kobold', 'hostile')] };
    expect(auto.quarry(state({ room: two }))).toBe(true);
  });

  it('is not asked for in a room with nothing in it worth stopping for', () => {
    const auto = make(combat());
    expect(auto.quarry(state())).toBe(false);
  });

  /*
   * Every fight sign asks on every line (the gear, the rest, the search, the
   * blessings). Weighed each time, ten bats cost Cretin's client 82 ms of a
   * 443 ms read on OCI (2026-12-12 06:00:54 UTC).
   */
  it('weighs nothing to answer, where opening on the same room does', () => {
    let weighings = 0;
    const two = { ...room, occupants: [...room.occupants, mob('kobold', 'hostile')] };
    const auto = make(combat(), true, undefined, undefined, undefined, undefined, undefined, {
      menacePlayer: (now) => {
        weighings += 1;
        const unread = { combat: null, magery: null, crits: 0, family: null };
        return menacePlayerOf(now, unread, () => null);
      }
    });
    expect(auto.quarry(state({ room: two }))).toBe(true);
    expect(weighings).toBe(0);
    // Positive control: the opening itself ranks the two by the weighing.
    auto.onCharacter(state({ room: two }));
    expect(weighings).toBeGreaterThan(0);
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
    const auto = walking(combat({ maxMobs: 1 }));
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
    const auto = walking(combat({ maxMobs: 1 }));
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
    const auto = walking(combat({ engage: 'all', minMobs: 3 }));
    auto.onCharacter(inRoom(mob('giant rat', 'hostile'), mob('kobold', 'hostile')));
    drain();
    expect(sent).toEqual([]);

    sent.length = 0;
    const enough = walking(combat({ engage: 'all', minMobs: 3 }));
    enough.onCharacter(
      inRoom(mob('giant rat', 'hostile'), mob('kobold', 'hostile'), mob('thug', 'hostile'))
    );
    drain();
    expect(sent).toEqual(['a giant rat']);
  });

  /*
   * Cretin, 2026-12-25: stepped in on an efreeti by hand with Min Monsters in
   * Room 3. The room spell killed the four salamanders, and the efreeti was
   * left alone until the player typed the attack.
   */
  it('counts the minimum only while a route or a loop is under way', () => {
    let underway = true;
    const auto = walking(combat({ minMobs: 3 }), () => underway);
    const lair = inRoom(mob('efreeti', 'hostile'));
    expect(auto.quarry(lair)).toBe(false);
    auto.onCharacter(lair);
    drain();
    expect(refusals()).toEqual([
      `efreeti — ${t('automation.combat.refusedMinMobs', { here: 1, min: 3 })}`
    ]);
    expect(sent).toEqual([]);

    underway = false;
    expect(auto.quarry(lair)).toBe(true);
    auto.onCharacter(lair);
    drain();
    expect(sent).toEqual(['a efreeti']);
  });

  /* Cretin, 2026-12-25: he dressed against an aged titan this had left alone. */
  describe('which monsters are foes', () => {
    const titan = mob('aged titan', 'passive');
    const foes = (over: Partial<CombatConfig>, ...mobs: RoomOccupant[]): string[] =>
      walking(combat({ engage: 'all', ...over }))
        .foes(inRoom(...mobs))
        .map((each) => each.name);

    it('counts a passive one only where it would be opened on', () => {
      expect(foes({}, titan)).toEqual(['aged titan']);
      expect(foes({ minMobs: 3 }, titan)).toEqual([]);
      expect(foes({ engage: 'hostile' }, titan)).toEqual([]);
      expect(switchedOff(combat({ engage: 'all' })).foes(inRoom(titan))).toEqual([]);
    });

    it('counts one that attacks first, or might, in a room too small to open in', () => {
      expect(foes({ minMobs: 3 }, mob('giant rat', 'hostile'), titan)).toEqual(['giant rat']);
      // No alignment read yet: whether it attacks is unknown, which is not no.
      expect(foes({ minMobs: 3 }, mob('dark monk', 'hates-good'))).toEqual(['dark monk']);
    });

    it('still leaves one alone that it would not open on, while another is fought', () => {
      const auto = walking(combat({ engage: 'all', minMobs: 3 }));
      const room = inRoom(mob('giant rat', 'hostile'), titan);
      const running = {
        ...room,
        inCombat: true,
        combat: { ...room.combat, target: 'giant rat', attackers: ['giant rat'] }
      };
      expect(auto.foes(running).map((each) => each.name)).toEqual(['giant rat']);
    });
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
      const auto = walking(combat({ engage: 'all', minMobs: 3, mobRules: stop }));
      const room = inRoom(mob('giant rat', 'hostile'), mob('cave bear', 'hostile'));
      expect(auto.quarry(room)).toBe(true);
      auto.onCharacter(room);
      drain();
      expect(sent).toEqual(['a cave bear']);

      // Control: the same room without the row is walked past.
      sent.length = 0;
      const plain = walking(combat({ engage: 'all', minMobs: 3 }));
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
      const crowd = walking(combat({ engage: 'all', maxMobs: 1, mobRules: stop }));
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
    setQueue(
      new CommandQueue(automation, {
        send: (command, intent) => {
          sent.push(command);
          said.push(intent.reason ?? '');
        }
      })
    );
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
    setQueue(
      new CommandQueue(automation, {
        send: (command, intent) => {
          sent.push(command);
          said.push(intent.reason ?? '');
        }
      })
    );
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

  /*
   * Yang's `ju` and the spectral knight, whose `ReqToHit` (158) only the
   * enchanted dagger meets: a jumpkick swings no weapon (OCI, 2026-12-24).
   */
  it.each([
    ['the attack', combat({ attack: 'ju' })],
    ['the opener', combat({ attack: 'ju', opener: 'ju' })]
  ])('swings the weapon, not %s, at a monster only that weapon hurts', (_which, config) => {
    const open = (abilities: Array<[number, number]>): string[] => {
      sent.length = 0;
      const auto = make(config, true, undefined, undefined, undefined, undefined, undefined, {
        reach: () => ({ kind: 'hurts' })
      });
      const golem = mob('stone golem', 'hostile');
      golem.mob = { name: 'stone golem', source: 'mdb', abilities } as MobEntity;
      auto.onCharacter({
        ...holding('golden pike'),
        room: { ...EMPTY_CHARACTER.room, occupants: [golem] }
      });
      drain();
      return [...sent];
    };
    expect(open([[158, 3]])).toEqual(['a stone golem']);
    // Positive control: any other monster is jumpkicked.
    expect(open([[28, 3]])).toEqual(['ju stone golem']);
  });

  /*
   * A monster row's weapon (`MobRule.wield`) goes in hand whatever the hand
   * can do, and with Swap Weapon When Immune off too: Soul's row asks for the
   * wicked bone scythe at the gemstone juggernaut (MajorBBS, 2026-12-28).
   */
  it("asks the reach for the row's weapon and wields it as the row's, swap switch off", () => {
    const asked: Array<string | null> = [];
    const wielded: string[] = [];
    const rows = [{ mob: 'stone golem', treat: 'high' as const, wield: 'golden pike' }];
    const auto = make(
      combat({ swapWeapons: false, mobRules: rows }),
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        reach: (_state, _target, _refused, wanted) => {
          asked.push(wanted);
          return wanted === null ? { kind: 'hurts' } : { kind: 'swap', weapon: 'golden pike' };
        },
        wield: (_state, weapon, _target, why) => wielded.push(`${weapon} (${why})`)
      }
    );
    auto.onCharacter(holding('club'));
    drain();
    expect(asked).toContain('golden pike');
    expect(wielded).toEqual(['golden pike (row)']);
    expect(sent).toEqual(['a stone golem']);
  });

  it("says why the row's weapon stays in the pack, and fights with the hand", () => {
    const rows = [{ mob: 'stone golem', treat: 'high' as const, wield: 'golden pike' }];
    const asked: string[] = [];
    const auto = make(
      combat({ mobRules: rows }),
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        reach: () => ({ kind: 'hurts' }),
        rowDecline: (_state, target, wanted) => {
          asked.push(`${wanted} at ${target}`);
          return 'barred';
        }
      }
    );
    auto.onCharacter(holding('club'));
    drain();
    expect(asked).toEqual(['golden pike at stone golem']);
    expect(sent).toEqual(['a stone golem']);
    expect(notices).toContainEqual(
      t('automation.gear.rowWeaponBarred', { weapon: 'golden pike', target: 'stone golem' })
    );
  });

  it("says the row's weapon is missing when the reach swaps to another one", () => {
    const rows = [{ mob: 'stone golem', treat: 'high' as const, wield: 'wicked bone scythe' }];
    const wielded: string[] = [];
    const auto = make(
      combat({ mobRules: rows }),
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        reach: () => ({ kind: 'swap', weapon: 'golden pike' }),
        wield: (_state, weapon, _target, why) => wielded.push(`${weapon} (${why})`),
        rowDecline: () => 'missing'
      }
    );
    auto.onCharacter(holding('club'));
    drain();
    expect(wielded).toEqual(['golden pike (reach)']);
    expect(notices).toContainEqual(
      t('automation.gear.rowWeaponMissing', { weapon: 'wicked bone scythe', target: 'stone golem' })
    );
  });

  /*
   * The server hangs a modifier on the row's name (`large beholder`), and the
   * typed attack is what everything else is fought with (the user, 2026-12-28).
   */
  it("attacks with the row's word, under a modifier too, and the typed word elsewhere", () => {
    const rows = [{ mob: 'beholder', treat: 'high' as const, attack: 'smash' }];
    const opens = (printed: string, realm: string): string[] => {
      sent.length = 0;
      const auto = make(
        combat({ attack: 'aa', mobRules: rows }),
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { attackWord: () => 'aa' }
      );
      const who = mob(printed, 'hostile');
      who.mob = { name: realm, source: 'mdb', abilities: [] } as unknown as MobEntity;
      auto.onCharacter({
        ...holding('club'),
        room: { ...EMPTY_CHARACTER.room, occupants: [who] }
      });
      drain();
      return [...sent];
    };
    expect(opens('beholder', 'beholder')).toEqual(['smash beholder']);
    expect(opens('large beholder', 'beholder')).toEqual(['smash large beholder']);
    expect(opens('stone golem', 'stone golem')).toEqual(['aa stone golem']);
  });

  /*
   * Soul on OCI, 2026-12-28 22:01:24 UTC: the dagger and shield went back in one
   * burst with `aa stone elemental`, the server answered neither `wear`, and
   * the scythe stayed in hand. The next fight waits until they are on.
   */
  it.each([
    { doing: 'opens', engage: 'all' as const, attackers: [] },
    { doing: 'hits back', engage: 'none' as const, attackers: ['stone golem'] }
  ])('never $doing while a weapon wielded for a monster is going back, and says why', (each) => {
    let owed: string | null = 'club, buckler';
    const auto = make(
      combat({ engage: each.engage }),
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { owedBack: () => owed }
    );
    const with_ = (weapon: string): CharacterState => {
      const base = holding(weapon);
      return { ...base, combat: { ...base.combat, attackers: each.attackers } };
    };
    auto.onCharacter(with_('golden pike'));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `stone golem — ${t('automation.combat.refusedOwedBack', { items: 'club, buckler' })}`
    ]);
    // The line that shows them on is the one the attack goes on.
    owed = null;
    auto.onCharacter(with_('club'));
    drain();
    expect(sent).toEqual(['a stone golem']);
  });

  // A `wear` breaks stealth, so the backstab would land as an ordinary blow.
  it("opens with the row's attack, not a backstab, where its weapon has to go in hand", () => {
    const open = (reach: WeaponReach): string[] => {
      sent.length = 0;
      const rows = [
        { mob: 'stone golem', treat: 'high' as const, attack: 'smash', wield: 'golden pike' }
      ];
      const auto = make(
        combat({ opener: 'bs', mobRules: rows }),
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { reach: () => reach }
      );
      auto.onCharacter(holding('club'));
      drain();
      return [...sent];
    };
    expect(open({ kind: 'swap', weapon: 'golden pike' })).toEqual(['smash stone golem']);
    // Positive control: the row's weapon in hand already leaves the backstab alone.
    expect(open({ kind: 'hurts' })).toEqual(['bs stone golem']);
  });

  describe('an opening after an opening (RowArms)', () => {
    const rows = [{ mob: 'beholder', treat: 'high' as const, wield: 'wicked bone scythe' }];
    const armed = (answer: () => RowDecline | null) => {
      const said: string[] = [];
      const kept: string[] = [];
      const arms = new RowArms(
        {
          rowDecline: answer,
          keepWeapon: (_state, target) => kept.push(target),
          notice: (message) => said.push(message)
        },
        () => ({ mobRules: rows, smashWeapon: '' })
      );
      const open = (target: string) => arms.arm(holding('club'), target, target, { kind: 'hurts' });
      return { said, kept, open };
    };

    it('says why the weapon stays in the pack once, until it can go in again', () => {
      let answer: RowDecline | null = 'missing';
      const { said, open } = armed(() => answer);
      open('beholder');
      open('beholder');
      expect(said).toHaveLength(1);
      answer = null;
      open('beholder');
      answer = 'missing';
      open('beholder');
      expect(said).toHaveLength(2);
    });

    it("keeps the lent weapon for the next monster its row names it for, and no other's", () => {
      const { kept, open } = armed(() => null);
      open('beholder');
      open('orc');
      expect(kept).toEqual(['beholder']);
    });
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

  /* The room spell's crowd is the attack choice's; asked from the spell path, it must not ask the spell path back. */
  it('opens three golems the hand cannot hurt on the room spell', () => {
    const spells = {
      ...DEFAULT_CONFIG.automation.spells,
      attack: 'harm',
      areaAttack: 'pclo',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      autoChoose: false,
      minMana: 0
    };
    const auto = make(combat(), true, spells, undefined, undefined, undefined, undefined, {
      reach: () => ({ kind: 'cannot' })
    });
    const mana = { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' as const };
    const golems = Array.from({ length: 3 }, () => mob('stone golem', 'hostile'));
    auto.onCharacter({
      ...holding('club'),
      vitals: mana,
      room: { ...EMPTY_CHARACTER.room, occupants: golems }
    });
    drain();
    expect(sent).toEqual(['pclo']);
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

  /*
   * Festus, 2026-12-24 17:16:05: `Your fists have no effect against this
   * monster!`, the greataxe back within the second, and no attack until the
   * player pressed Enter eight seconds later.
   */
  it('attacks as soon as the hand changes, without waiting out the refused attack', () => {
    const auto = reaching({ kind: 'unknown' });
    auto.onCharacter(holding('club'));
    drain();
    auto.onBlock(block('attack-ineffective', { weapon: 'weapon', target: 'monster' }));
    auto.onCharacter(holding('club'));
    drain();
    expect(sent).toEqual(['a stone golem']);
    auto.onCharacter(holding('golden pike'));
    drain();
    expect(sent).toEqual(['a stone golem', 'a stone golem']);
  });

  /* The same evening: a two-hander off for the large silvery cross's `use`. */
  it.each([
    { doing: 'opens', engage: 'all' as const, attackers: [] },
    { doing: 'hits back', engage: 'none' as const, attackers: ['stone golem'] }
  ])('never $doing while the weapon is off for a bless item, and says why', (each) => {
    const awaited = { back: 'greataxe', bless: 'large silvery cross' };
    const auto = make(
      combat({ engage: each.engage }),
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        weaponAwaited: (now) =>
          now.inventory.items.some((item) => item.name === 'greataxe') ? null : awaited
      }
    );
    const with_ = (weapon: string): CharacterState => {
      const base = holding(weapon);
      return { ...base, combat: { ...base.combat, attackers: each.attackers } };
    };
    auto.onCharacter(with_('large silvery cross'));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `stone golem — ${t('automation.combat.refusedWeaponAwaited', awaited)}`
    ]);
    // The line that has the weapon back is the one the attack goes on.
    auto.onCharacter(with_('greataxe'));
    drain();
    expect(sent).toEqual(['a stone golem']);
  });
});

/*
 * Cretin on OCI, 2026-12-12 06:00:54 UTC: the fighting set's two `wear`s went
 * behind `msto` and broke the fight it had begun. The gear is told of the
 * attack before the attack is queued, so its `wear`s are ahead in the band.
 */
describe('telling the gear a fight is about to open', () => {
  const room = { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] };
  /** What had reached the wire when the gear was told, and for which monster. */
  const told = (opens: string[]) => ({
    opens: (_state: CharacterState, target: string) => {
      opens.push(`${target}, with ${sent.length} sent`);
    }
  });

  it('says so ahead of the attack', () => {
    const opens: string[] = [];
    const auto = make(combat(), true, undefined, undefined, undefined, undefined, undefined, {
      ...told(opens)
    });
    auto.onCharacter(state({ room }));
    drain();
    expect(opens).toEqual(['giant rat, with 0 sent']);
    expect(sent).toEqual(['a giant rat']);
  });

  it('says nothing ahead of a backstab, whose set a wear would break the stealth of', () => {
    const opens: string[] = [];
    const auto = make(
      combat({ opener: 'bs' }),
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { ...told(opens) }
    );
    auto.onCharacter(state({ room }));
    drain();
    expect(sent).toEqual(['bs giant rat']);
    expect(opens).toEqual([]);
  });
});
