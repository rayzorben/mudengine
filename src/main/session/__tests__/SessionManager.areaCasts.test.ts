/**
 * AE Casts Per Fight over the wire (issue 37), replayed from Alanon's second
 * debug report (build 904ef713, 2027-01-02 08:20:06, five giant crabs on the
 * Sandbar, 16/287): the cap was 1, and earthquake landed twice and was cast a
 * third time. Counting a landing needs the caster's own start line, which
 * `AutoCombat` never handed to `AttackSpells`; the unit tests beside that
 * class call it directly, so this one goes through the whole session.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { loadSpellMessages } from '../../world/SpellMessages';
import { WorldGraph } from '../../world/WorldGraph';
import { MessageBook, parseMessagesCsv } from '../../../shared/messages';
import { NO_SHIPPED_SENTENCES } from '../../../shared/sentences';
import { SpellMessageBook, spellLoreOf } from '../../../shared/spell-messages';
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
const GESTURE = 'You make a sharp gesture!';
const CRABS = [
  'Sandbar',
  'Also here: giant crab, giant crab, giant crab, giant crab, giant crab.',
  'Obvious exits: north, east'
];
const FURY = 'fury giant crab\r\n';

const world = WorldGraph.load(path.resolve('resources/world/majormud.jsonl.gz'));
const spellRows = loadSpellMessages(path.resolve('resources/world/spell-messages.csv'), () => {});
const messages = MessageBook.fromRows(
  parseMessagesCsv(fs.readFileSync(path.resolve('resources/world/messages.csv'), 'utf8'))
);

useSessionServer();

describe('AE Casts Per Fight on the wire', () => {
  /** Alanon in a room of five giant crabs, his opening earthquake engaged. */
  async function quaking() {
    const { sink } = collect();
    const session = build(sink, {
      world,
      sentences: { ...NO_SHIPPED_SENTENCES, messages },
      spellLore: spellLoreOf(SpellMessageBook.fromRows(spellRows), new SpellMessageBook()),
      automation: {
        ...quiet,
        asks: { ...quiet.asks, spellbook: false },
        combat: { ...quiet.combat, engage: 'hostile', retaliate: true },
        spells: {
          ...quiet.spells,
          autoChoose: false,
          attack: 'elemental fury',
          minMana: 0,
          areaAttack: 'earthquake',
          areaMinMobs: 3,
          areaMinMana: 0,
          areaCasts: 1
        }
      }
    });
    await session.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    socket.on('data', (line: Buffer) => socket.write(line));
    let mana = 317;
    const say = (...lines: string[]): void =>
      void socket.write(
        `${REPAINT}${lines.map((line) => `${line}\r\n`).join('')}[HP=343/MA=${mana}]:`
      );
    /** One round of the server's repeat, and the crabs' answer to it. */
    const quake = (damage: number): void => {
      mana -= 60;
      say(GESTURE, `An earthquake rocks the room for ${damage} damage!`);
      say('The giant crab pinches you for 4 damage!');
    };
    socket.write('[MAJORMUD]: ');
    say();
    await until(() => session.character.phase === 'in-game');
    say(...CRABS);
    await until(() => sent().includes('quak\r\n'));
    say('*Combat Engaged*');
    await until(() => session.character.inCombat);
    return { session, sent, say, quake };
  }

  it('casts elemental fury after the one earthquake, and no second one after a blessing', async () => {
    const { session, sent, say, quake } = await quaking();
    quake(141);
    await until(() => sent().includes(FURY));
    say('*Combat Off*', '*Combat Engaged*');

    // 08:17:46: stoneskin broke the fight and `quak` went out again behind it.
    const before = sent().length;
    say('*Combat Off*');
    await until(() => !session.character.inCombat);
    say('You cast stoneskin on yourself!');
    await until(() => sent().slice(before).includes(FURY));
    expect(sent().match(/quak\r\n/g)).toHaveLength(1);
  });
});
