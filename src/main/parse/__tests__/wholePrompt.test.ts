import { describe, expect, it } from 'vitest';

import { isWholePrompt } from '../patterns';

describe('isWholePrompt', () => {
  it('is finished at the colon, or at the state a MajorMUD realm writes after it', () => {
    expect(isWholePrompt('[HP=34/MA=12]:')).toBe(true);
    // omniversebbs.com, Yang, 2026-12-20.
    expect(isWholePrompt('[HP=305/KAI=1]: (Resting) ')).toBe(true);
    expect(isWholePrompt('[HP=305/KAI=1]:(Meditating)')).toBe(true);
    // The bearfather BBS writes its state inside the bracket.
    expect(isWholePrompt('[HP=40/40,MA=7/8,Exp=0,Need=2500,$=0,S= (Resting) ]:')).toBe(true);
  });

  it('is not finished before its colon, or once anything follows it', () => {
    expect(isWholePrompt('[HP=34/MA=12]')).toBe(false);
    expect(isWholePrompt('[HP=305/KAI=1] (Resting)')).toBe(false);
    expect(isWholePrompt('[HP=305/KAI=1]: (Rest')).toBe(false);
    expect(isWholePrompt('[HP=305/KAI=1]: (Resting) g')).toBe(false);
    expect(isWholePrompt('[HP=34/MA=12]:n')).toBe(false);
  });
});
