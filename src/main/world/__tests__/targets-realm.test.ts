import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { castsOnOthers, castsOnSelf, spellTargeting } from '../../../shared/spellcraft';
import { WorldGraph } from '../WorldGraph';

/**
 * `Spells.Targets` 0 on the realms that ship, read through the Catalogue
 * (GitHub #17). `annointed hands` is the server's `User`, another player only:
 * a bare `anno` is refused with `You must specify a target for that spell!`.
 * The zero was dropped at conversion and again at load, so the heal picker
 * offered it for the caster. Skips where a file is absent, like every
 * realm-backed test here.
 */
for (const world of ['majormud', 'paradigm']) {
  const file = path.resolve(`resources/world/${world}.jsonl.gz`);
  const available = fs.existsSync(file);
  const graph = available ? WorldGraph.load(file) : null;

  describe.skipIf(!available)(`a spell cast on another player only, on ${world}`, () => {
    it('loads annointed hands with its zero, kept out of the self field', () => {
      const anno = graph!.spellNamed('annointed hands');
      expect(anno, 'the shipped realm should name annointed hands').not.toBeNull();
      expect(anno!.targets).toBe(0);
      const aim = spellTargeting(anno!.targets);
      expect(aim).toBe('player');
      expect(castsOnSelf(aim)).toBe(false);
      expect(castsOnOthers(aim)).toBe(true);
    });

    /* The positive control: a heal for self or another still loads as such. */
    it('loads minor healing as self or another', () => {
      const minor = graph!.spellNamed('minor healing');
      expect(minor!.targets).toBe(2);
      expect(castsOnSelf(spellTargeting(minor!.targets))).toBe(true);
    });
  });
}
