import { describe, expect, it } from 'vitest';

import { Pulse } from '../web/pulse';

describe("a tab's pulse", () => {
  it('pings a new socket, and one that said something since its ping', () => {
    const pulse = new Pulse();
    expect(pulse.judge({ sent: 0, left: 0 })).toBe('ping');
    pulse.pinged({ sent: 2, left: 2 });
    pulse.hear();
    expect(pulse.judge({ sent: 2, left: 2 })).toBe('ping');
  });

  it('calls a tab silent a sweep after a ping that left at once', () => {
    const pulse = new Pulse();
    pulse.pinged({ sent: 2, left: 2 });
    expect(pulse.judge({ sent: 2, left: 2 })).toBe('silent');
  });

  it('waits while what is ahead of the ping drains, then one sweep more', () => {
    const pulse = new Pulse();
    pulse.pinged({ sent: 1000, left: 100 });
    expect(pulse.judge({ sent: 1000, left: 400 })).toBe('wait');
    expect(pulse.judge({ sent: 1500, left: 900 })).toBe('wait');
    // The ping has left main since the last sweep: it has not had a whole one yet.
    expect(pulse.judge({ sent: 1500, left: 1200 })).toBe('wait');
    expect(pulse.judge({ sent: 1500, left: 1500 })).toBe('silent');
  });

  it('calls a tab stalled when nothing ahead of its ping left in a whole sweep', () => {
    const pulse = new Pulse();
    pulse.pinged({ sent: 1000, left: 100 });
    expect(pulse.judge({ sent: 1000, left: 400 })).toBe('wait');
    expect(pulse.judge({ sent: 2000, left: 400 })).toBe('stalled');
  });
});
