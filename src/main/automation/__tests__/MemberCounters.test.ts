import { describe, expect, it } from 'vitest';

import { MemberCounters } from '../MemberCounters';
import { parseRemoteReply } from '../../../shared/remotes';

const following = (): MemberCounters => {
  const counters = new MemberCounters(
    (who) => who === 'Rand',
    () => 5
  );
  counters.follow(134, ['Brakkle']);
  return counters;
};
const heard = (counters: MemberCounters, who: string, words: string): boolean =>
  counters.heard(who, parseRemoteReply(words)!);

describe('the counters party members state', () => {
  it('reads the followed quest from a followed member, as Brakkle answered it', () => {
    const counters = following();
    const words = '{DaoLordQuest(134) - 2 (ask guard sergeant saracen) -> 3 (ask Meia tolgard)}';
    expect(heard(counters, 'Brakkle', words)).toBe(true);
    expect(counters.counterOf('brakkle')).toEqual({ rank: 2, refused: false, at: 5 });
  });

  it('leaves another quest and another player alone', () => {
    const counters = following();
    expect(heard(counters, 'Brakkle', '{ok: abil 126 3 -> 3}')).toBe(false);
    expect(heard(counters, 'Soul', '{ok: abil 134 2 -> 3}')).toBe(false);
    expect(counters.counterOf('Brakkle')).toBeUndefined();
  });

  it('takes a refusal only while @abil is out to them', () => {
    const counters = following();
    const refusal = '{command invalid or not allowed}';
    expect(heard(counters, 'Brakkle', refusal)).toBe(false);
    counters.noteAsked('Brakkle');
    expect(heard(counters, 'Brakkle', refusal)).toBe(true);
    expect(counters.counterOf('Brakkle')?.refused).toBe(true);
  });

  it('knows who runs another client', () => {
    expect(following().canAnswer('Rand')).toBe(false);
    expect(following().canAnswer('Brakkle')).toBe(true);
  });
});
