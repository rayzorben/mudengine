import { describe, expect, it } from 'vitest';

import { describeCardChange } from '../cards';

describe('a card settings change, as the activity log writes it', () => {
  it('writes each field with its value, and a field put back as default', () => {
    expect(describeCardChange({ fontFamily: ['Menlo'], fontSize: 14 })).toBe(
      'fontFamily=["Menlo"] fontSize=14'
    );
    expect(describeCardChange({ fontSize: undefined })).toBe('fontSize=default');
  });
});
