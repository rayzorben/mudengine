import { describe, expect, it } from 'vitest';
import type net from 'node:net';
import type { AutomationSnapshot } from '../../../shared/automation';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { t } from '../../app/i18n';
import { setTuning } from '../../app/tuning';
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

const PROMPT = '[HP=692/803,MA=146/146]:';
const SWAP = [
  'remove stormmetal greataxe',
  'wear large silvery cross',
  'use large silvery cross',
  'remove large silvery cross',
  'wear stormmetal greataxe'
];
/** What the server prints for each command, from the log below. */
const ANSWERS: Readonly<Record<string, string>> = {
  'remove stormmetal greataxe': 'You have removed stormmetal greataxe.\r\n',
  'wear large silvery cross': 'You are now wearing large silvery cross.\r\n',
  'use large silvery cross': 'You are surrounded by a brilliant light!\r\n',
  'remove large silvery cross': 'You have removed large silvery cross.\r\n',
  'wear stormmetal greataxe': 'You are now holding stormmetal greataxe.\r\n',
  'a devourer': '*Combat Engaged*\r\n'
};

/** Festus in the game with the greataxe in hand, the cross in the pack and ticked in Items That Bless. */
async function festus(): Promise<{
  socket: net.Socket;
  /** The commands of `ANSWERS` sent so far, in order. */
  sent: () => string[];
  /** The server prints the inventory, which is what lets a swap start. */
  listPack: () => void;
  traces: AutomationSnapshot[];
}> {
  const world = worldOf(
    [{ m: 16, r: 1811, n: 'Undermountain Caverns', x: { w: { m: 16, r: 1812 } } }],
    {
      v: 92,
      items: [
        { id: 831, n: 'large silvery cross', type: 0, worn: 12, uses: -1, ab: [[43, 448]] },
        {
          ...{ id: 1213, n: 'stormmetal greataxe', type: 1, worn: 1, uses: -1 },
          wpn: { min: 25, max: 65, spd: 3200, str: 110, acc: 8, kind: 3 }
        }
      ],
      spells: [{ id: 448, n: 'cross of vengeance', short: 'cross', mana: 15, dur: 600, tg: 1 }]
    }
  );
  const { sink, traces } = collect();
  const automation = {
    ...quiet,
    combat: { ...DEFAULT_CONFIG.automation.combat, engage: 'all' as const },
    spells: {
      ...DEFAULT_CONFIG.automation.spells,
      invokeItems: true,
      invokeWith: ['large silvery cross']
    }
  };
  const session = build(sink, { world, automation });
  await session.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
  const socket = await client();
  const seen = wire(socket);
  socket.write(`Undermountain Caverns\r\nObvious exits: west\r\n${PROMPT}`);
  return {
    socket,
    traces,
    sent: () =>
      seen()
        .split('\r\n')
        .filter((line) => line in ANSWERS),
    // One write, so nothing of it is read after the swap it allows is held.
    listPack: () => {
      socket.write(
        'You are carrying stormmetal greataxe (Weapon Hand), large silvery cross\r\n' +
          `Wealth: 0 copper farthings\r\nEncumbrance: 550/9000 - None [6%]\r\n${PROMPT}`
      );
    }
  };
}

describe('a bless item swapped in under a two-handed weapon', () => {
  /*
   * Festus on OCI, 2026-12-24 17:16:05 (`2026-12-24_16-08-59_festus.log`): the
   * cross went on and off with no `use` between, `a devourer` went with the
   * greataxe off, and the attack did not go again until the player pressed Enter.
   */
  it('uses the cross, and attacks once the greataxe is back with nothing typed', async () => {
    const { socket, sent, listPack } = await festus();
    /*
     * Each answer comes in one read with the prompt after it and a line behind
     * that, so every prompt that gives the queue its credit back is in the
     * middle of a read. The devourer is there from the first answer on.
     */
    let answered = 0;
    let walkedIn = false;
    const answer = setInterval(() => {
      for (const command of sent().slice(answered)) {
        answered += 1;
        const room = walkedIn
          ? ''
          : 'Undermountain Caverns\r\nAlso here: devourer.\r\nObvious exits: west\r\n';
        walkedIn = true;
        socket.write(`${command}\r\n${ANSWERS[command]}${PROMPT}\r\n${room}${PROMPT}`);
      }
    }, 10);
    try {
      listPack();
      await until(() => sent().includes('a devourer'));
    } finally {
      clearInterval(answer);
    }
    expect(sent()).toEqual([...SWAP, 'a devourer']);
  });

  /* Out of a fight no line has to come in the off-round, so the clock tick starts a held swap. */
  it('starts a swap held for the off-round with nothing more read', async () => {
    const offRound = (blessOffRoundShare: number): void =>
      setTuning({
        ...DEFAULT_INTERNAL.tuning,
        session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 },
        spells: { ...DEFAULT_INTERNAL.tuning.spells, blessOffRoundShare }
      });
    offRound(0);
    const { socket, sent, listPack, traces } = await festus();
    // A round seen, and the fight over.
    socket.write(`*Combat Engaged*\r\nYou chop devourer for 93 damage!\r\n${PROMPT}`);
    socket.write(`*Combat Off*\r\n${PROMPT}`);
    listPack();
    await until(() =>
      traces.some((trace) =>
        trace.safety.some((each) => each.refused === t('automation.blessRound.swapHeld'))
      )
    );
    expect(sent()).toEqual([]);
    offRound(1);
    await until(() => sent().includes('remove stormmetal greataxe'));
  });
});
