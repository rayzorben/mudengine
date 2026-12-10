import { beforeEach, describe, expect, it } from 'vitest';

import { PartyUpdates } from '../PartyUpdates';
import type { UpdateOffer, UpdateState } from '../../../shared/update';
import type { UpdatesConfig } from '../../../shared/updateConfig';

const OFFER: UpdateOffer = {
  commit: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b',
  version: '0.15.0',
  builtAt: '2026-12-09T18:00:00Z',
  channel: 'commit',
  notes: [],
  needsInstaller: false
};

let settings: UpdatesConfig;
let offered: UpdateOffer | null;
let calls: string[];
let recorded: string[];
let restarts: boolean;
let built: boolean;

const fake = {
  state: (): UpdateState => ({
    channel: settings.channel,
    offered,
    chosen: false,
    checking: false,
    checkedAt: null,
    problem: null
  }),
  choose: (use: boolean): UpdateState => {
    calls.push(`choose ${use}`);
    return fake.state();
  },
  restartNow: (): boolean => {
    calls.push('restart');
    return restarts;
  },
  reconsider: (): void => {
    calls.push('reconsider');
  }
};

function make(): PartyUpdates {
  return new PartyUpdates({
    updater: () => (built ? fake : null),
    settings: () => settings,
    record: (text) => {
      // Said before anything is done.
      expect(calls).toEqual([]);
      recorded.push(text);
    }
  });
}

beforeEach(() => {
  settings = { channel: 'commit', always: true };
  offered = OFFER;
  calls = [];
  recorded = [];
  restarts = true;
  built = true;
});

describe('the client update held for a party leader', () => {
  it('is held while any character follows a leader, and reconsidered as that changes', () => {
    const party = make();
    party.for('yang').following('Rayzor');
    party.for('soul').following('Rayzor');
    expect(party.held()).toBe(true);
    party.for('yang').following(null);
    expect(party.held()).toBe(true);
    party.for('soul').following(null);
    expect(party.held()).toBe(false);
    expect(calls).toEqual(['reconsider', 'reconsider']);
  });

  it('names the build waiting only with Always Update on', () => {
    const party = make();
    expect(party.for('yang').waiting()).toBe('0.15.0 1a2b3c4d');
    settings = { channel: 'commit', always: false };
    expect(party.for('yang').waiting()).toBeNull();
    settings = { channel: 'commit', always: true };
    offered = { ...OFFER, needsInstaller: true };
    expect(party.for('yang').waiting()).toBeNull();
  });

  it("chooses the build and restarts on the leader's word, recorded first", () => {
    expect(make().for('yang').updateNow('Rayzor')).toBeNull();
    expect(recorded).toEqual([
      '@update from Rayzor: build 0.15.0 1a2b3c4d is used and the client restarts'
    ]);
    expect(calls).toEqual(['choose true', 'restart']);
  });

  it('says why it did not restart', () => {
    settings = { channel: 'commit', always: false };
    expect(make().for('yang').updateNow('Rayzor')).toEqual({ why: 'always-off' });
    settings = { channel: 'commit', always: true };
    offered = null;
    expect(make().for('yang').updateNow('Rayzor')).toEqual({ why: 'nothing-waiting' });
    built = false;
    expect(make().for('yang').updateNow('Rayzor')).toEqual({ why: 'not-updating' });
    expect(calls).toEqual([]);
    expect(recorded).toHaveLength(3);
  });

  it('does not hang up a character that follows another leader, and names that leader', () => {
    const party = make();
    party.for('yang').following('Rayzor');
    party.for('brakkle').following('Festus');
    party.for('soul').following('rayzor');
    calls = [];
    expect(party.for('yang').updateNow('Rayzor')).toEqual({
      why: 'other-leaders',
      leaders: ['Festus']
    });
    expect(calls).toEqual([]);
    // Once Brakkle follows nobody, Rayzor's word restarts the client.
    party.for('brakkle').following(null);
    calls = [];
    recorded = [];
    expect(party.for('yang').updateNow('Rayzor')).toBeNull();
    expect(calls).toEqual(['choose true', 'restart']);
  });
});
