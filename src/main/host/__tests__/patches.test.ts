import { describe, expect, it } from 'vitest';

import { PushPatcher, type Patched } from '../web/patches';
import { PushPatches } from '../../../shared/patches';
import { asRpcFrame, type RpcPatch, type RpcPush } from '../../../shared/rpc';
import { Push } from '../../../shared/ipc';

const character = (session: string, payload: Record<string, unknown>): RpcPush => ({
  k: 'push',
  c: Push.character,
  p: { session, payload }
});

/** What the tab reads off the wire, as its bridge parses it. */
function onTheWire(patched: Patched): RpcPatch {
  if (patched.k !== 'patch') throw new Error(`not patched: ${patched.k}`);
  const frame = asRpcFrame(JSON.parse(`{"n":1,${patched.body}`));
  if (frame === null || frame.k !== 'patch') throw new Error(`not a patch: ${patched.body}`);
  return frame;
}

describe('a character push sent as what changed', () => {
  it('sends everything first, then only the fields that changed', () => {
    const patcher = new PushPatcher();
    const room = { name: 'Town Square', exits: ['n', 's'] };
    expect(onTheWire(patcher.patch(character('festus', { room, hp: 10 }))).set).toEqual({
      room,
      hp: 10
    });
    const second = onTheWire(patcher.patch(character('festus', { room, hp: 9 })));
    expect(second).toEqual({
      k: 'patch',
      n: 1,
      c: Push.character,
      s: 'festus',
      set: { hp: 9 },
      deep: {},
      drop: []
    });
  });

  it('names a field the state no longer has', () => {
    const patcher = new PushPatcher();
    patcher.patch(character('festus', { hp: 1, party: ['a'] }));
    expect(onTheWire(patcher.patch(character('festus', { hp: 1 }))).drop).toEqual(['party']);
  });

  it('keeps each character apart', () => {
    const patcher = new PushPatcher();
    patcher.patch(character('festus', { hp: 1 }));
    expect(onTheWire(patcher.patch(character('rayzor', { hp: 1 }))).set).toEqual({ hp: 1 });
  });

  it('sends the players book as the players whose record changed', () => {
    const patcher = new PushPatcher();
    const players = (payload: Record<string, unknown>): RpcPush => ({
      k: 'push',
      c: Push.players,
      p: { session: 'festus', payload }
    });
    const rayzor = { name: 'Rayzor', lastRoom: 'pa/1' };
    const soul = { name: 'Soul', lastRoom: 'pa/2' };
    patcher.patch(players({ rayzor, soul }));
    const moved = { ...soul, lastRoom: 'pa/3' };
    expect(onTheWire(patcher.patch(players({ rayzor, soul: moved })))).toMatchObject({
      c: Push.players,
      set: {},
      deep: { soul: { k: 'fields', set: { lastRoom: 'pa/3' }, deep: {}, drop: [] } },
      drop: []
    });
  });

  it('sends every other push whole', () => {
    expect(new PushPatcher().patch({ k: 'push', c: Push.notice, p: { message: 'x' } })).toEqual({
      k: 'whole'
    });
  });

  /*
   * The tally's experience samples were 24 KB of every character patch,
   * re-sent whole on each blow (2026-10-29 UTC).
   */
  it('sends a changed record as what changed in it, and a list as its new tail', () => {
    const patcher = new PushPatcher();
    const samples = Array.from({ length: 600 }, (_, at) => ({ at, experience: at * 10 }));
    const dealt = { melee: { count: 4, damage: 40 } };
    patcher.patch(character('festus', { tally: { samples, dealt, missed: 1 }, hp: 9 }));
    const kill = [...samples.slice(0, -1), { at: 599, experience: 9_999 }];
    const body = patcher.patch(
      character('festus', { tally: { samples: kill, dealt, missed: 2 }, hp: 9 })
    );
    expect(onTheWire(body)).toMatchObject({
      set: {},
      deep: {
        tally: {
          k: 'fields',
          set: { missed: 2 },
          deep: {
            samples: { k: 'tail', skip: 0, keep: 599, tail: [{ at: 599, experience: 9_999 }] }
          },
          drop: []
        }
      },
      drop: []
    });
    expect(body.k === 'patch' ? body.body.length : Infinity).toBeLessThan(300);
  });

  it('sends a list trimmed at its head as its new end, and a changed one whole', () => {
    const patcher = new PushPatcher();
    patcher.patch(character('festus', { samples: [1, 2, 3], buffs: ['bless', 'shield'] }));
    const next = onTheWire(
      patcher.patch(character('festus', { samples: [2, 3, 4], buffs: ['cure', 'light'] }))
    );
    expect(next.deep).toEqual({ samples: { k: 'tail', skip: 1, keep: 2, tail: [4] } });
    expect(next.set).toEqual({ buffs: ['cure', 'light'] });
  });

  /*
   * The commands sent are kept newest first, 60 to a character: 6 KB of an
   * automation patch on every command (2026-12-03, a tab on the hosted client).
   */
  it('sends a list kept newest first as its new head', () => {
    const patcher = new PushPatcher();
    const automation = (payload: Record<string, unknown>): RpcPush => ({
      k: 'push',
      c: Push.automation,
      p: { session: 'festus', payload }
    });
    const sent = Array.from({ length: 60 }, (_, at) => ({ at: 60 - at, command: `a rat ${at}` }));
    patcher.patch(automation({ sent, firings: ['bless'] }));
    const next = [{ at: 61, command: 'n' }, ...sent.slice(0, -1)];
    const body = patcher.patch(automation({ sent: next, firings: ['bless', 'bless'] }));
    expect(onTheWire(body).deep).toEqual({
      sent: { k: 'head', head: [{ at: 61, command: 'n' }], keep: 59 },
      firings: { k: 'tail', skip: 0, keep: 1, tail: ['bless'] }
    });
    expect(body.k === 'patch' ? body.body.length : Infinity).toBeLessThan(200);
    // A list that is neither goes whole.
    const other = onTheWire(
      patcher.patch(automation({ sent: [{ at: 99 }], firings: ['bless', 'bless'] }))
    );
    expect(other.set).toEqual({ sent: [{ at: 99 }] });
    expect(other.deep).toEqual({});
  });

  /* Todo 836's repeat test, made by the patch since 2026-11-04. */
  it('says a push that changes nothing the tab holds is the same, and still sends a first one', () => {
    const patcher = new PushPatcher();
    expect(patcher.patch(character('festus', {})).k).toBe('patch');
    const room = { name: 'Town Square' };
    patcher.patch(character('festus', { room, hp: 5 }));
    expect(patcher.patch(character('festus', { room, hp: 5 })).k).toBe('same');
    expect(patcher.patch(character('festus', { room: { name: 'Town Square' }, hp: 5 })).k).toBe(
      'same'
    );
    expect(onTheWire(patcher.patch(character('festus', { room, hp: 6 }))).set).toEqual({ hp: 6 });
  });

  it('patches each tab against what that tab was sent, from parts kept by object', () => {
    const items = [{ name: 'torch' }, { name: 'rope' }];
    const first = new PushPatcher();
    const second = new PushPatcher();
    first.patch(character('festus', { items, hp: 5 }));
    const grown = [...items, { name: 'lantern' }];
    expect(onTheWire(first.patch(character('festus', { items: grown, hp: 5 }))).deep).toEqual({
      items: { k: 'tail', skip: 0, keep: 2, tail: [{ name: 'lantern' }] }
    });
    // A tab that holds nothing yet is sent the whole list.
    expect(onTheWire(second.patch(character('festus', { items: grown, hp: 5 }))).set).toEqual({
      items: grown,
      hp: 5
    });
  });

  it('drops a field once JSON carries nothing for it, and sets it when it is back', () => {
    const patcher = new PushPatcher();
    patcher.patch(character('festus', { hp: 1, target: 'orc' }));
    const gone = onTheWire(patcher.patch(character('festus', { hp: 1, target: undefined })));
    expect(gone.drop).toEqual(['target']);
    expect(gone.set).toEqual({});
    expect(patcher.patch(character('festus', { hp: 1, target: undefined })).k).toBe('same');
    expect(onTheWire(patcher.patch(character('festus', { hp: 1, target: 'orc' }))).set).toEqual({
      target: 'orc'
    });
  });

  /* The patcher holds the values a tab was sent and compares the next state with them field by field. */
  it('leaves the tab holding each state in turn, whatever came, went or moved between them', () => {
    const patcher = new PushPatcher();
    const tab = new PushPatches();
    const room = { name: 'Town Square', exits: ['n', 's'] };
    const pack = [{ name: 'torch' }, { name: 'rope' }];
    const states: Record<string, unknown>[] = [
      { hp: 10, room, pack, resting: false },
      { hp: 9, room, pack, resting: false },
      {
        hp: 9,
        room: { ...room, exits: ['n'] },
        pack: [...pack, { name: 'lantern' }],
        target: 'orc'
      },
      { hp: 9, room: { ...room, exits: ['n'] }, pack: [pack[1]], target: null },
      { room, pack: [], resting: true, hp: 10 },
      { room, pack: [], resting: true, hp: 10, seen: undefined },
      {}
    ];
    let holds: unknown = null;
    for (const state of states) {
      const patched = patcher.patch(character('festus', state));
      // A push that is the same leaves the tab what it holds.
      if (patched.k !== 'same') {
        holds = (tab.apply(onTheWire(patched)).p as { payload: unknown }).payload;
      }
      // What JSON carries of the state: an undefined field is none.
      expect(holds).toEqual(JSON.parse(JSON.stringify(state)));
    }
  });
});
