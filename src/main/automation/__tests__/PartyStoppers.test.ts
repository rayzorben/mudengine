import { beforeEach, describe, expect, it } from 'vitest';

import { PartyStoppers, wayQuestion } from '../PartyStoppers';
import { t } from '../../app/i18n';
import type { Block } from '../../../shared/blocks';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { parseRemoteReply } from '../../../shared/remotes';

/* The Silver River's spell, with the two cheapest boats. */
const RIVER = wayQuestion({
  spell: 753,
  name: 'river damage',
  items: [
    { id: 690, name: 'log raft' },
    { id: 691, name: 'wooden skiff' }
  ]
});

let asked: string[];
let notices: string[];
let ours: Set<string>;
let now: number;
let party: PartyStoppers;

beforeEach(() => {
  asked = [];
  notices = [];
  ours = new Set(['brakkle']);
  now = 1_000;
  party = new PartyStoppers(
    {
      ask: (who, name, argument) => {
        asked.push(`${who} @${name}${argument === undefined ? '' : ` ${argument}`}`);
        return true;
      },
      runsThisClient: (who) => ours.has(who.toLowerCase()),
      notice: (message) => notices.push(message)
    },
    () => now
  );
});

const heard = (from: string, text: string): boolean => party.heard(from, parseRemoteReply(text)!);
/** `--- Telepath Sent to <to> ---`, bound to what was sent. */
const went = (to: string, sent: string): Block =>
  ({ type: 'conversation-telepath', groups: { player: to, sent } }) as unknown as Block;

/* Soul leading Rayzor and Yang, 2026-12-15: asked `@stoppers 1180`, the waterskins they carried left out. */
describe('asking the party what stops the desert', () => {
  const DESERT = wayQuestion({
    spell: 683,
    name: 'desert spell',
    items: [{ id: 1180, name: 'sunstone wristband' }],
    ownItems: [{ id: 283, name: 'waterskin' }]
  });

  it('asks a member on this client for the waterskin after the wristband, and reads it', () => {
    party.settle(DESERT, ['Brakkle']);
    expect(asked).toEqual(['Brakkle @stoppers 1180;283']);
    heard('Brakkle', '{yes: 283}');
    expect(party.settle(DESERT, ['Brakkle']).answers.get('Brakkle')).toEqual({
      kind: 'has',
      item: 283
    });
  });

  it('reads {no} as a waterskin helping, and {no wards} as it not', () => {
    party.settle(DESERT, ['Brakkle']);
    heard('Brakkle', '{no}');
    expect(party.settle(DESERT, ['Brakkle']).answers.get('Brakkle')).toEqual({
      kind: 'lacks',
      wards: true
    });
    party.forget('Brakkle');
    party.settle(DESERT, ['Brakkle']);
    heard('Brakkle', '{no wards}');
    expect(party.settle(DESERT, ['Brakkle']).answers.get('Brakkle')).toEqual({
      kind: 'lacks',
      wards: false
    });
  });

  it('asks anyone else for the wristband alone', () => {
    party.settle(DESERT, ['Rand']);
    expect(asked).toEqual(['Rand @have sunstone wristband']);
  });

  it('asks nobody else where only a ward stops it, and says who', () => {
    const ward = { ...DESERT, items: [] };
    expect(party.settle(ward, ['Rand'])).toEqual({
      asking: [],
      answers: new Map(),
      unasked: ['Rand']
    });
    party.settle(ward, ['Brakkle']);
    expect(asked).toEqual(['Brakkle @stoppers ;283']);
  });

  it('counts a waterskin handed to a member on this client as carried', () => {
    party.gave('Brakkle', 283);
    expect(party.settle(DESERT, ['Brakkle']).answers.get('Brakkle')).toEqual({
      kind: 'has',
      item: 283
    });
    expect(asked).toEqual([]);
  });
});

describe('asking the party what stops the river', () => {
  it('asks a member on this client by row id, and reads which they carry', () => {
    expect(party.settle(RIVER, ['Brakkle'])).toEqual({
      asking: ['Brakkle'],
      answers: new Map(),
      unasked: []
    });
    expect(asked).toEqual(['Brakkle @stoppers 690,691']);
    // Asked once while the question is out.
    expect(party.settle(RIVER, ['Brakkle']).asking).toEqual(['Brakkle']);
    expect(asked).toHaveLength(1);
    expect(heard('Brakkle', '{yes: 691}')).toBe(true);
    expect(party.settle(RIVER, ['Brakkle'])).toEqual({
      asking: [],
      answers: new Map([['Brakkle', { kind: 'has', item: 691 }]]),
      unasked: []
    });
  });

  it('asks anyone else @have per boat in order, stopping at the first yes', () => {
    party.settle(RIVER, ['Rand']);
    expect(asked).toEqual(['Rand @have log raft']);
    expect(heard('Rand', '{no}')).toBe(true);
    expect(asked).toEqual(['Rand @have log raft', 'Rand @have wooden skiff']);
    expect(heard('Rand', '{yes: 1}')).toBe(true);
    expect(party.settle(RIVER, ['Rand']).answers.get('Rand')).toEqual({ kind: 'has', item: 691 });
  });

  it('reads {no} to the last boat as lacking, and a lapse or a refusal as silence', () => {
    party.settle(RIVER, ['Rand', 'Soul', 'Brakkle']);
    heard('Rand', '{no}');
    heard('Rand', '{no}');
    heard('Brakkle', '{command invalid or not allowed}');
    party.onBlock(went('Soul', '@have log raft'));
    party.sweep(now + DEFAULT_INTERNAL.tuning.remotes.stopperReplyMs - 1);
    expect(party.settle(RIVER, ['Soul']).asking).toEqual(['Soul']);
    now += DEFAULT_INTERNAL.tuning.remotes.stopperReplyMs;
    party.sweep(now);
    const { answers } = party.settle(RIVER, ['Rand', 'Soul', 'Brakkle']);
    expect(answers.get('Rand')).toEqual({ kind: 'lacks', wards: false });
    expect(answers.get('Soul')).toEqual({ kind: 'silent' });
    expect(answers.get('Brakkle')).toEqual({ kind: 'silent' });
    expect(notices).toEqual([
      t('automation.stoppers.lapsed', { who: 'Soul', what: 'river damage' })
    ]);
  });

  it('waits out a refused telepath: the short wait starts once the server says it went', () => {
    party.settle(RIVER, ['Rand']);
    // Refused and resent two seconds later; nothing said it went yet.
    now += DEFAULT_INTERNAL.tuning.remotes.stopperReplyMs;
    party.sweep(now);
    expect(party.settle(RIVER, ['Rand']).asking).toEqual(['Rand']);
    party.onBlock(went('Rand', '@wealth'));
    party.onBlock(went('Rand', '@have log raft'));
    now += DEFAULT_INTERNAL.tuning.remotes.stopperReplyMs - 1;
    party.sweep(now);
    expect(heard('Rand', '{no}')).toBe(true);
    expect(asked).toEqual(['Rand @have log raft', 'Rand @have wooden skiff']);
    // Never said to have gone: written off at the long wait.
    now += DEFAULT_INTERNAL.tuning.remotes.replyMs;
    party.sweep(now);
    expect(party.settle(RIVER, ['Rand']).answers.get('Rand')).toEqual({ kind: 'silent' });
  });

  it('reads nothing from somebody not asked, and asks again once forgotten', () => {
    expect(heard('Rand', '{no}')).toBe(false);
    party.settle(RIVER, ['Rand']);
    heard('Rand', '{yes: 1}');
    party.forget('Rand');
    expect(party.settle(RIVER, ['Rand']).asking).toEqual(['Rand']);
    expect(asked).toEqual(['Rand @have log raft', 'Rand @have log raft']);
  });

  /*
   * Issue 27, Entreri on Silvermere, 2026-12-23: Drizzt said {no}, picked a
   * raft up off the river and Cadderly bought his own, and every walk after
   * went back to Boat Launch to buy them two more.
   */
  it('asks a member who said no again at the next walk, keeping a yes', () => {
    party.settle(RIVER, ['Drizzt', 'Rand']);
    heard('Drizzt', '{no}');
    heard('Drizzt', '{no}');
    heard('Drizzt', '{no}');
    heard('Rand', '{yes: 1}');
    party.askAgainWhoLacked(RIVER.key);
    const asks = asked.length;
    const again = party.settle(RIVER, ['Drizzt', 'Rand']);
    expect(again.asking).toEqual(['Drizzt']);
    expect(again.answers.get('Rand')).toEqual({ kind: 'has', item: 690 });
    expect(asked.slice(asks)).toEqual(['Drizzt @have log raft']);
  });

  it('holds a member carrying what they were handed, never asking MegaMUD again', () => {
    // Festus and Killa, 2026-12-13: Killa's MegaMUD said {no} behind each of four rafts handed over.
    party.settle(RIVER, ['Killa']);
    heard('Killa', '{no}');
    heard('Killa', '{no}');
    expect(party.settle(RIVER, ['Killa']).answers.get('Killa')).toEqual({
      kind: 'lacks',
      wards: false
    });
    party.gave('Killa', 690);
    const asks = asked.length;
    expect(party.settle(RIVER, ['Killa']).answers.get('Killa')).toEqual({ kind: 'has', item: 690 });
    // Another spell the raft stops is answered by the same hand-over.
    const rapids = wayQuestion({
      spell: 754,
      name: 'rapids',
      items: [{ id: 690, name: 'log raft' }]
    });
    expect(party.settle(rapids, ['Killa'])).toEqual({
      asking: [],
      answers: new Map([['Killa', { kind: 'has', item: 690 }]]),
      unasked: []
    });
    // A walk asking again after the Get (`PartyKeys.consider`) keeps the hand-over.
    party.askAgainWhoLacked(RIVER.key);
    expect(party.settle(RIVER, ['Killa']).answers.get('Killa')).toEqual({ kind: 'has', item: 690 });
    expect(asked).toHaveLength(asks);
    // A quest step may have taken it, and leaving the party forgets it.
    party.used('Killa', rapids);
    expect(party.settle(RIVER, ['Killa']).asking).toEqual(['Killa']);
    party.gave('Killa', 690);
    party.forget('Killa');
    expect(party.settle(RIVER, ['Killa']).asking).toEqual(['Killa']);
  });

  it('records silence where the queue would not ask', () => {
    const held = new PartyStoppers({ ask: () => false, runsThisClient: () => false });
    expect(held.settle(RIVER, ['Rand']).answers.get('Rand')).toEqual({ kind: 'silent' });
  });

  it('asks a purse once and reads the copper, or its lapse as null', () => {
    expect(party.askWealth('Rand')).toBe(true);
    expect(party.askWealth('Rand')).toBe(true);
    expect(asked).toEqual(['Rand @wealth']);
    expect(party.purseOf('Rand')).toBeUndefined();
    expect(heard('Rand', '{1234 copper}')).toBe(true);
    expect(party.purseOf('Rand')).toBe(1234);
    party.askWealth('Soul');
    now += DEFAULT_INTERNAL.tuning.remotes.replyMs + 1;
    party.sweep(now);
    expect(party.purseOf('Soul')).toBeNull();
  });
});
