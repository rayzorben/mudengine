import { Fragment } from 'react';

import { t } from '../lib/i18n';
import {
  readEffects,
  type AbilityTable,
  type EffectWord,
  type ReferredNames
} from '@shared/abilities';
import type { RealmFamily } from '@shared/character';

/** What `EffectRows` needs besides the pairs to name the rows a value points at. */
export interface EffectNames {
  /** The realm's class table, for `ClassOk`. See `WorldLookup.classNames`. */
  classNames: Record<number, string>;
  /** The realm's race table, for an item's `races`. See `WorldLookup.raceNames`. */
  raceNames: Record<number, string>;
  /** The spells, monsters and items the effects point at. See `WorldLookup.referred`. */
  referred: ReferredNames;
  /** Open the realm's answer about a name beside what was clicked. Null leaves names as text. */
  onName: ((name: string, anchor: HTMLElement) => void) | null;
}

/** One effect's values, with a named row drawn as a way into that row. */
function EffectWords({
  words,
  onName
}: {
  words: readonly EffectWord[];
  onName: EffectNames['onName'];
}) {
  return (
    <>
      {words.map((word, index) => (
        <Fragment key={`${word.text}-${index}`}>
          {index > 0 && ', '}
          {word.row !== null && onName !== null ? (
            <button
              className="lookup"
              onClick={(event) => onName(word.text, event.currentTarget)}
              type="button"
            >
              {word.text}
            </button>
          ) : (
            word.text
          )}
        </Fragment>
      ))}
    </>
  );
}

export interface EffectListProps {
  /**
   * The realm's own `[id, value]` pairs, from whichever table this is.
   *
   * The pairs rather than the item they came off, because since format 14 all
   * five tables carry them and this one component draws every one — a monster's
   * resistances, a spell's effect, what a race and a class grant. It took an
   * item until 2026-08-31, which is the only reason those four showed nothing.
   */
  pairs: Array<[number, number]>;
  /**
   * Which of the realm's five tables the pairs came off.
   *
   * Not decoration: the realm reuses an id across tables without always
   * keeping one convention for it, so `GoodOnly 0` is a good-only *spell* and
   * a magnitude on an *item*. See `abilityShape`.
   */
  table: AbilityTable;
  realm: RealmFamily | null;
  names: EffectNames;
  /**
   * This row's own table states the magnitude in columns of its own, so a
   * zero here is *not* the number.
   *
   * Only a spell sets it, and only when the spell states a power, a cap or a
   * growth. On such a row `M.R. 0` is the realm putting the ten in `MaxBase`,
   * and the effect reads as *what* the spell affects with the amount stated
   * once, in the spell's own rows — the reading the damage family already had
   * hard-coded as `grant`, applied from the data rather than from a list of
   * ids. A spell that states no magnitude of its own keeps its zero, because
   * there the zero is all the realm said.
   */
  magnitudeElsewhere?: boolean;
}

/**
 * The effects themselves, as words in a line: what `EffectRows` puts under its
 * label, and what a monster's cast says it does. Null where nothing is stated.
 */
export function EffectList({
  pairs,
  table,
  realm,
  names,
  magnitudeElsewhere = false
}: EffectListProps) {
  if (pairs.length === 0) return null;
  /*
   * The reading itself is `readEffects` (`src/shared/abilities.ts`): which ids
   * are the server talking to itself, which values are claims and which are
   * silence, which end of a disagreement to believe, and the words each shape
   * is drawn in. It moved there when the console's own rewrites wanted the
   * same answer for an item in the pack (todo 14) — a second transcription
   * would be a second set of judgements about the realm's weakest-sourced
   * table. This component draws what it says and decides nothing.
   */
  const { shown, quiet } = readEffects(
    pairs,
    {
      table,
      family: realm === 'greatermud' ? 'greatermud' : 'other',
      classNames: names.classNames,
      referred: names.referred,
      magnitudeElsewhere
    },
    t
  );
  if (shown.length === 0 && quiet === 0) return null;

  return (
    <>
      {shown.map((effect, index) => (
        <span key={`${effect.id}-${index}`}>
          {effect.label}
          {effect.words.length > 0 && (
            <span className="price">
              {' '}
              <EffectWords onName={names.onName} words={effect.words} />
            </span>
          )}
          {index < shown.length - 1 && ', '}
        </span>
      ))}
      {/*
        The rest, counted rather than named. An id the enum knows but whose
        value nothing here understands is a fact the client half has. Listing
        it under this heading would imply it was read, and leaving it out
        would say the item has only the effects that could be decoded.
      */}
      {quiet > 0 && (
        <span className="quiet">
          {shown.length > 0 && ' '}
          {quiet === 1
            ? t('cards.reference.item.effectsMore.one')
            : t('cards.reference.item.effectsMore.many', { count: quiet })}
        </span>
      )}
    </>
  );
}

/**
 * What an item *does*, from `Items.Abil-n` / `AbilVal-n` — realm format 12.
 *
 * The realm's whole effect system, and the client decoded none of it until
 * 2026-08-31: a ring that grants +10 strength, a weapon that casts a spell on
 * hit, a helm that cannot be taken off. The pairs are carried on disk as the
 * realm's own numbers and named here, at the point of display, because the
 * naming comes from another client's reverse-engineering and may be corrected
 * — see `src/shared/abilities.ts` for why that provenance is stated out loud.
 *
 * **Only the ones whose number means something are drawn.** The enum names 235
 * ids; `ABILITY_SHAPE` covers the hundred-odd a player acts on, and the rest
 * are counted rather than listed. Of the ids the shipped realm actually puts
 * on an item, exactly two are left uncovered — see the note at the foot of
 * `ABILITY_SHAPE` for why naming them would be a worse answer than counting
 * them. Listing all of them would be the table dump
 * `ItemKind` already exists to prevent — and naming an id whose *value* nothing
 * here understands would put a number under a heading that looks like the
 * realm's own vocabulary.
 */
export default function EffectRows(props: EffectListProps) {
  const list = EffectList(props);
  if (list === null) return null;
  return (
    <>
      <dt>{t('cards.reference.item.effectsLabel')}</dt>
      <dd className="effects">{list}</dd>
    </>
  );
}
