/**
 * AutoCombat: hitting back, the attack word, one target, breaks, the party and attacking last.
 * Helpers and hooks: `AutoCombat.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { AutoCombat, canStillHit } from '../AutoCombat';
import { CommandQueue } from '../CommandQueue';
import { LoopFight } from '../LoopFight';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { DEFAULT_CONFIG, type CombatConfig } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  partyMember,
  type CharacterState,
  type RoomOccupant
} from '../../../shared/character';
import type { MobEntity } from '../../../shared/entities';
import { GUARDED_BY_ABILITY } from '../../../shared/guards';
import { WEAPON_HAND } from '../../../shared/items';
import {
  automation,
  bite,
  block,
  combat,
  decisions,
  down,
  drain,
  fighter,
  kinds,
  make,
  mob,
  noticeKinds,
  notices,
  player,
  queue,
  refusals,
  sent,
  setDown,
  setQueue,
  setSpeed,
  speed,
  state,
  switchedOff,
  useAutoCombatHarness,
  walking,
  who
} from './AutoCombat.harness';

useAutoCombatHarness();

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
    setDown(true);
    for (let round = 0; round < 3; round += 1) {
      auto.onBlock(block('mob-hits'));
      vi.advanceTimersByTime(200);
    }
    drain();
    expect(sent).toEqual([]);

    setDown(false);
    auto.onBlock(block('mob-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['']);
  });

  /*
   * Cretin, OCI 2026-12-12: `The vampire bat … falls dead!` beside a big, a
   * small and an angry vampire bat takes nobody off the list, and only the
   * room can say which is left.
   */
  it('re-reads the room at once when a death sentence names none of several', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 3 }));
    const fighting = state({
      room,
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
    });
    auto.onCharacter(fighting);
    // The control: a sentence the room settled asks for nothing.
    auto.onBlock(block('mob-dies', { mob: 'giant rat' }));
    drain();
    expect(sent).toEqual([]);
    auto.onBlock(block('mob-dies', { mobs: 'giant rat|fat giant rat' }));
    auto.onBlock(block('mob-dies', { mobs: 'giant rat|fat giant rat' }));
    drain();
    expect(sent).toEqual(['']);
    expect(kinds).toEqual(['room-refresh']);
  });

  it('takes no such look at a room the sentences emptied, or with the looks switched off', () => {
    const fighting = state({
      room,
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
    });
    const off = make(combat({ engage: 'none', refreshRounds: 0 }));
    off.onCharacter(fighting);
    off.onBlock(block('mob-dies', { mobs: 'giant rat|fat giant rat' }));
    drain();
    expect(sent).toEqual([]);
    const auto = make(combat({ engage: 'none', refreshRounds: 3 }));
    auto.onCharacter(fighting);
    // Held behind the player's half-typed line, the room empties before it goes.
    queue.noteTyping(true);
    auto.onBlock(block('mob-dies', { mobs: 'giant rat|fat giant rat' }));
    auto.onCharacter({ ...fighting, room: { ...fighting.room, occupants: [] } });
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Ray, 2026-12-21: a kill's Off is followed at once by the next attack, on
   * the list the room's lines keep, and a bare Enter goes beside it as the
   * backstop for what they missed (Ragtop's fierce dark goblin, themajorbbs).
   */
  it('re-reads the room after a kill’s Off without holding the next attack', () => {
    const auto = make(combat({ refreshRounds: 3 }));
    const fighting = state({
      room,
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
    });
    auto.onCharacter(fighting);
    // The control: an Off with no kill before it asks for no look.
    auto.onBlock(block('combat-status', { status: 'Off' }), 'a giant rat');
    drain();
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(tuning().combat.engageCooldownMs + 1);
    auto.onCharacter(fighting);
    auto.onBlock(block('user-gain-experience'));
    auto.onBlock(block('combat-status', { status: 'Off' }), 'a giant rat');
    auto.onCharacter(state({ room }));
    drain();
    // The attack first, the Enter behind it.
    expect(sent).toEqual(['a giant rat', '']);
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
      moveOnly: () => false,
      weaponAwaited: () => null,
      owedBack: () => null,
      underway: () => false,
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
    setSpeed(5);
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

describe('a fight the lap waits for', () => {
  /*
   * Soul at Crimson Fortress, Entrance (OCI, 2026-12-27 03:27:16): 15 flaming
   * zombies under a `never` row swinging, `inCombat` never set, and the lap
   * held for 12 hours on a fight nothing fought.
   */
  it('does not hold the lap in a room of only never-attack monsters swinging', () => {
    const zombies = ['big flaming zombie', 'small flaming zombie', 'fierce flaming zombie'];
    const rules = zombies.map((name) => ({ mob: name, treat: 'never' as const }));
    const swungAt = (occupants: RoomOccupant[]): CharacterState =>
      state({
        room: { ...EMPTY_CHARACTER.room, name: 'Crimson Fortress, Entrance', occupants },
        combat: { ...EMPTY_CHARACTER.combat, attackers: [...zombies] }
      });
    const auto = make(combat({ engage: 'hostile', mobRules: rules }));
    const held = (at: CharacterState): boolean => {
      const fight = new LoopFight({ willFight: () => auto.wouldFight(at) }, Date.now, () => {});
      const holds = fight.holds(at);
      fight.forget();
      return holds;
    };
    const only = zombies.map((name) => fighter(name, 80, [bite(5, 20)]));
    // Positive control: one monster auto-combat attacks among them holds the lap.
    expect(held(swungAt([...only, fighter('giant rat', 10, [bite(1, 4)])]))).toBe(true);
    expect(held(swungAt(only))).toBe(false);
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

  /*
   * Issue 31: Drizzt and Entreri, Max Monsters in Room 5, stood beside Alanon
   * in Royal Entry Hall while the dark-elf queen and five guards beat Alanon
   * down. Stood still, the count is not asked; on a route it still is.
   */
  it('defends in a room over Max Monsters in Room unless a route or loop is under way', () => {
    let underway = true;
    const config = { ...DEFAULT_CONFIG.automation.combat, engage: 'none' as const, maxMobs: 5 };
    const auto = walking(config, () => underway);
    auto.configure(config, true, undefined, party);
    const guards = Array.from({ length: 5 }, () => mob('dark-elf royal guard', 'hostile'));
    const hall = state({
      party: threatened('dark-elf queen'),
      room: { ...EMPTY_CHARACTER.room, occupants: [mob('dark-elf queen', 'hostile'), ...guards] }
    });
    auto.onCharacter(hall);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
    expect(refusals()).toEqual([
      `dark-elf queen — ${t('automation.combat.refusedMaxMobs', { here: 6, max: 5 })}`
    ]);

    underway = false;
    auto.onCharacter(hall);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['a dark-elf queen']);
    expect(kinds.at(-1)).toBe('defend-party');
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

  // Soul attacks last on MajorBBS: a member who hits the boss first opens his fight with it.
  it("fights the member's monster with its row's weapon and attack", () => {
    const wielded: string[] = [];
    const rows = [
      { mob: 'orc rogue', treat: 'high' as const, attack: 'smash', wield: 'nexus spear' }
    ];
    const settings = combat({ mobRules: rows });
    const auto = make(settings, true, undefined, undefined, undefined, undefined, undefined, {
      reach: (_state, _target, _refused, wanted) =>
        wanted === null ? { kind: 'hurts' } : { kind: 'swap', weapon: wanted },
      wield: (_state, weapon, target, why) => wielded.push(`${weapon} at ${target} (${why})`)
    });
    auto.configure(settings, true, undefined, {
      ...DEFAULT_CONFIG.automation.party,
      attackLast: true
    });
    auto.onCharacter(fighting());
    drain();
    expect(wielded).toEqual([]);
    auto.onBlock(block('player-attacks', { attacker: 'Soul', target: 'orc rogue.' }));
    drain();
    expect(wielded).toEqual(['nexus spear at orc rogue (row)']);
    expect(sent).toEqual(['smash orc rogue']);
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
      setQueue(
        new CommandQueue(automation, {
          send: (command, intent) => {
            sent.push(command);
            said.push(intent.reason ?? '');
          }
        })
      );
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

  /*
   * OCI, yang3's wire 2026-12-31 05:07:19 and :27: Yin and Yang both attack
   * last. Yang opened on `large mummy` by its own rules, answered `Yin moves to
   * attack large mummy.` three times in 90 ms, and did the same again on
   * `mummy` in the next room. Nothing holds the opening back for a member who
   * attacks last too, so each still attacks first by its own rules.
   */
  it('opens on the next monster and sends that one attack to a member who attacks last too', () => {
    const auto = attackingLast(true);
    const tomb = (monster: string, arrival: number, engaged: boolean): CharacterState =>
      state({
        inCombat: engaged,
        combat: { ...EMPTY_CHARACTER.combat, engaged, target: engaged ? monster : null },
        party: { ...EMPTY_CHARACTER.party, members: [member('Vaelor'), member('Yin')] },
        room: { ...EMPTY_CHARACTER.room, arrival, occupants: [mob(monster, 'hostile')] }
      });
    const yinAttacks = (monster: string, times: number): void => {
      for (let line = 0; line < times; line += 1) {
        auto.onBlock(block('player-attacks', { attacker: 'Yin', target: `${monster}.` }));
        drain();
      }
    };
    auto.onCharacter(tomb('large mummy', 1, false));
    drain();
    expect(sent).toEqual(['a large mummy']);
    auto.onCharacter(tomb('large mummy', 1, true));
    yinAttacks('large mummy', 4);
    // Positive control: until Yin is found out, each of its attacks is answered.
    expect(sent.length).toBe(1 + tuning().combat.attackLastTries);
    sent.length = 0;
    auto.onCharacter(tomb('mummy', 2, false));
    drain();
    expect(sent).toEqual(['a mummy']);
    auto.onCharacter(tomb('mummy', 2, true));
    yinAttacks('mummy', 5);
    expect(sent).toEqual(['a mummy']);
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
