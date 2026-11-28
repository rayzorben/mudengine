import { describe, expect, it } from 'vitest';

import { remoteHangUps } from '../remoteHangUps';

/* Todo 118: `@relog` dials back only after a hang-up that happened. */
describe('the hang-ups a remote asks for', () => {
  const ports = (hangsUp: boolean) => {
    const asked: Array<{ why: string; redials: boolean }> = [];
    const counts = { redials: 0 };
    const { hangUp, relog } = remoteHangUps(
      () => ({
        hangUpAsked: (why, redials = false) => {
          asked.push({ why, redials });
          return hangsUp;
        }
      }),
      { redial: () => void (counts.redials += 1) }
    );
    return {
      get redials() {
        return counts.redials;
      },
      asked,
      hangUp,
      relog
    };
  };

  it('dials back once the hang-up went', () => {
    const relogged = ports(true);
    expect(relogged.relog('Sirkilla sent @relog')).toBe(true);
    expect(relogged.asked).toEqual([{ why: 'Sirkilla sent @relog', redials: true }]);
    expect(relogged.redials).toBe(1);
  });

  it('dials nothing when the hang-up was refused', () => {
    const refused = ports(false);
    expect(refused.relog('Sirkilla sent @relog')).toBe(false);
    // The positive control is the case above: the same ask, hung up, dials once.
    expect(refused.asked).toEqual([{ why: 'Sirkilla sent @relog', redials: true }]);
    expect(refused.redials).toBe(0);
  });

  /* `@hangup` dials nothing, so its hang-up says the character stays off (`Safety.hangUpNow`). */
  it('asks for a hang-up that stays off on @hangup', () => {
    const hung = ports(true);
    expect(hung.hangUp('Sirkilla sent @hangup')).toBe(true);
    expect(hung.asked).toEqual([{ why: 'Sirkilla sent @hangup', redials: false }]);
    expect(hung.redials).toBe(0);
  });
});
