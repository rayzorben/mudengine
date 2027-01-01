/**
 * A kill that pays nothing prints no experience and no `*Combat Off*`
 * (`unpaidKill.ts`). The lines are Rayzor's on OmniverseBBS, 2026-12-28.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WorldGraph } from '../../world/WorldGraph';
import { fightIsRunning } from '../../../shared/character';
import { DeathBook } from '../../../shared/death-messages';
import { TUNING, play, shipped, type Step } from './CharacterTracker.harness';

const STATUE_DIES = 'The obisidan statue shatters into a thousand pieces.';
const RAT_DIES = 'The giant rat falls to the ground with a tortured squeak.';

/** A realm where the statue pays nothing and the rat pays, as both shipped databases say. */
function realm(): WorldGraph {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-unpaid-'));
  const file = path.join(dir, 'rooms.jsonl.gz');
  const mobs = [
    { n: 'obsidian statue', hp: 300, d: 'h' },
    { n: 'giant rat', hp: 12, d: 'h', xp: 15 },
    { n: 'floating key', hp: 1, d: 'p' }
  ];
  const gate = {
    m: 8,
    r: 461,
    n: 'Black Steel Gate',
    x: { n: { m: 8, r: 460 }, s: { m: 8, r: 462 } }
  };
  const header = JSON.stringify({ v: 12, source: 'test', rooms: 1, generatedAt: 'x', mobs });
  fs.writeFileSync(file, zlib.gzipSync(`${header}\n${JSON.stringify(gate)}\n`));
  const graph = WorldGraph.load(file);
  fs.rmSync(dir, { recursive: true, force: true });
  return graph;
}

const sentences = {
  ...shipped(),
  deaths: DeathBook.fromRows([
    { mob: 'obsidian statue', sentence: STATUE_DIES },
    { mob: 'giant rat', sentence: RAT_DIES }
  ])
};

const after = (steps: Step[]) =>
  play(steps, realm(), undefined, undefined, undefined, undefined, sentences).current;

const fighting = (listed: string, target: string): Step[] => [
  '[HP=173/MA=152]:',
  'Black Steel Gate',
  `Also here: ${listed}.`,
  'Obvious exits: north, closed door south',
  { send: `aa ${target}` },
  '*Combat Engaged*',
  `You slam ${target} for 63 damage!`
];

const PROMPT = '[HP=173/MA=152]:';
const LATER = { wait: TUNING.parse.unpaidKillMs };

describe('a kill that pays nothing', () => {
  it('ends the fight on the sentence of a monster the realm says is worth nothing', () => {
    const steps = fighting('obsidian statue', 'obsidian statue');
    expect(after(steps).inCombat).toBe(true);
    const dead = after([...steps, STATUE_DIES]);
    expect(dead.inCombat).toBe(false);
    expect(dead.combat.target).toBeNull();
  });

  it('ends it once the experience and the Off have had their time, for any other monster', () => {
    const steps = [...fighting('giant rat', 'giant rat'), RAT_DIES, PROMPT];
    expect(after(steps).inCombat).toBe(true);
    expect(after([...steps, LATER, PROMPT]).inCombat).toBe(false);
  });

  it('leaves a paid kill to its own *Combat Off*', () => {
    const steps = [...fighting('giant rat', 'giant rat'), RAT_DIES, 'You gain 15 experience.'];
    expect(after([...steps, LATER, PROMPT]).inCombat).toBe(true);
    expect(after([...steps, '*Combat Off*']).inCombat).toBe(false);
  });

  it('keeps the fight this character goes on to', () => {
    const steps = [
      ...fighting('giant rat, obsidian statue', 'giant rat'),
      RAT_DIES,
      { send: 'aa obsidian statue' },
      '*Combat Engaged*'
    ];
    const on = after([...steps, LATER, PROMPT]);
    expect(on.inCombat).toBe(true);
    expect(on.combat.target).toBe('obsidian statue');
  });

  it('keeps the other monster still swinging, through a late Off and Engaged too', () => {
    const steps = [
      ...fighting('giant rat, obsidian statue', 'obsidian statue'),
      'The giant rat lunges at you!',
      STATUE_DIES
    ];
    const left = after(steps);
    // Only a placed room carries attackers over an Off (`LeftOff.resume`).
    expect(left.room.number).toBe(461);
    expect(left.inCombat).toBe(false);
    expect(left.combat.attackers).toEqual(['giant rat']);
    const late = after([...steps, '*Combat Off*', '*Combat Engaged*']);
    expect(late.combat.attackers).toEqual(['giant rat']);
  });

  it('waits a round where a namesake still stands, since the target may be the one left', () => {
    const steps = [...fighting('obsidian statue, obsidian statue', 'obsidian statue'), STATUE_DIES];
    expect(after(steps).inCombat).toBe(true);
    expect(after([...steps, LATER, PROMPT]).inCombat).toBe(false);
    const swung = [...steps, 'You slam obsidian statue for 20 damage!', LATER, PROMPT];
    expect(after(swung).inCombat).toBe(true);
  });

  it('lets go of the dead one where a namesake that never swung still stands', () => {
    const steps = [
      ...fighting('obsidian statue, obsidian statue', 'obsidian statue'),
      'The obsidian statue swings at you with their longsword!',
      STATUE_DIES
    ];
    expect(fightIsRunning(after([...steps, LATER, PROMPT]))).toBe(false);
    const other = [...steps, 'The obsidian statue swings at you with their longsword!'];
    const on = after([...other, LATER, PROMPT]);
    expect(on.inCombat).toBe(false);
    expect(on.combat.attackers).toEqual(['obsidian statue']);
  });

  it("goes on through this character's own spell on nobody named", () => {
    const steps = [
      ...fighting('giant rat, obsidian statue', 'giant rat'),
      RAT_DIES,
      'You summon a storm for 40 damage!'
    ];
    expect(after([...steps, LATER, PROMPT]).inCombat).toBe(true);
  });

  it("does not end the fight on another monster's death", () => {
    const steps = fighting('giant rat, obsidian statue', 'giant rat');
    const on = after([...steps, STATUE_DIES, LATER, PROMPT]);
    expect(on.room.occupants.map((who) => who.name)).toEqual(['giant rat']);
    expect(on.inCombat).toBe(true);
    expect(on.combat.target).toBe('giant rat');
  });

  /*
   * The floating key has no death in the message table, so its blow is all the
   * server prints (Soul on MajorBBS, 2027-01-01 05:42:14 and 05:44:14).
   */
  it('ends the fight on the blow that kills a monster whose death prints nothing', () => {
    const steps = fighting('floating key', 'floating key');
    expect(after(steps.slice(0, -1)).inCombat).toBe(true);
    const dead = after(steps);
    expect(dead.inCombat).toBe(false);
    expect(dead.combat.target).toBeNull();
    expect(dead.room.occupants).toEqual([]);
  });

  it('ends it a round after the room lists others and no target', () => {
    const listing = (here: string): Step[] => [
      PROMPT,
      { reread: true },
      'Black Steel Gate',
      `Also here: ${here}.`,
      'Obvious exits: north, closed door south'
    ];
    const steps = fighting('obsidian statue, giant rat', 'giant rat');
    const gone = [...steps, ...listing('obsidian statue')];
    expect(after(gone).inCombat).toBe(true);
    expect(after([...gone, LATER, PROMPT]).inCombat).toBe(false);
    const swung = [...gone, 'You slam giant rat for 2 damage!', LATER, PROMPT];
    expect(after(swung).inCombat).toBe(true);
    // One the room missed and that swings is still in the fight.
    const swings = [...gone, 'The giant rat lunges at you!', LATER, PROMPT];
    expect(after(swings).inCombat).toBe(true);
    const still = [...steps, ...listing('obsidian statue, giant rat'), LATER, PROMPT];
    expect(after(still).inCombat).toBe(true);
  });
});
