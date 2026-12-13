import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER } from '../character';
import { Invoke, Push } from '../ipc';
import { asPeerSheet, UNKNOWN_PEER_SHEET } from '../peers';
import { RELAY_CONTRACT, relayContractOf, relayedAnswer, relayedPush } from '../relayContract';
import { NO_TALLY } from '../tally';

/** A tally as a build from before the HP and mana ranges sends it. */
function tallyWithoutRanges(): Record<string, unknown> {
  const { vitals: _vitals, ...rest } = { ...NO_TALLY, kills: 4 };
  return rest;
}

describe('reading what an older sharer sends', () => {
  it("fills the HP and mana ranges an older build's character lacks, keeping what it sent", () => {
    const sent = { name: 'Brakkle', tally: tallyWithoutRanges() };
    const relayed = relayedPush(Push.character, sent);
    const read = relayed.value as typeof EMPTY_CHARACTER;
    expect(read.tally.vitals).toEqual(NO_TALLY.vitals);
    expect(read.tally.kills).toBe(4);
    expect(read.name).toBe('Brakkle');
    // A field the older build never sent at all is this build's unknown.
    expect(read.vitals).toEqual(EMPTY_CHARACTER.vitals);
    // Each field filled in is named, for the controller's activity record.
    expect(relayed.filled).toContain('tally.vitals');
    expect(relayed.filled).toContain('vitals');
    expect(relayed.filled).not.toContain('tally');
  });

  it("fills the attach snapshot's character and baseline, and keeps a baseline that was never set", () => {
    const relayed = relayedAnswer(Invoke.attach, {
      character: { tally: tallyWithoutRanges() },
      statsBase: tallyWithoutRanges(),
      lines: ['kept']
    });
    const read = relayed.value as {
      character: typeof EMPTY_CHARACTER;
      statsBase: typeof NO_TALLY;
      lines: string[];
    };
    expect(relayed.filled).toEqual(
      expect.arrayContaining(['character.tally.vitals', 'statsBase.vitals'])
    );
    expect(read.character.tally.vitals).toEqual(NO_TALLY.vitals);
    expect(read.statsBase.vitals).toEqual(NO_TALLY.vitals);
    expect(read.lines).toEqual(['kept']);
    const never = relayedAnswer(Invoke.attach, { statsBase: null }).value as {
      statsBase: unknown;
    };
    expect(never.statsBase).toBeNull();
  });

  it('passes a channel whose shape it does not fill as sent', () => {
    const sent = { hp: 1 };
    expect(relayedPush(Push.data, sent)).toEqual({ value: sent, filled: [] });
    expect(relayedAnswer(Invoke.getLines, sent).value).toBe(sent);
  });

  it("reads the sheet's contract, and takes a sheet from before it as the first", () => {
    expect(relayContractOf(UNKNOWN_PEER_SHEET)).toBe(1);
    const sheet = asPeerSheet({ v: 1, relay: RELAY_CONTRACT + 1 });
    expect(sheet === null ? null : relayContractOf(sheet)).toBe(RELAY_CONTRACT + 1);
    expect(asPeerSheet({ v: 1 })?.relay).toBeNull();
  });
});
