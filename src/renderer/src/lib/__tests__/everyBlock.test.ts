import { describe, expect, it } from 'vitest';

import type { SessionId } from '@shared/ipc';
import { readEveryBlock } from '../everyBlock';

/** What main was told, in order. */
function told(): { everyBlock(session: SessionId, on: boolean): void; said: string[] } {
  const said: string[] = [];
  return { said, everyBlock: (session, on) => said.push(`${session} ${on ? 'on' : 'off'}`) };
}

describe('the characters a window reads every block of', () => {
  it('tells main when the first view of a character comes and the last goes', () => {
    const api = told();
    const gameView = readEveryBlock(api, 'thorn-first');
    const mapCard = readEveryBlock(api, 'thorn-first');
    expect(api.said).toEqual(['thorn-first on']);
    gameView();
    // The map card still reads them.
    expect(api.said).toEqual(['thorn-first on']);
    mapCard();
    expect(api.said).toEqual(['thorn-first on', 'thorn-first off']);
  });

  it('counts each character on its own', () => {
    const api = told();
    const thorn = readEveryBlock(api, 'thorn-own');
    const mara = readEveryBlock(api, 'mara-own');
    thorn();
    expect(api.said).toEqual(['thorn-own on', 'mara-own on', 'thorn-own off']);
    mara();
  });

  it('counts a view that stops twice once', () => {
    const api = told();
    const gameView = readEveryBlock(api, 'thorn-twice');
    const mapCard = readEveryBlock(api, 'thorn-twice');
    gameView();
    gameView();
    // Positive control: the second stop of one view did not end the other's reading.
    expect(api.said).toEqual(['thorn-twice on']);
    mapCard();
    expect(api.said).toEqual(['thorn-twice on', 'thorn-twice off']);
  });
});
