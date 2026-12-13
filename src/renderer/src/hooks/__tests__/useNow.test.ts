import { createElement, type MutableRefObject } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AGO_GRAIN_SECONDS } from '../../lib/players';
import { tuning } from '../../lib/tuning';
import { useAgoNow, useNow } from '../useNow';
import { mount } from './mount';

interface ProbeProps {
  ticking: boolean;
  ago: boolean;
  out: MutableRefObject<number | null>;
}

function Probe({ ticking, ago, out }: ProbeProps): null {
  const clock = useNow({ ticking });
  const agoClock = useAgoNow(ticking);
  out.current = ago ? agoClock : clock;
  return null;
}

describe('useNow', () => {
  const view = mount();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => {
    view.unmount();
    vi.useRealTimers();
  });

  const probe = (ticking: boolean, ago: boolean, out: ProbeProps['out']) =>
    view.render(createElement(Probe, { ticking, ago, out }));
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });

  // A card nothing pushes to still moves its ages: the Finds face's `found`
  // column read the clock only when a search redrew it.
  it('steps on clockTickMs with nothing else redrawing', () => {
    const out: ProbeProps['out'] = { current: null };
    probe(true, false, out);
    expect(out.current).toBe(1_000_000);
    advance(tuning().clockTickMs);
    expect(out.current).toBe(1_000_000 + tuning().clockTickMs);
  });

  it("steps an age at ago's grain and not between", () => {
    const out: ProbeProps['out'] = { current: null };
    probe(true, true, out);
    const step = AGO_GRAIN_SECONDS * 1000;
    advance(step - 1);
    expect(out.current).toBe(1_000_000);
    advance(1);
    expect(out.current).toBe(1_000_000 + step);
  });

  it('holds while not ticking, and reads the time again on starting', () => {
    const out: ProbeProps['out'] = { current: null };
    probe(false, false, out);
    advance(tuning().clockTickMs * 5);
    expect(out.current).toBe(1_000_000);
    probe(true, false, out);
    expect(out.current).toBe(1_000_000 + tuning().clockTickMs * 5);
  });
});
