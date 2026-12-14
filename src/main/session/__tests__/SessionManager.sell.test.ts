import { describe, it } from 'vitest';
import { worldOf } from '../../world/__tests__/realmFile';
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

useSessionServer();

/*
 * The sell list reaches the wire from a session, not only from `AutoSell`
 * driven by hand: on 2026-12-13 Soul stood in Skali's with twelve crimson
 * helms on the list and nothing went, because no character state reached the
 * module (`logs/2026-12-13_20-12-13_soul.activity.log`, 01:40:13).
 */
describe('the auto-sell list in a session', () => {
  it('sells a listed item at the shop in the room that buys it', async () => {
    const world = worldOf(
      [{ m: 1, r: 305, n: "Skali's Fine Armour, Front Room", x: { s: { m: 1, r: 301 } }, s: 43 }],
      {
        v: 92,
        items: [{ id: 1493, n: 'crimson helm', price: 15, cur: 3, type: 0, worn: 2, uses: -1 }],
        shops: [{ id: 43, n: 'Armour Shop, Head/Hands/Feet', items: [1493], t: 10 }]
      }
    );
    const { sink } = collect();
    const automation = { ...quiet, sell: { items: [{ name: 'crimson helm', keep: 0 }] } };
    const session = build(sink, { world, automation });
    await session.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Location:            1,305\r\n');
    socket.write("Skali's Fine Armour, Front Room\r\nObvious exits: south\r\n");
    socket.write('[HP=100/100]:\r\n');
    await until(() => session.character.room.number === 305);
    socket.write('You are carrying 2 crimson helm\r\n');
    socket.write('Wealth: 0 copper farthings\r\n');
    socket.write('Encumbrance: 550/9000 - None [6%]\r\n');
    socket.write('[HP=100/100]:\r\n');

    await until(() => /\bsell crimson helm\r\n/.test(seen()));
  });
});
