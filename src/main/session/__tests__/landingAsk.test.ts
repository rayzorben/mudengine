import { describe, expect, it, vi } from 'vitest';

import type { Intent } from '../../automation/CommandQueue';
import { Classifier } from '../../parse/Classifier';
import { CharacterTracker } from '../../parse/CharacterTracker';
import { actsOf, applyAct, readLine } from '../../parse/lineActs';
import { askAfterFailure, askLanding } from '../landingAsk';
import type { UnseenLanding } from '../../parse/expectations';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { REREAD_ROOM } from '../../../shared/commands';
import { NUDGE_KEY } from '../../../shared/walk';

/*
 * MajorMUD's `sys go` answers with its echo and a bare prompt, and only an
 * Enter prints the room (OmniverseBBS). Nothing here is a walk: on 2026-12-02
 * the walk's `sys go rhud` went out as a fight stopped the walk, and the
 * low-health `sys go sil` is never a walk's, and neither room was asked for
 * (`2026-12-02_03-38-11_yang.mudcap.jsonl` t=2428664 and t=2589179).
 */
function rig(landedUnseen: UnseenLanding | null, current: CharacterState = EMPTY_CHARACTER) {
  const sent: Intent[] = [];
  const queue = { offer: vi.fn((intent: Intent) => (sent.push(intent), 'queued' as const)) };
  return { tracker: { landedUnseen, current }, queue, sent };
}

const DARK: CharacterState = {
  ...EMPTY_CHARACTER,
  room: { ...EMPTY_CHARACTER.room, light: 'pitch black' }
};
const BLIND: CharacterState = {
  ...EMPTY_CHARACTER,
  afflictions: { ...EMPTY_CHARACTER.afflictions, blind: 'yes' }
};

describe('askLanding', () => {
  it('sends one bare Enter for a portal that landed with no room printed', () => {
    const { tracker, queue, sent } = rig('answered');
    askLanding(tracker, queue);
    expect(sent).toHaveLength(1);
    // On the nudge's key, so the walk's own nudge and this are never queued together.
    expect(sent[0]).toMatchObject({
      command: REREAD_ROOM,
      priority: 'probe',
      coalesceKey: NUDGE_KEY,
      decision: 'walk-nudge'
    });
  });

  it('sends nothing while no portal has landed unseen', () => {
    const { tracker, queue, sent } = rig(null);
    askLanding(tracker, queue);
    expect(sent).toEqual([]);
  });

  // A dark reprint names nothing and would be taken as the landing (todo 808).
  it('sends nothing for a room script from a pitch-black room, or for a blind character', () => {
    const dark = rig('answered', DARK);
    askLanding(dark.tracker, dark.queue);
    expect(dark.sent).toEqual([]);

    const blind = rig('answered', BLIND);
    askLanding(blind.tracker, blind.queue);
    expect(blind.sent).toEqual([]);

    // Positive control: the same character in a room it can see.
    const lit = rig('answered');
    askLanding(lit.tracker, lit.queue);
    expect(lit.sent).toHaveLength(1);
  });

  /*
   * Rayzor's `sys go khaz` out of the Dark Cave, with no light carried: echo
   * and prompt at t=13483910, no Enter, and the client read the cave for a
   * minute while he stood at Khazarad's Entry Arch
   * (`2026-12-11_04-25-27_rayzor_cleric.mudcap.jsonl`).
   */
  it('asks for a sys go’s landing from a pitch-black room, and for a blind character', () => {
    for (const unseeing of [DARK, BLIND]) {
      const { tracker, queue, sent } = rig('moved', unseeing);
      askLanding(tracker, queue);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ command: REREAD_ROOM, coalesceKey: NUDGE_KEY });
    }
  });
});

describe('askAfterFailure', () => {
  it('reads the room again after a refused room command, and never behind a move owed', () => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    const { queue, sent } = rig(null);
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const line = { seq, at: Date.now(), text, plain: text, terminator: 'newline' as const };
      for (const act of actsOf(readLine(classifier, line))) {
        applyAct(tracker, act);
        if ('block' in act) askAfterFailure(act.block, tracker, queue);
      }
    };
    feed('[HP=100]:');
    tracker.hintTeleport('go manhole', 1, 2);
    tracker.observeCommand('go manhole');
    expect(tracker.pendingMoves).toBe(1);
    feed('You cannot do that right now!');
    expect(tracker.pendingMoves).toBe(0);
    expect(sent.map((intent) => intent.command)).toEqual([REREAD_ROOM]);
    // Still queued when the next move goes out: dropped at the send (todo 808).
    tracker.observeCommand('n');
    expect(sent[0]?.stillWanted?.()).toBe(false);
  });
});
