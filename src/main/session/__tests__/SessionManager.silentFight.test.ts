/**
 * A fight the server says is on in which the character never swings, replayed
 * from Soul's wire (OCI MajorBBS, 2027-01-02 16:04:11, 17/326): `aa scythe
 * skeleton` was answered `*Combat Engaged*`, no blow of his followed for 90
 * rounds, and nothing attacked until the player typed an attack.
 */
import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';

import { setTuning, tuning } from '../../app/tuning';
import { WorldGraph } from '../../world/WorldGraph';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { SessionSink } from '../SessionSink';
import {
  build,
  client,
  collect,
  port,
  quiet,
  until,
  useSessionServer,
  wire
} from './sessionHarness';

const ROUND_GAP_MS = 60;
const ATTACK = 'aa scythe skeleton\r\n';
const SWINGS = [
  'The scythe skeleton swings at you with their rusty scythe!',
  'The weeping apparition lashes at you with its tendril!'
];

const world = WorldGraph.load(path.resolve('resources/world/majormud.jsonl.gz'));

useSessionServer();
afterEach(() => setTuning(DEFAULT_INTERNAL.tuning));

describe('a fight the character never swings in', () => {
  it('sends the attack again after the rounds allowed, and not in a fight that is going on', async () => {
    const { combat, hunting } = DEFAULT_INTERNAL.tuning;
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      combat: { ...combat, roundGapMs: ROUND_GAP_MS },
      hunting: { ...hunting, speedQuietMs: ROUND_GAP_MS }
    });
    let swungAt = 0;
    const sink: SessionSink = {
      ...collect().sink,
      block: (read) => void (swungAt += read.type === 'mob-misses' ? 1 : 0)
    };
    const session = build(sink, {
      world,
      automation: {
        ...quiet,
        combat: { ...quiet.combat, engage: 'hostile', retaliate: true, attack: 'aa' }
      }
    });
    await session.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    socket.on('data', (line: Buffer) => socket.write(line));
    const attacks = (): number => sent().split(ATTACK).length - 1;
    const say = (...lines: string[]): void =>
      void socket.write(
        `\x1b[79D\x1b[K${lines.map((line) => `${line}\r\n`).join('')}[HP=682/MA=65]:`
      );
    /** One round's blows, read by the session, and the quiet behind it. */
    const round = async (...own: string[]): Promise<void> => {
      const before = swungAt;
      say(...SWINGS, ...own);
      await until(() => swungAt === before + SWINGS.length);
      await new Promise((done) => setTimeout(done, ROUND_GAP_MS * 2));
    };

    socket.write('[MAJORMUD]: ');
    say();
    await until(() => session.character.phase === 'in-game');
    say(
      'Graveyard',
      'Also here: scythe skeleton, weeping apparition.',
      'Obvious exits: north, south'
    );
    await until(() => sent().includes('aa '));
    say('*Combat Engaged*');
    await until(() => session.character.inCombat);
    expect(attacks()).toBe(1);

    const allowed = tuning().combat.silentRounds;
    for (let fights = 0; fights < 2; fights += 1) {
      // His blow lands in the last round allowed, so nothing is sent.
      for (let silent = 1; silent < allowed; silent += 1) await round();
      await round('You stab scythe skeleton for 1 damage!');
    }
    for (let silent = 0; silent < allowed; silent += 1) await round();
    expect(attacks()).toBe(1);
    // Every round allowed has gone by: the next one's first blow sends the attack.
    await round();
    await until(() => attacks() === 2);
  });
});
