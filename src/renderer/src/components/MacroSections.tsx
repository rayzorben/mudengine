/**
 * A character's own aliases (under Talk) and keys (under Macros, todo 134),
 * each added to Global's. A key and an alias may call each other, so each half
 * finds the loops across both lists, and through what it inherits, to say on
 * its rows.
 */
import AliasFields from './AliasFields';
import KeyFields from './KeyFields';

import { useLoopingMacros } from '../hooks/useLoopingMacros';
import type { CharacterFields } from '../lib/characterForm';
import type { StatedPair } from '@shared/pairs';

export interface MacroSectionsProps {
  form: Pick<CharacterFields, 'aliases' | 'keys' | 'macroBase'>;
  patch(change: { aliases: StatedPair[] } | { keys: StatedPair[] }): void;
}

export function CharacterAliases({ form, patch }: MacroSectionsProps) {
  const looping = useLoopingMacros(form.keys, form.aliases, form.macroBase);
  return (
    <AliasFields
      aliases={form.aliases}
      character
      looping={looping}
      onChange={(next) => patch({ aliases: next })}
    />
  );
}

export function CharacterKeys({ form, patch }: MacroSectionsProps) {
  const looping = useLoopingMacros(form.keys, form.aliases, form.macroBase);
  return (
    <KeyFields
      character
      keys={form.keys}
      looping={looping}
      onChange={(next) => patch({ keys: next })}
    />
  );
}
