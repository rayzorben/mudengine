/**
 * WorldGraph against the real and the shipped realm data.
 * Helpers and hooks: `WorldGraph.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { WorldGraph, edgeBlock, edgePenalty } from '../WorldGraph';
import type { Traveller } from '../WorldGraph';
import { leg } from '../navigation/plan';
import { Router } from '../Router';
import { planRealmOf } from '../navigation/realm';
import type { Landing, RoomId } from '../../../shared/world';
import { itemsWanted, landingRooms } from '../../../shared/world';
import { roomId } from '../../../shared/world';
import { DEFAULT_HUNT_CHOICES } from '../../../shared/huntChoices';
import { tuning } from '../../app/tuning';
import { WINS } from './WorldGraph.harness';

describe('the real realm data', () => {
  const file = path.resolve('resources/world/paradigm.jsonl.gz');
  const available = fs.existsSync(file);
  const graph = available ? WorldGraph.load(file) : null;

  it.runIf(available)('loads every room', () => {
    expect(graph!.size).toBeGreaterThan(50_000);
    expect(graph!.info.rooms).toBe(graph!.size);
  });

  /*
   * Cretin, 2026-12-18: from the wreck to the Large Mound the walk bought a
   * skiff and went through Tasloi Village, where it fought nasty tasloi
   * hunters and hung up at 12% health. The jungle way is the vine bridge,
   * whose trap always drops whoever crosses into one of six mud pits.
   */
  it.runIf(available)(
    'drops off the vine bridge into the jungle rather than sail to Tasloi',
    () => {
      const trap = graph!.get(16, 1206)!.exits.find((exit) => exit.direction === 'e')!.requirement;
      expect(trap?.spellEffect).toBe('scatters');
      expect(landingRooms(trap!.landing!)).toHaveLength(6);
      expect(trap?.hit).toMatchObject({ name: 'fall from bridge', most: 150 });
      const village = (room: { name: string; lair?: string }): number | null =>
        room.lair === undefined ? null : /Tasloi/.test(room.name) ? 0.4 : 0.05;
      const traveller: Traveller = {
        packKnown: true,
        level: 40,
        shareOfHealth: (points) => points / 318,
        danger: village
      };
      const way = graph!.route(roomId(16, 1514), roomId(16, 1405), traveller);
      expect(way.blocked).toBe(false);
      expect(way.steps.at(-1)).toMatchObject({ from: '16/1206', scatter: { rooms: 6 } });
      expect(way.steps.some((step) => /Tasloi|Ocean/.test(step.name))).toBe(false);
    }
  );

  it.runIf(available)('knows the room the live server put us in', () => {
    // Verified against gmud-tgs:2427: the client reported "Bank of Godfrey"
    // with exits north, east and a closed gate west.
    const room = graph!.get(1, 297);
    expect(room?.name).toBe('Bank of Godfrey');
    expect(room?.exits.map((e) => e.direction).sort()).toEqual(['e', 'n', 'w']);
    expect(room?.exits.find((e) => e.direction === 'w')?.requirement?.kind).toBe('door');
  });

  /*
   * todo 03, 2026-09-06: *"route from 1, 1377 to 1, 2260 took the wrong route
   * ... it tried to go east at 1, 1422 which is the wrong class, it should
   * have tried at 1, 1423."*
   *
   * The crypt is fifteen rooms all called `Crypt, Shadowed Hall` in a line,
   * whose east exits read `Class: 1 OK` through `Class: 15 OK` — one class
   * each. Priced as an unevaluable condition they all cost the same, so A*
   * took whichever lay first on the shortest path and the walk was answered
   * `You may not go through this exit!`.
   *
   * Against the shipped realm rather than a fixture, because the fixture that
   * would prove this *is* the realm: the maze, the class ids and the join from
   * `Class: Paladin` to row 3 are all in the file.
   */
  it.runIf(available)("walks a class-gated maze by the character's own class", () => {
    const paladin = graph!.classNamed('Paladin')?.id ?? null;
    expect(paladin).toBe(3);

    // The two doors the report names, as the realm states them.
    const wrong = graph!.get(1, 1422)?.exits.find((exit) => exit.direction === 'e');
    const right = graph!.get(1, 1423)?.exits.find((exit) => exit.direction === 'e');
    expect(wrong?.requirement?.classOk).toBe(6);
    expect(right?.requirement?.classOk).toBe(3);

    const route = graph!.route(roomId(1, 1377), roomId(1, 2260), { classId: paladin });
    expect(route.blocked).toBe(false);
    /*
     * The assertion that matters is not which way it went but that it never
     * steps through a door this class is refused at — a route checked only at
     * 1/1422 would pass while walking into `Class: 6 OK` two rooms further on.
     */
    for (const step of route.steps) {
      const gate = step.requirement;
      if (gate?.kind !== 'class') continue;
      expect(gate.classOk === undefined || gate.classOk === paladin).toBe(true);
      expect(gate.classNo).not.toBe(paladin);
    }
    // And it does take the one the report names, from the room it names.
    expect(
      route.steps.some((step) => step.from === roomId(1, 1423) && step.direction === 'e')
    ).toBe(true);
    expect(
      route.steps.some((step) => step.from === roomId(1, 1422) && step.direction === 'e')
    ).toBe(false);
  });

  /* And a character whose sheet nobody has read is still given a route: the
     gate is discouraged, never pruned, or an unread sheet would strand it. */
  it.runIf(available)('still routes a character whose class is unknown', () => {
    const route = graph!.route(roomId(1, 1377), roomId(1, 2260), {});
    expect(route.blocked).toBe(false);
    expect(route.steps.length).toBeGreaterThan(0);
  });

  /*
   * todo 00, 2026-09-06: the seven conditions todo 03 left at the flat
   * unevaluable price, each surveyed against both realm databases on this
   * machine and given whatever the data actually settles.
   *
   * This one is the survey itself, asserted rather than remembered: every
   * gated instruction the shipped realm holds is *read*, not merely
   * classified. A kind that parses to a kind and no numbers is a chip with
   * nothing in it and a price that cannot be computed, which is exactly the
   * state all seven were in.
   */
  it.runIf(available)('reads the numbers out of every gated instruction it ships', () => {
    const seen = new Map<string, number>();
    let unread = 0;
    for (const room of graph!.everyRoom()) {
      for (const exit of room.exits) {
        const gate = exit.requirement;
        if (!gate) continue;
        seen.set(gate.kind, (seen.get(gate.kind) ?? 0) + 1);
        const read =
          gate.kind === 'race'
            ? gate.raceOk !== undefined || gate.raceNo !== undefined
            : gate.kind === 'alignment'
              ? gate.minAlignment !== undefined
              : gate.kind === 'ability'
                ? // `Ability: 0` is the realm's empty slot; the id is dropped
                  // and the exit is plain, which is a reading and not a miss.
                  // Everything else states the window as well as the id, since
                  // the window is the comparison `abil`'s counters answer.
                  (gate.abilityId !== undefined && gate.abilities !== undefined) ||
                  gate.raw.startsWith('Ability: 0 ')
                : gate.kind === 'cast'
                  ? gate.spellEffect !== undefined || gate.raw === 'Cast: pre-0, post-0'
                  : gate.kind === 'spell'
                    ? gate.spellEffect !== undefined
                    : gate.kind === 'item'
                      ? gate.keyId !== undefined || gate.raw.endsWith(': 0')
                      : true;
        if (!read) unread += 1;
      }
    }
    expect(unread).toBe(0);
    // The survey, so a realm rebuilt from a different database that lost one of
    // these fails here rather than silently routing round a gate that is gone.
    expect(seen.get('race')).toBe(2);
    expect(seen.get('alignment')).toBe(14);
    expect(seen.get('ability')).toBe(9);
    expect(seen.get('cast')).toBe(293);
    expect(seen.get('spell')).toBe(22);
    expect(seen.get('timed')).toBe(1);
    expect(seen.get('item')).toBe(268);
  });

  /*
   * A cast exit never refuses anybody — and 217 of the 293 fire a teleport, so
   * the room the exit table names is not the room the character is standing in
   * a moment later. **Where it puts them is read**, not merely that it does:
   * `Spell.cs` teleports to the ability's modifier, or to the spell's own
   * rolled `MinBase`–`MaxBase` when that modifier is zero.
   *
   * `8/1797 w` is one of the 108 `gloomy teleport` exits: the table says it
   * leads to 8/1806 and the spell rolls a room in 8/633–656. Twenty-four
   * outcomes, so nobody can say which — a draw.
   */
  it.runIf(available)('reads where a cast exit puts you, and whether it can say', () => {
    const scatter = graph!.get(8, 1797)?.exits.find((exit) => exit.direction === 'w');
    expect(scatter?.requirement?.raw).toBe('Cast: pre-0, post-1257');
    expect(scatter?.requirement?.spellEffect).toBe('scatters');
    expect(scatter?.requirement?.landing).toEqual({
      spell: 1257,
      name: 'gloomy teleport',
      map: 8,
      low: 633,
      high: 656
    });
    // A draw is a wall to everything that wants to *arrive* somewhere; the
    // router prices it elsewhere (`scatterCosts`) and never as an edge.
    expect(edgePenalty(scatter!.requirement, {})).toBe(100_000);

    /*
     * And the other half: `hallway teleport` rolls 2982 to 2982, which is one
     * room, so the Marble Rooms' wrong squares have an address — the Grand
     * Hallway. Priced as the ordinary step it is, and walked *there*.
     */
    const wrong = graph!.get(17, 3082)?.exits.find((exit) => exit.direction === 'e');
    expect(wrong?.requirement?.spellEffect).toBe('teleports');
    expect(wrong?.requirement?.landing).toMatchObject({ map: 17, low: 2982, high: 2982 });
    expect(edgePenalty(wrong!.requirement, {})).toBe(0);
    const out = graph!.route(roomId(17, 3082), roomId(17, 2982), {});
    expect(out.blocked).toBe(false);
    expect(out.steps).toHaveLength(1);
    expect(out.steps[0]!.name).toBe('Grand Hallway');

    // Every one of them, and every kind of them: the split is the realm's.
    const effects = new Map<string, number>();
    for (const room of graph!.everyRoom()) {
      for (const exit of room.exits) {
        if (exit.requirement?.kind !== 'cast') continue;
        effects.set(
          exit.requirement.spellEffect ?? 'none',
          (effects.get(exit.requirement.spellEffect ?? 'none') ?? 0) + 1
        );
      }
    }
    // Since format 95 the pyramid's fourth floor's 40 `arch fail` exits are draws and
    // 14/10023's `study` a teleport, no longer scripts.
    expect(effects.get('scatters')).toBe(208);
    expect(effects.get('teleports')).toBe(50);
    expect(effects.get('script')).toBe(20);
    expect(effects.get('plain')).toBe(14);
    // `Cast: pre-0, post-0` names no spell, and the server builds a plain exit.
    expect(effects.get('none')).toBe(1);
  });

  /*
   * The chain, not the spell in front of you.
   *
   * `EndCast` hands the character *another* spell when this one ends, and two
   * of the shipped realm's cast exits carry a spell that says nothing at all
   * on its own: `timer` (685) is `EndCast 686`, and 686 is `pyramid 1
   * teleport` — a `TextBlock`, a realm script this client does not convert.
   * Read one row deep, both looked like plain corridors and cost nothing.
   *
   * And the other direction: `holding breath` ends in `drowning`, which does
   * damage — a character effect. Damage does not stop anybody arriving, so
   * that one is a corridor, and following the chain is what establishes it
   * rather than assuming it.
   */
  it('follows a spell that only names another spell', () => {
    const scripted = [...graph!.everyRoom()]
      .flatMap((room) => room.exits)
      .filter((exit) => exit.requirement?.castPre === 685 || exit.requirement?.castPre === 732);
    expect(scripted.length).toBeGreaterThan(0);
    for (const exit of scripted) expect(exit.requirement?.spellEffect).toBe('script');

    const breath = [...graph!.everyRoom()]
      .flatMap((room) => room.exits)
      .find((exit) => exit.requirement?.castPre === 512);
    expect(breath?.requirement?.spellEffect).toBe('plain');
  });

  /*
   * And a wall rather than a prune, which is the whole of the decision: the
   * character standing inside a scatter maze needs a way out, and re-planning
   * after each unexpected arrival is how anybody gets out of one. Pruning
   * every scattering exit would strand them.
   */
  it.runIf(available)('still offers a way out of a maze that scatters you', () => {
    const route = graph!.route(roomId(8, 1797), roomId(1, 1), {});
    expect(route.blocked).toBe(false);
    expect(route.steps.length).toBeGreaterThan(0);
  });

  /*
   * **The old man in the padded cell** (todo 00).
   *
   * 9/1259 is behind the one entrance to the Warped Asylum, and stepping
   * through it casts `asylum`, which rolls a room in 9/1183–1206: twenty-four
   * outcomes, and the plan cannot continue past it because nobody knows which.
   * So the plan ends at the scatter and carries what the rest is expected to
   * cost, which is what `scatterCosts` solves.
   *
   * The figure is checked against a second implementation below rather than
   * remembered — and both were checked against 20,000 simulated plays of the
   * asylum under the policy they imply, which averaged 10.007 moves from the
   * Asylum Ward against the 10 they solve (2026-09-14).
   */
  it.runIf(available)('plans as far as the draw, and prices the rest of it', () => {
    const route = graph!.route(roomId(2, 2568), roomId(9, 1259), {});
    expect(route.blocked).toBe(false);
    // The walk to the ward is real; the step through the door is the last one.
    expect(route.steps.at(-1)).toMatchObject({
      from: roomId(9, 1182),
      to: roomId(9, 1259),
      direction: 'w'
    });
    const drawn = route.steps.at(-1)!.scatter;
    expect(drawn?.landing.name).toBe('asylum');
    expect(drawn?.rooms).toBe(24);
    expect(route.steps.filter((step) => step.scatter !== undefined)).toHaveLength(1);

    /*
     * The control: exact value iteration over the whole asylum block, room by
     * room, with no compression at all — where `scatterCosts` solves a fixed
     * point over the six *spells* using one sweep each, this walks all 108
     * rooms and every move out of each. Two different arithmetics; one answer.
     *
     * **Climbing from zero rather than falling from infinity**, which is the
     * one thing both have to get right: the mean over a landing set holding
     * one unreachable room is infinite, so a pessimistic iteration never takes
     * its first step and reports *no way* about a maze anybody can walk out of.
     */
    const block: RoomId[] = [];
    for (let number = 1182; number <= 1290; number += 1) block.push(roomId(9, number));
    const value = new Map<RoomId, number>(block.map((id) => [id, 0]));
    const goal = roomId(9, 1259);
    value.set(goal, 0);
    const landingsOf = (landing: Landing): RoomId[] =>
      landingRooms(landing).filter((id) => graph!.byId(id) !== undefined);
    for (let round = 0; round < 2_000; round += 1) {
      let moved = 0;
      for (const id of block) {
        if (id === goal) continue;
        let best = Infinity;
        for (const exit of graph!.byId(id)?.exits ?? []) {
          const landing = exit.requirement?.landing;
          if (landing !== undefined && exit.requirement?.spellEffect === 'scatters') {
            const drawn = landingsOf(landing);
            const total = drawn.reduce((sum, to) => sum + (value.get(to) ?? Infinity), 0);
            best = Math.min(best, 1 + total / drawn.length);
            continue;
          }
          best = Math.min(best, 1 + (value.get(roomId(exit.map, exit.room)) ?? Infinity));
        }
        for (const command of graph!.byId(id)?.commands ?? []) {
          if (command.to === undefined) continue;
          best = Math.min(best, 1 + (value.get(command.to) ?? Infinity));
        }
        moved = Math.max(moved, Math.abs(best - value.get(id)!));
        value.set(id, best);
      }
      if (moved < 1e-12) break;
    }
    /*
     * The ward's own value is the step through the door plus what the draw is
     * worth, which is exactly what the route costs.
     *
     * Two decimals because that is the precision the router claims: it stops
     * when a round moves less than `tuning.world.scatterTolerance`, and with a
     * twenty-four-room draw the iteration is still a twenty-fourth from its
     * limit when it does — about two thousandths of a move, against a figure
     * shown to the reader as a whole number. The control above runs to the
     * float's own floor and lands on ten exactly.
     */
    expect(value.get(roomId(9, 1182))).toBeCloseTo(1 + drawn!.moves, 2);
    expect(drawn!.moves).toBeCloseTo(9, 2);
  });

  /*
   * And from inside it, where the whole question is *which door*.
   *
   * Component 7 of the maze can reach a `cell north` door, which lands the
   * character in the old man's own cell one time in nine — and the `asylum`
   * door beside it, which re-rolls the whole maze. The router takes the one
   * with the better odds because it priced both, which is the difference
   * between solving a maze and wandering it.
   */
  it.runIf(available)('walks out of the maze it is standing in', () => {
    for (const from of [roomId(9, 1183), roomId(9, 1204), roomId(9, 1190)]) {
      const route = graph!.route(from, roomId(9, 1259), {});
      expect(route.blocked).toBe(false);
      expect(route.steps.at(-1)?.scatter?.landing.spell).toBeGreaterThan(0);
      // Ten moves from anywhere inside, because every room in it can reach a
      // door and every door re-rolls the same draw.
      expect(route.cost).toBeCloseTo(10, 3);
    }
    // And the way *out*: the only plain way is the lever in the old man's own
    // cell, so leaving is the same gamble with more walking after it.
    const out = graph!.route(roomId(9, 1183), roomId(2, 2568), {});
    expect(out.blocked).toBe(false);
    expect(out.steps.at(-1)?.scatter?.landing.name).toBe('asylum');
  });

  /*
   * **One solve for travellers equal in value** (2026-10-29 UTC). Every route
   * builds its own traveller, and an identity-keyed cache re-solved the realm's
   * sixteen scatters on each: the quest reach's legs held the host's socket
   * thread for 59 to 73 seconds. The door sweeps depend on no goal, so a new
   * goal costs its own sweep and nobody's.
   */
  it.runIf(available)('solves the scatters once for travellers equal in value', () => {
    const sweeps = vi.spyOn(Router.prototype, 'sweepBack');
    try {
      const traveller = (): Traveller => ({ level: 37, keys: [], shunned: undefined });
      graph!.route(roomId(2, 2568), roomId(9, 1259), traveller());
      const first = sweeps.mock.calls.length;
      expect(first).toBeGreaterThan(2);
      graph!.route(roomId(2, 2568), roomId(9, 1259), { ...traveller() });
      expect(sweeps.mock.calls.length).toBe(first);
      graph!.route(roomId(2, 2568), roomId(9, 1190), traveller());
      expect(sweeps.mock.calls.length - first).toBe(2);
    } finally {
      sweeps.mockRestore();
    }
  });

  /*
   * **A plan held to a time on the thread** (2026-10-29 UTC): a spent budget
   * answers null rather than a refusal, and keeps nothing half solved, so the
   * same route asked plainly afterwards is the one it always was.
   */
  it.runIf(available)('stops a plan that spends its time, and keeps nothing of it', () => {
    const traveller = (): Traveller => ({ level: 41, keys: [] });
    expect(
      graph!.budgeted(0, () => graph!.route(roomId(2, 2568), roomId(9, 1259), traveller()))
    ).toBeNull();
    const plain = graph!.route(roomId(2, 2568), roomId(9, 1259), traveller());
    expect(plain.blocked).toBe(false);
    expect(plain.steps.at(-1)?.scatter?.landing.name).toBe('asylum');
    const held = graph!.budgeted(60_000, () =>
      graph!.route(roomId(2, 2568), roomId(9, 1259), traveller())
    );
    expect(held).toEqual(plain);
    // A budget inside a spent one is no way out of it.
    expect(
      graph!.budgeted(0, () =>
        graph!.budgeted(60_000, () => graph!.route(roomId(2, 2568), roomId(9, 1259), traveller()))
      )
    ).toBeNull();
  });

  /*
   * **What the reader is shown is moves; what the router paid is cost.**
   *
   * The solve runs in the A*'s own units, so a lair in the maze prices into
   * it — and all nine of the padded cells hold one. Against a character they
   * cost 40% of the bar a pass, the priced figure is 19.7 where the walk is
   * nine moves, and the chip says *about N more moves*. Two numbers, and the
   * step carries the one it claims to.
   */
  it.runIf(available)('says the draw in moves, whatever the walk was priced at', () => {
    const plain = graph!.route(roomId(2, 2568), roomId(9, 1259), {});
    const priced = graph!.route(roomId(2, 2568), roomId(9, 1259), {
      danger: (room) => (room.lair === undefined ? null : 0.4),
      lairDamage: (room) => (room.lair === undefined ? null : 42)
    });
    expect(priced.cost).toBeGreaterThan(plain.cost);
    expect(priced.steps.at(-1)!.scatter!.moves).toBeCloseTo(plain.steps.at(-1)!.scatter!.moves, 2);
    expect(priced.steps.at(-1)!.scatter!.moves).toBeCloseTo(9, 2);
  });

  /*
   * And nothing about the room, because the room is a draw.
   *
   * `to` on a scatter step is the *destination of the journey*, so every fact
   * taken off it would describe a room the character is not walking into —
   * and `stepCost` already says so in the price, charging nothing for what
   * waits there. `AutoLight` reads `light`, `holdForTrap` reads `lairDamage`,
   * `lairsAlong` reads `deadly`; all three acted on the old man's own cell
   * before a step that does not reach it.
   */
  it.runIf(available)('carries no fact about the room a draw has not chosen', () => {
    const route = graph!.route(roomId(2, 2568), roomId(9, 1259), {
      danger: (room) => (room.lair === undefined ? null : 0.4),
      lairDamage: (room) => (room.lair === undefined ? null : 42),
      hazard: () => 0.3
    });
    const drawn = route.steps.at(-1)!;
    expect(drawn.scatter).toBeDefined();
    // 9/1259 is a lair, is dark (light -50) and would carry every one of these.
    expect(graph!.get(9, 1259)?.lair).toBeDefined();
    expect(drawn.danger).toBeUndefined();
    expect(drawn.lairDamage).toBeUndefined();
    expect(drawn.hazard).toBeUndefined();
    expect(drawn.deadly).toBeUndefined();
    expect(drawn.dark).toBe(false);
    expect(drawn.light).toBeUndefined();
    // And the step before it, which is a real room, still carries them.
    expect(route.steps.at(-2)!.hazard).toBeGreaterThan(0);
  });

  /*
   * A destination nothing reaches is still nothing reached.
   *
   * The solve climbs from zero, so a scatter with no way through rises by a
   * step a round for ever — and a round ceiling would hand that back as though
   * it were an expectation. Measured before the reachability gate went in:
   * 17/81 to 14/8543, which no way in the realm joined, came back as a plan
   * that walked into the Warped Asylum and waited.
   *
   * The destination moved to a Jail Cell when format 38 gave the router the
   * scripted teleports it had been dropping and 14/8543 became reachable: the
   * pair is incidental, the rule is not. A cell is a room the realm *puts* a
   * character in, which is the shape of a place nothing walks to.
   */
  it.runIf(available)('refuses a draw that leads nowhere rather than pricing one', () => {
    const route = graph!.route(roomId(17, 81), roomId(1, 42), {});
    expect(route.blocked).toBe(true);
    expect(route.steps).toHaveLength(0);
  });

  /*
   * A spell trap is a trap and not a gate — `SpellTrapExit.CanMoveThroughExit`
   * lets everybody through — so it is priced by what the spell does. 21 of the
   * shipped realm's 22 are `poison darts`, whose power is 12–20.
   */
  /*
   * The Great Pyramid's fourth-floor arches cast `pyramid 4 arch pass`, whose
   * script keeps a character at DaoLordQuest 9 on course and sends anybody
   * else to a random room (format 54).
   */
  it.runIf(available)('prices the pyramid arch by the quest counter its script reads', () => {
    const arch = [...graph!.everyRoom()]
      .flatMap((room) => room.exits)
      .find((exit) => exit.requirement?.castPost === 701)?.requirement;
    expect(arch?.script?.[0]).toEqual({
      gates: [expect.objectContaining({ kind: 'ability', id: 134, atLeast: 9 })],
      moves: false
    });
    const at = (rank: number) => ({ counters: { sums: { 134: rank }, complete: true } });
    expect(edgePenalty(arch!, at(9))).toBe(0);
    expect(edgePenalty(arch!, at(8))).toBe(tuning().world.wallCost);
    expect(edgePenalty(arch!, {})).toBe(60);
  });

  it.runIf(available)('prices a spell trap by the hurt the realm states', () => {
    const trapped = [...graph!.everyRoom()]
      .flatMap((room) => room.exits)
      .filter((exit) => exit.requirement?.kind === 'spell');
    const darts = trapped.find((exit) => exit.requirement?.spellId === 905);
    expect(darts?.requirement?.damage).toBe(16);
    expect(edgePenalty(darts!.requirement, {})).toBe(36);
    /*
     * The other one, the bridge trigger, runs a script that rolls one of six
     * teleports (`random 2776`) and keeps nobody where they walked to: a draw
     * of six mud pits (format 95), so no reader may walk it as an edge.
     */
    const trigger = trapped.find((exit) => exit.requirement?.spellId === 851);
    expect(trigger?.requirement?.spellEffect).toBe('scatters');
    expect(edgePenalty(trigger!.requirement, {})).toBe(tuning().world.wallCost);
  });

  /*
   * `Race: 13 OK, 0 NO` — the Gaunt One's own stair, and the only way into
   * 7/1362 Gloomy Temple in the whole realm.
   */
  it.runIf(available)("walks a race-gated stair by the character's own race", () => {
    const gaunt = graph!.raceId('Gaunt One');
    expect(gaunt).toBe(13);
    const stair = graph!.get(7, 1361)?.exits.find((exit) => exit.direction === 'd');
    expect(stair?.requirement?.raceOk).toBe(13);

    expect(graph!.route(roomId(7, 311), roomId(7, 1362), { raceId: gaunt }).blocked).toBe(false);
    // And a Dwarf is refused — with the refusal *said*, which is the half the
    // class gate shipped without: a pruned edge nothing can explain reports
    // that the rooms are not joined in the data, which is untrue.
    const refused = graph!.route(roomId(7, 311), roomId(7, 1362), {
      raceId: graph!.raceId('Dwarf')
    });
    expect(refused.blocked).toBe(true);
    expect(refused.blocks?.some((block) => block.kind === 'born')).toBe(true);
    // **Named, not numbered.** `admits only race 13` is the `Key: 1124`
    // half-read, and the realm's own table is right there to answer it.
    expect(refused.reason).toContain('Gaunt One');
    expect(refused.reason).toContain('Dwarf');
    // An unread sheet is still given a route: discouraged, never pruned.
    expect(graph!.route(roomId(7, 311), roomId(7, 1362), {}).blocked).toBe(false);
  });

  /*
   * `Alignment: Saint to Seedy` — the temple, which turns away anybody the
   * realm ranks below Seedy. The window is a range on the scale
   * `src/shared/alignment.ts` states, and the realm spells `Fiend` where the
   * roster spells `FIEND`, which is why nothing compares the words directly.
   */
  it.runIf(available)('reads a standing window against the roster’s own word', () => {
    const temple = graph!.get(1, 521)?.exits.find((exit) => exit.direction === 'w');
    expect(temple?.requirement?.minAlignment).toBe('Saint');
    expect(temple?.requirement?.maxAlignment).toBe('Seedy');
    expect(edgePenalty(temple!.requirement, { alignment: 'Good' })).toBe(0);
    expect(edgePenalty(temple!.requirement, { alignment: 'Outlaw' })).toBeNull();
    // Nobody has read a roster yet, which is the first seconds of every
    // session: discouraged, never pruned.
    expect(edgePenalty(temple!.requirement, { alignment: null })).toBe(60);

    // The other direction, and the realm's own spelling of the bottom end.
    const pit = graph!.get(3, 348)?.exits.find((exit) => exit.direction === 'u');
    expect(pit?.requirement?.raw).toBe('Alignment: Neutral to Fiend');
    expect(pit?.requirement?.maxAlignment).toBe('FIEND');
    expect(edgePenalty(pit!.requirement, { alignment: 'Saint' })).toBeNull();
    expect(edgePenalty(pit!.requirement, { alignment: 'Villain' })).toBe(0);
  });

  /*
   * `Item: 191` is `rope and grapple`, on 157 of the shipped realm's exits.
   * The pack only ever lowers the price — see `edgePenalty`'s item case for
   * why the other half cannot be written yet.
   */
  it.runIf(available)('waves a character carrying the rope through the rope gates', () => {
    const rope = graph!.packRows([{ name: 'rope and grapple' }]).rows;
    expect(rope).toEqual([191]);
    const gated = [...graph!.everyRoom()]
      .flatMap((room) => room.exits)
      .find((exit) => exit.requirement?.kind === 'item' && exit.requirement.keyId === 191);
    expect(edgePenalty(gated!.requirement, { keys: rope, packKnown: true })).toBe(0);
    /*
     * Listed and not in it is a **wall** — the server refuses outright, and
     * pricing that as merely discouraged is what walks a character into the
     * refusal that has `refusedEdges` write a real corridor off for the
     * session. Nobody having looked is a different answer, and it never prunes.
     */
    expect(edgePenalty(gated!.requirement, { keys: [], packKnown: true })).toBeNull();
    expect(edgePenalty(gated!.requirement, { keys: [] })).toBe(60);
    expect(edgeBlock(gated!.requirement, { keys: [] })).toBeNull();
    expect(edgeBlock(gated!.requirement, { keys: [], packKnown: true })?.kind).toBe('item');

    // A name two rows share says which *kind* of thing is in the pack and not
    // which row, so it says nothing at all rather than picking one.
    expect(graph!.packRows([{ name: 'iron key' }]).rows).toEqual([]);
    // And the listing's own marks come off first.
    expect(graph!.packRows([{ name: 'rope and grapple (Readied)' }]).rows).toEqual([191]);
  });

  /*
   * The reported failure, 2026-09-06: `2 bone key` in the pack against
   * `Key: 177` on the Sealed Tomb's north door. The count comes off in the
   * parse; what is left for the realm to settle is the plural some realms put
   * on a counted entry, and it is settled by asking rather than by trimming.
   */
  it.runIf(available)('undoes a counted key line’s plural only where the index agrees', () => {
    expect(graph!.itemIdNamed('bone key')).toBe(177);
    // The corpus's other spelling of the same fact. `keys` is not a row, and
    // `key` is not this realm's, so the shorter name has to be the answer.
    expect(graph!.itemIdNamed('bone keys')).toBe(177);
    /*
     * And a real name that merely ends in `s` answers with its own row. That
     * is the reason the trim cannot happen in the parse, where there is
     * nothing to ask: `padded gloves`, `rigid leather pants` and `spiked
     * leather boots` are rows, and a blind `s` would have looked for names the
     * realm does not have.
     */
    const gloves = graph!.itemsNamed(['padded gloves'])['padded gloves'];
    expect(gloves).toBeDefined();
    expect(graph!.itemIdNamed('padded gloves')).toBe(gloves!.id);
    // A name that resolves to nothing either way still resolves to nothing.
    expect(graph!.itemIdNamed('bicycles')).toBeNull();
    // And a shared name is no more answerable through its plural: `iron key`
    // is three rows, so `iron keys` says which *kind* and not which row.
    expect(graph!.itemIdNamed('iron keys')).toBeNull();
  });

  /*
   * The end of the reported chain, in the room it was reported from. The
   * tracker's half — `2 bone key` becoming two `bone key`s — is asserted in
   * `CharacterTracker.*.test.ts`; this is what that buys.
   */
  it.runIf(available)('opens the Sealed Tomb to a character listing two bone keys', () => {
    const north = graph!.get(1, 1309)?.exits.find((exit) => exit.direction === 'n');
    expect(north?.requirement?.raw).toBe('Key: 177');

    const carried = graph!.packRows([{ name: 'bone key' }, { name: 'bone key' }]).rows;
    expect(carried).toEqual([177]);
    expect(edgePenalty(north!.requirement, { keys: carried, packKnown: true })).toBe(0);

    /*
     * And the shape that was reported: the count still on the front of the
     * name resolves to nothing, so the pack reads as empty and the door reads
     * as a wall — which is the whole of *unable to route because missing key
     * but I have the key*.
     */
    expect(graph!.packRows([{ name: '2 bone key' }]).rows).toEqual([]);
    expect(edgePenalty(north!.requirement, { keys: [], packKnown: true })).toBeNull();
    expect(edgeBlock(north!.requirement, { keys: [], packKnown: true })?.kind).toBe('key');
  });

  it.runIf(available)('routes across the realm in reasonable time', () => {
    const started = Date.now();
    const route = graph!.route(roomId(1, 297), roomId(1, 1));
    const elapsed = Date.now() - started;
    expect(route.blocked).toBe(false);
    expect(route.steps.length).toBeGreaterThan(0);
    // Well under a frame; this runs on the main process and must not stall it.
    expect(elapsed).toBeLessThan(500);
  });
});

describe('the shipped realm data', () => {
  /*
   * The tests above build synthetic worlds, which is right for the algorithm
   * but proves nothing about the 55,806 rooms that actually ship. These read
   * the committed file, so a change to `build-world.mjs` that quietly alters
   * the shape of an exit fails here rather than in a route someone is walking.
   */
  const REALM = path.resolve('resources/world/paradigm.jsonl.gz');
  const realm = fs.existsSync(REALM) ? WorldGraph.load(REALM) : null;
  const has = realm !== null && realm.size > 0;

  it.runIf(has)('loads every room', () => {
    expect(realm!.size).toBeGreaterThan(50_000);
  });

  // The quote a quest run met with an empty purse (todo 00): 50 silver nobles.
  it.runIf(has)('prices a waterskin at the General Store as the counter quoted it', () => {
    expect(realm!.priceAt(283, 3)).toBe(500);
  });

  /*
   * The reported case, end to end (2026-09-16): a character in the Alchemist's
   * Hut, asked to fetch a `log raft` for the Silver River on the way to the
   * Amethyst Cave, was told *nowhere to buy log raft: 2 rooms hold a shop
   * called Boat Launch*.
   *
   * Every part of the old answer is wrong and this holds all of it. Eleven
   * rooms in the realm stock a raft; with this pack **nine are unreachable**,
   * so the counter that is nearest by distance is one the character could
   * never have walked to. The two that are left belong to one shop row, which
   * is the ambiguity `shopPlace` refuses — correctly, for a name a person
   * typed, and uselessly for a choice the router can make.
   */
  it.runIf(has)('picks the counter on the way, out of a shop name that names two', () => {
    // The fork, the potion and the rod, as the report's listing showed them.
    const carried: Traveller = {
      level: 30,
      wealth: 82_740,
      keys: [983, 992, 996],
      packKnown: true
    };
    const places = realm!.buyingPlaces(690, roomId(6, 645), roomId(9, 1431), carried);
    expect(places).toHaveLength(2);
    expect(places[0]).toMatchObject({ map: 1, room: 1813, roomName: 'Pier', shop: 'Boat Launch' });
    // And it wins on the detour, not on being near: it is a hundred moves
    // *further* away than the nine this pack cannot reach at all.
    expect(places[0]!.detour).toBeLessThan(places[1]!.detour);
    expect(realm!.shopPlace('Boat Launch')).toMatchObject({ at: 'several', count: 2 });
  });

  /*
   * The reported case (2026-09-21): the Dao Lord run stopped at its second
   * step — *Could not go hunting for saracen head: The realm names nowhere
   * this comes from* — from the room its first step ends in. The head is the
   * saracen raider's drop, and the realm places the raider in sixteen rooms
   * of the Saracen quarters on map 12, the nearest 88 moves from 12/59:
   * past the 80-step sweep the errand used, and well inside the realm.
   */
  it.runIf(has)('finds where to kill for a quest item anywhere in the realm', () => {
    const festus: Traveller = { level: 21, packKnown: true, keys: [] };
    const ring = { rooms: 8, radius: tuning().hunting.clusterRadius };
    const head = { id: 1152, name: 'saracen head' };
    const found = realm!.droppingPlaces(head, roomId(12, 59), festus, ring);
    // 16 lairs, and 40 rooms of the quarters its group wanders into (2026-11-24).
    expect(found.droppers).toEqual([{ mob: 'saracen raider', placed: 56 }]);
    // Half the ring's lairs are behind doors this traveller cannot force, with
    // no strength or picklocks on record, which the sweep skips (2026-10-02);
    // rooms the raider wanders into fill the other four stops.
    expect(found.lairs).toHaveLength(8);
    const lairs = found.lairs.filter((lair) => realm!.byId(lair.id)?.lair !== undefined);
    expect(lairs).toHaveLength(4);
    for (const lair of found.lairs) {
      expect(lair).toMatchObject({ mob: 'saracen raider' });
      expect(lair.id.startsWith('12/')).toBe(true);
      expect(lair.steps).toBeGreaterThan(DEFAULT_HUNT_CHOICES.betterSpotRadius);
    }
    // The cheapest to reach first: the Entrance Hall before the quarters behind it.
    expect(found.lairs[0]).toMatchObject({ id: roomId(12, 2099), name: 'Entrance Hall' });
    // A room nothing leads out of: placed all the same, and nowhere to go. (The
    // Filthy Room, 17/2020, has the old man's `portal` since format 73.)
    const shut = realm!.droppingPlaces(head, roomId(12, 1172), festus, ring);
    expect(shut).toEqual({ droppers: [{ mob: 'saracen raider', placed: 56 }], lairs: [] });
    // Nothing drops a thing nobody drops, and it is said as that.
    expect(
      realm!.droppingPlaces({ id: 9, name: 'grey robes' }, roomId(12, 59), festus, ring)
    ).toEqual({ droppers: [], lairs: [] });
  });

  /*
   * A ring, not a march (on review, 2026-09-21): the cheapest eight from here
   * spanned five maps for an `oak chest`, which five monsters drop, and a lap
   * over those is a circuit of several hundred moves with every monster long
   * since respawned. The ring is the cheapest placement and what lies within
   * `hunting.clusterRadius` of it, walked out from the first.
   */
  /*
   * A thing only a death hands over is a place to hunt too: Eternal Fire is the
   * efreeti's, on dying in 6/1243, and nothing drops it. The router and the
   * errand read the same table (`navigation/sources.ts`), so neither calls it
   * unobtainable while the other walks to it.
   */
  it.runIf(has)('hunts where a death hands the item over', () => {
    const festus: Traveller = { level: 45, packKnown: true, keys: [] };
    const ring = { rooms: 8, radius: tuning().hunting.clusterRadius };
    const fire = realm!.itemIdNamed('Eternal Fire')!;
    const found = realm!.droppingPlaces({ id: fire }, roomId(6, 1243), festus, ring);
    expect(found.droppers).toEqual([]);
    expect(found.lairs).toContainEqual(expect.objectContaining({ id: '6/1243', mob: 'efreeti' }));
  });

  /*
   * Todo 806, the fork's three items on the way into the Dark-Elf Castle, each
   * of which read as having no source: a dropper only ever summoned, found
   * where its summoner lives; a handover; and a room script that summons the
   * dropper and asks nothing else.
   */
  it.runIf(has)('finds an item had by a summoner, a handover or a summoning script', () => {
    const festus: Traveller = { level: 45, packKnown: true, keys: [] };
    const ring = { rooms: 8, radius: tuning().hunting.clusterRadius };
    const talisman = realm!.itemIdNamed('amber talisman')!;
    const found = realm!.droppingPlaces({ id: talisman }, roomId(1, 1076), festus, ring);
    expect(found.droppers).toEqual([{ mob: 'dying slaver leader', placed: 0 }]);
    expect(found.lairs.length).toBeGreaterThan(0);
    expect(found.lairs[0]).toMatchObject({ mob: 'dying slaver leader', via: 'slaver leader' });
    // The shopkeeper takes the dark blue orb for it (Festus, 2026-12-11).
    const key = realm!.itemIdNamed('moldy key')!;
    const orb = realm!.itemIdNamed('dark blue orb')!;
    expect(realm!.itemAsks(key, roomId(1, 1076), festus)).toEqual([]);
    const moldy = realm!.itemAsks(key, roomId(1, 1076), { ...festus, keys: [orb] });
    expect(moldy[0]).toMatchObject({ room: '8/486', say: 'ask sleazy shopkeeper orb' });
    const gate = realm!.itemAsks(realm!.itemIdNamed('gate key')!, roomId(1, 1076), festus);
    expect(gate[0]).toMatchObject({
      room: '8/461',
      say: 'touch statue',
      summons: 'obsidian statue'
    });
  });

  /*
   * And the way there (todo 806): the way through two vortexes and the Plane
   * ends at the Gatehouse door, a wall without its key, so the walk is the
   * engine's plan with that key fetched (2026-10-02).
   */
  it.runIf(has)('plans the Dark-Elf Castle with its keys fetched in order', () => {
    const traveller: Traveller = {
      level: 45,
      packKnown: true,
      keys: [],
      strength: 80,
      pickSkill: 0
    };
    const read = leg(planRealmOf(realm!), WINS, roomId(1, 1076), roomId(8, 560), traveller, {
      alternatives: true
    });
    expect(read.blocked).toBe(true);
    const moat = read.unlocks!;
    expect(moat.needs?.map((item) => item.name)).toEqual(expect.arrayContaining(['moldy key']));
    // The moldy key is given for the dark blue orb, so the orb is fetched first (Festus, 2026-12-11).
    const order = (moat.fetches ?? []).map((fetch) => fetch.item.name);
    const chain = ['dark blue orb', 'moldy key'];
    expect(order.filter((name) => chain.includes(name))).toEqual(chain);
    expect(itemsWanted(moat).map((item) => item.name)).toEqual(expect.arrayContaining(chain));
  });

  it.runIf(has)('keeps the stops within one ring of the nearest placement', () => {
    const festus: Traveller = { level: 21, packKnown: true, keys: [] };
    const ring = { rooms: 8, radius: tuning().hunting.clusterRadius };
    // Five dragons, one cavern each, maps apart: one stop, not a tour of five.
    const chest = realm!.itemIdNamed('oak chest');
    expect(chest).not.toBeNull();
    const chests = realm!.droppingPlaces(
      { id: chest!, name: 'oak chest' },
      roomId(12, 59),
      festus,
      ring
    );
    expect(chests.droppers.length).toBeGreaterThan(1);
    expect(chests.lairs).toHaveLength(1);
    // Seventy-eight dwarf warriors across map 6: eight stops, all in one mine.
    const axe = realm!.itemIdNamed('dwarven axe');
    expect(axe).not.toBeNull();
    const found = realm!.droppingPlaces(
      { id: axe!, name: 'dwarven axe' },
      roomId(12, 59),
      festus,
      ring
    );
    expect(found.lairs).toHaveLength(8);
    expect(new Set(found.lairs.map((lair) => lair.id.split('/')[0])).size).toBe(1);
    const first = found.lairs[0]!;
    const near = realm!.withinSteps(first.id, tuning().hunting.clusterRadius, festus);
    for (const lair of found.lairs) expect(near.has(lair.id)).toBe(true);
    // And walked from the first, each time to the nearest stop left
    // (`dropRing.ts`, 2026-11-25), so the lap's legs are short.
    const legs = found.lairs.map((lair, index) => {
      const next = found.lairs[(index + 1) % found.lairs.length]!;
      return realm!.withinSteps(lair.id, 2 * tuning().hunting.clusterRadius, festus).get(next.id)!;
    });
    const walkedOut = [...found.lairs].sort((a, b) => near.get(a.id)! - near.get(b.id)!);
    const outLegs = walkedOut.map((lair, index) => {
      const next = walkedOut[(index + 1) % walkedOut.length]!;
      return realm!.withinSteps(lair.id, 2 * tuning().hunting.clusterRadius, festus).get(next.id)!;
    });
    const sum = (steps: number[]): number => steps.reduce((total, each) => total + each, 0);
    expect(sum(legs)).toBeLessThanOrEqual(sum(outLegs));
  });

  /*
   * The Great Pyramid's fourth floor (format 96): its way in at 12/2058 w lets
   * through only a character its way out at 12/2072 s has cast `out archway
   * temp` on, so the shipped table pins the footpath (the user, 2026-12-12).
   */
  it.runIf(has)("walks the Great Pyramid's fourth floor by its pinned footpath", () => {
    const daoLord = { counters: { sums: { 134: 9 }, complete: true } };
    const route = realm!.route(roomId(12, 2051), roomId(12, 2085), daoLord);
    expect(route.blocked).toBe(false);
    expect(route.steps.map((step) => step.command).join(',')).toBe(
      'u,w,w,n,n,n,n,e,e,s,w,s,s,e,s,e,e,n,n,n,w,s,u,s,w,w,n,e'
    );
    expect(route.steps[14]).toMatchObject({ from: roomId(12, 2072), to: roomId(12, 2052) });
    // The ring alone is walked as ever.
    const ring = realm!.route(roomId(12, 2052), roomId(12, 2058), daoLord);
    expect(ring.steps.map((step) => step.command)).toEqual(['e', 'e', 'n', 'n', 'n']);
  });

  /*
   * The monster index, on the file that actually ships. Around 1,450 names, and
   * the ones spot-checked here are the two the wound-band arithmetic was worked
   * out against — a build that quietly stopped emitting them would otherwise
   * only show up as every bar in the game reading "unknown monster".
   */
  it.runIf(has)('names what the realm’s monsters are worth', () => {
    expect(realm!.mobCount).toBeGreaterThan(1_000);
    expect(realm!.mob('giant rat')?.hp).toBe(12);
    expect(realm!.mob('The Orc Rogue')?.hp).toBe(30);
  });

  it.runIf(has)('routes a `Text:` exit as a command, not as a direction', () => {
    /*
     * `Newhaven, Docks` leaves south to `Small Pier` via
     * `Text: borrow skiff, go skiff, row skiff`. The direction does not work
     * there — sending `s` is simply wrong — so the route has to emit the
     * phrasing. This is the rule the realm-data import exists to preserve, and
     * a real exit is the only honest way to check it.
     */
    const docks = realm!.get(1, 2149);
    const skiff = docks?.exits.find((exit) => exit.requirement?.kind === 'text');
    expect(skiff, 'the Docks still have their skiff exit').toBeDefined();

    const route = realm!.route(roomId(1, 2147), roomId(skiff!.map, skiff!.room), { level: 1 });
    expect(route.blocked).toBe(false);

    const last = route.steps.at(-1)!;
    expect(last.command).toBe('borrow skiff');
    expect(last.command).not.toBe(last.direction);
    expect(last.requirement?.kind).toBe('text');
  });

  it.runIf(has)('emits bare directions for ordinary exits', () => {
    // The other half of the same rule: only a gated exit gets a phrasing.
    const route = realm!.route(roomId(1, 2147), roomId(1, 2149), { level: 1 });
    expect(route.blocked).toBe(false);
    for (const step of route.steps) {
      if (step.requirement === null) expect(step.command).toBe(step.direction);
    }
  });

  /*
   * The reported gate, on the file that ships (todo 01).
   *
   * `Inner Gate` 1/1331 leaves north through `Door [301 picklocks/strength]`,
   * and the lever that raises it is in the `Guardroom` at 1/1345 — one room
   * west. The exit's own instruction never mentions an action, so nothing
   * reading `Requirement.actions` could find it; this is why the index is
   * built from the rooms' commands and keyed by the exit.
   */
  it.runIf(has)('names the lever that opens a gate from another room', () => {
    /*
     * Two of them, one in each Guardroom flanking the gate — 1/1339 east and
     * 1/1345 west — and the exit states no `Needs N Actions` count at all, so
     * they are alternatives rather than a set. The wire settles it: the player
     * walked into one of them, typed `pull lever`, and the gate came up.
     */
    const levers = realm!.leversFor(roomId(1, 1331), 'n');
    expect(levers.map((lever) => [lever.at, lever.roomName, lever.say])).toEqual([
      ['1/1339', 'Guardroom', 'pull lever'],
      ['1/1345', 'Guardroom', 'pull lever']
    ]);
    // And the requirement itself says nothing about it, which is the point.
    const gate = realm!.get(1, 1331)?.exits.find((exit) => exit.direction === 'n');
    expect(gate?.requirement?.kind).toBe('door');
    expect(gate?.requirement?.actions).toBeUndefined();
    expect(gate?.requirement?.actionsNeeded).toBeUndefined();

    /*
     * And the router still takes the character to the gate: the reported
     * traveller had 0 picklocks against the door's 301 and 86 strength, so the
     * edge is priced as a wall and remains the only way through — which is why
     * the walk arrives there and why the errand is the answer rather than a
     * cheaper route being one.
     */
    const traveller = { pickSkill: 0, strength: 86, level: 20 };
    const through = realm!.route(roomId(1, 1331), roomId(1, 1375), traveller);
    expect(through.blocked).toBe(false);
    expect(through.steps.map((step) => step.command)).toEqual(['n']);

    // The errand is walkable: each Guardroom is a route away and comes back.
    for (const guardroom of ['1/1339', '1/1345']) {
      expect(realm!.route(roomId(1, 1331), guardroom, traveller).blocked).toBe(false);
      expect(realm!.route(guardroom, roomId(1, 1375), traveller).blocked).toBe(false);
    }
  });

  /* An ordinary exit has none, which is 225 exits short of all of them. */
  it.runIf(has)('names none for an exit nothing opens', () => {
    expect(realm!.leversFor(roomId(1, 1), 'n')).toEqual([]);
  });

  /*
   * The other reported room (todo 04), and the answer to *"this is stock mud,
   * rooms 100% should match the mdb"*: they do. `Crypt, Stone Hallway` 1/1056
   * leaves north through `Hidden/Needs 2 Actions, any order`, and the realm
   * names both levers — one in 1/1038 and one in 1/1044, each its own room. The
   * exit is real and it was shut; what the console said was that the realm data
   * had promised an exit that does not exist.
   *
   * This is the shape `Levers.runLeverSet` walks: a **set**, because the stated
   * count matches the levers found, ordered by `Requirement.actions`, which is
   * the only place the realm's own order survives.
   */
  it.runIf(has)('names both levers of the gate reported as a routing fault', () => {
    const gate = realm!.get(1, 1056)?.exits.find((exit) => exit.direction === 'n');
    expect(gate?.requirement?.kind).toBe('hidden');
    expect(gate?.requirement?.actionsNeeded).toBe(2);
    expect(gate?.requirement?.searchable).not.toBe(true);
    // Ordered, and every one of them placed — which is what makes it walkable.
    expect(gate?.requirement?.actions?.map((act) => act.at)).toEqual([
      { map: 1, room: 1038 },
      { map: 1, room: 1044 }
    ]);
    expect(realm!.leversFor(roomId(1, 1056), 'n').map((lever) => lever.at)).toEqual([
      '1/1038',
      '1/1044'
    ]);
    // And the round of them can be walked: out to each lever and back to the gate.
    const traveller = { level: 20 };
    expect(realm!.route(roomId(1, 1056), '1/1038', traveller).blocked).toBe(false);
    expect(realm!.route('1/1038', '1/1044', traveller).blocked).toBe(false);
    expect(realm!.route('1/1044', roomId(1, 1056), traveller).blocked).toBe(false);
  });
});
