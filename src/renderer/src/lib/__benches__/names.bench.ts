/**
 * What a new window's name lists cost its thread, as it was and now.
 *
 *   npm run bench:ui
 *
 * A window with seven characters on one realm asked for `world:names` 35
 * times, about 122 KB an answer (`logs/web.log`, 2026-12-06), parsed each, and
 * folded every list it held into an index again on each arrival: 1+2+…+7
 * folds. It now asks once per realm and folds that list once. `as it was`
 * replays the old counts through the same code, since a list that is its own
 * object is folded on its own. The window's frames and long tasks are
 * `npm run profile:ui -- --characters=7`.
 */
import { bench, describe } from 'vitest';

import type { WorldNames } from '@shared/world';

import { NameIndex } from '../names';

const CHARACTERS = 7;
const ANSWER_KB = 122;
/** 1+2+…+n: every list held, folded again as each answer arrived. */
const FOLDS_BEFORE = (CHARACTERS * (CHARACTERS + 1)) / 2;

/** A realm's list of about `kb` KB as JSON: three-word names, as rooms and items are. */
function realmNames(kb: number): WorldNames {
  const words = ['silver', 'street', 'crimson', 'cave', 'guild', 'hall', 'rusty', 'giant', 'dark'];
  const name = (i: number): string =>
    `${words[i % 9]} ${words[Math.floor(i / 9) % 9]} ${words[Math.floor(i / 81) % 9]}${i}`;
  const names: WorldNames = {
    items: [],
    mobs: [],
    spells: [],
    races: ['human'],
    classes: ['warrior'],
    rooms: []
  };
  for (let i = 0; JSON.stringify(names).length < kb * 1024; i += 400) {
    for (let j = i; j < i + 400; j += 1) {
      (j % 4 === 0 ? names.items : j % 4 === 1 ? names.mobs : names.rooms).push(name(j));
    }
  }
  return names;
}

const answer = JSON.stringify(realmNames(ANSWER_KB));
const list = JSON.parse(answer) as WorldNames;

describe(`seven characters on one realm, a names answer of ${ANSWER_KB} KB`, () => {
  bench(`parse the answers, as it was (${FOLDS_BEFORE} answers)`, () => {
    for (let i = 0; i < FOLDS_BEFORE; i += 1) JSON.parse(answer);
  });

  bench('parse the answer, now (1 answer)', () => {
    JSON.parse(answer);
  });

  bench(`fold the lists into indexes, as it was (${FOLDS_BEFORE} folds)`, () => {
    // A copy is a list of its own, so each is folded as each answer was.
    for (let i = 0; i < FOLDS_BEFORE; i += 1) new NameIndex({ ...list });
  });

  bench(`fold the list into indexes, now (1 fold, ${CHARACTERS} indexes)`, () => {
    const one = { ...list };
    for (let i = 0; i < CHARACTERS; i += 1) new NameIndex(one);
  });
});
