/**
 * A condition in a room a lap only walks past (`CombatWhileHeld.pauses`),
 * replayed from Soul's OCI log (`logs/2026-12-28_00-39-01_soul.log` at
 * 02:15:17): a shambling mound engulfed him in Fungus Forest, 7/287, on a leg
 * of a loop with `passBelow`, and he stood until 02:17:33 without a swing.
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';

import { loadSpellMessages } from '../../world/SpellMessages';
import { WorldGraph } from '../../world/WorldGraph';
import { SpellMessageBook, spellLoreOf } from '../../../shared/spell-messages';
import { t } from '../../app/i18n';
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

const REPAINT = '\x1b[79D\x1b[K';
const BAR = '[HP=649/649,MA=96/96,Exp=325899933,Need=60292667,Wealth=7514900]:';
const MOUND = 'The shambling mound swings at you with its arm!';
const HERE = [
  'Fungus Forest',
  'Also here: shambling mound, small dark warlock.',
  'Obvious exits: west, northeast'
];
const ATTACK = /\baa? (shambling mound|small dark warlock)\r\n/;

const world = WorldGraph.load(path.resolve('resources/world/majormud.jsonl.gz'));

useSessionServer();

describe('held in a room the lap walks past', () => {
  /** A lap that has just walked into 7/287, its step on to 7/173 sent and unanswered. */
  async function walkedIn() {
    const rows = loadSpellMessages(path.resolve('resources/world/spell-messages.csv'), () => {});
    const shipped = SpellMessageBook.fromRows(rows);
    const { sink, notices, traces } = collect();
    const session = build(sink, {
      world,
      spellLore: spellLoreOf(shipped, new SpellMessageBook()),
      automation: {
        ...quiet,
        // Nothing asked on entry and both bars full: the lap's first step waits for no answer.
        asks: { ...quiet.asks, spellbook: false },
        combat: { ...quiet.combat, attack: 'aa', engage: 'hostile', retaliate: true }
      }
    });
    await session.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    // MajorMUD echoes each line as it reads it, and the queue sends nothing more until then.
    socket.on('data', (line: Buffer) => socket.write(line));
    const say = (...lines: string[]): void =>
      void socket.write(`${REPAINT}${lines.map((line) => `${line}\r\n`).join('')}${BAR}`);
    socket.write('[MAJORMUD]: ');
    say();
    await until(() => session.character.phase === 'in-game');
    say('Location:            7,286', 'Fungus Forest', 'Obvious exits: west, east');
    await until(() => session.character.room.number === 286);
    const lap = {
      name: 'lap',
      stops: [{ room: 'Fungus Forest, Cavern Wall 7/173' }],
      passBelow: 830_000
    };
    expect(session.loops.start(lap, session.character)).toBeNull();
    await until(() => /\be\r\n/.test(sent()));
    say(...HERE);
    await until(() => /\bne\r\n/.test(sent()));
    return { session, notices, traces, sent, say };
  }

  it('fights back until the hold passes, then walks on', async () => {
    const { session, notices, sent, say } = await walkedIn();
    say('The shambling mound engulfs you!', 'You are engulfed!');
    await until(() => session.character.afflictions.held === 'yes');
    say(MOUND);
    await until(() => ATTACK.test(sent()));
    expect(notices).toContain(t('automation.combat.onWhilePassing'));
    say('*Combat Engaged*');
    await until(() => session.character.inCombat);
    // The step the hold refused went unanswered: the client's bare Enter asks, and the room answers.
    await until(() => /\r\n\r\n/.test(sent()), 6000);
    say(...HERE);

    // Freed with both still standing: the step goes again, out of the fight.
    const before = sent().length;
    say('You are freed!');
    await until(() => /\bne\r\n/.test(sent().slice(before)), 6000);
    expect(notices).toContain(t('automation.combat.offPassingAgain'));
    expect(session.loops.progress.status).toBe('running');
  }, 20_000);

  it('swings at nothing there while no condition holds it', async () => {
    const { session, notices, traces, sent, say } = await walkedIn();
    say(MOUND);
    // Positive control: the blow was read, and auto-combat has decided on it.
    await until(() => session.character.combat.attackers.includes('shambling mound'));
    await until(() => traces.at(-1)?.combatPaused === true);
    expect(sent()).not.toMatch(ATTACK);
    expect(notices).not.toContain(t('automation.combat.onWhilePassing'));
  });
});
