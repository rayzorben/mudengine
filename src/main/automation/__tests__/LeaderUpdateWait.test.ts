import { beforeEach, describe, expect, it } from 'vitest';

import { LeaderUpdateWait } from '../LeaderUpdateWait';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { PartyUpdate, PartyUpdateRefusal } from '../../../shared/partyUpdate';

const { updateAvailableEveryMs } = tuning().remotes;
const BUILD = '0.15.0 1a2b3c4d';

const config = (over: Partial<AutomationConfig> = {}): AutomationConfig => ({
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  ...over
});

/** Yang, following `leader` (or nobody). */
function yang(leader: string | null): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return { ...base, phase: 'in-game', name: 'Yang', party: { ...base.party, following: leader } };
}

let now: number;
let told: Array<[string, string]>;
let notices: string[];
let followed: Array<string | null>;
let waiting: string | null;
let updated: string[];
let refusal: PartyUpdateRefusal | null;
let port: PartyUpdate | null;
let ours: string[];

function make(with_: AutomationConfig = config()): LeaderUpdateWait {
  return new LeaderUpdateWait(
    with_,
    {
      partyUpdate: () => port,
      tell: (leader, build) => {
        told.push([leader, build]);
        return true;
      },
      runsThisClient: (who) => ours.includes(who),
      notice: (message) => notices.push(message)
    },
    () => now
  );
}

beforeEach(() => {
  now = 1_000_000;
  told = [];
  notices = [];
  followed = [];
  waiting = BUILD;
  updated = [];
  refusal = null;
  ours = ['Rayzor', 'Soul'];
  port = {
    following: (leader) => followed.push(leader),
    waiting: () => waiting,
    updateNow: (from) => {
      updated.push(from);
      return refusal;
    }
  };
});

describe('a follower holding an update for its leader', () => {
  it('tells the leader at once, and again only after the interval', () => {
    const wait = make();
    wait.onCharacter(yang('Rayzor'));
    expect(told).toEqual([['Rayzor', BUILD]]);
    expect(notices).toEqual([
      t('automation.remotes.updateAvailableTold', { leader: 'Rayzor', build: BUILD })
    ]);
    now += updateAvailableEveryMs - 1;
    wait.onCharacter(yang('Rayzor'));
    expect(told).toHaveLength(1);
    now += 1;
    wait.onCharacter(yang('Rayzor'));
    expect(told).toEqual([
      ['Rayzor', BUILD],
      ['Rayzor', BUILD]
    ]);
  });

  it('tells a new leader, or about a newer build, without waiting out the interval', () => {
    const wait = make();
    wait.onCharacter(yang('Rayzor'));
    wait.onCharacter(yang('Soul'));
    waiting = '0.15.1 5e6f7a8b';
    wait.onCharacter(yang('Soul'));
    expect(told).toEqual([
      ['Rayzor', BUILD],
      ['Soul', BUILD],
      ['Soul', '0.15.1 5e6f7a8b']
    ]);
  });

  it('says nothing with no update waiting, no leader, or automation off', () => {
    waiting = null;
    make().onCharacter(yang('Rayzor'));
    waiting = BUILD;
    make().onCharacter(yang(null));
    make(config({ enabled: false })).onCharacter(yang('Rayzor'));
    const remotesOff = config();
    make({ ...remotesOff, remotes: { ...remotesOff.remotes, enabled: false } }).onCharacter(
      yang('Rayzor')
    );
    // The positive control: the same follower with all of it on is told.
    make().onCharacter(yang('Rayzor'));
    expect(told).toEqual([['Rayzor', BUILD]]);
  });

  it('tells nothing to a leader whose client has not said it is this one, and says so once', () => {
    ours = [];
    const wait = make();
    wait.onCharacter(yang('Rayzor'));
    now += updateAvailableEveryMs;
    wait.onCharacter(yang('Rayzor'));
    expect(told).toEqual([]);
    expect(notices).toEqual([t('automation.remotes.updateAvailableUntold', { leader: 'Rayzor' })]);
    // The positive control: once Rayzor's @version names this client, he is told.
    ours = ['Rayzor'];
    wait.onCharacter(yang('Rayzor'));
    expect(told).toEqual([['Rayzor', BUILD]]);
  });

  it('hands the client whom it follows once per change, and nobody at reset', () => {
    const wait = make();
    wait.onCharacter(yang('Rayzor'));
    wait.onCharacter(yang('Rayzor'));
    wait.onCharacter(yang(null));
    wait.onCharacter(yang('Soul'));
    wait.reset();
    expect(followed).toEqual(['Rayzor', null, 'Soul', null]);
  });

  it('hands the leader over once the updater is built', () => {
    const built = port;
    port = null;
    const wait = make();
    wait.onCharacter(yang('Rayzor'));
    expect(told).toEqual([]);
    port = built;
    wait.onCharacter(yang('Rayzor'));
    expect(followed).toEqual(['Rayzor']);
  });
});

describe('@update', () => {
  it('restarts on the word of the leader followed', () => {
    make().leaderSaid('rayzor', yang('Rayzor'));
    expect(updated).toEqual(['rayzor']);
    expect(notices).toEqual([]);
  });

  it('is said and does nothing from anybody else', () => {
    make().leaderSaid('Soul', yang('Rayzor'));
    expect(updated).toEqual([]);
    expect(notices).toEqual([t('automation.remotes.updateNotLeader', { from: 'Soul' })]);
  });

  it('says why the client did not update', () => {
    refusal = { why: 'always-off' };
    make().leaderSaid('Rayzor', yang('Rayzor'));
    port = null;
    make().leaderSaid('Rayzor', yang('Rayzor'));
    expect(notices).toEqual([
      t('automation.remotes.updateRefusedAlwaysOff', { from: 'Rayzor' }),
      t('automation.remotes.updateRefusedNotUpdating', { from: 'Rayzor' })
    ]);
  });
});
