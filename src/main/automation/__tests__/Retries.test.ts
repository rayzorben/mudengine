import { describe, expect, it } from 'vitest';

import { Retries } from '../Retries';

describe('failed attempts and the tries left', () => {
  it('tries again up to the most it is given, then gives up', () => {
    const retries = new Retries(2);
    expect(retries.failed).toBe(0);
    expect(retries.fail()).toBe('again');
    expect(retries.fail()).toBe('again');
    expect(retries.fail()).toBe('spent');
    expect(retries.failed).toBe(3);
  });

  it('gives up on the first failure when it is given none', () => {
    expect(new Retries(0).fail()).toBe('spent');
  });
});
