/**
 * A pure function's last few answers, each kept by the parts it was asked
 * with, compared by identity. The character state is built by immutable
 * transforms, so a field no line moved is the same object on the next state:
 * a figure read from the inventory and the buffs is computed again only when
 * one of them moved, not on every status line (2026-11-04, the per-line
 * profile on the hosted client). Kept `size` deep so the characters a client
 * runs side by side do not push each other's answers out; read at each new
 * answer where it is a function (a tuning number).
 */
export function keptByParts<Parts extends readonly unknown[], Answer>(
  size: number | (() => number),
  compute: (...parts: Parts) => Answer
): (...parts: Parts) => Answer {
  const kept: Array<{ parts: Parts; answer: Answer }> = [];
  return (...parts: Parts): Answer => {
    const at = kept.findIndex((entry) => entry.parts.every((part, index) => part === parts[index]));
    if (at !== -1) {
      const entry = kept[at]!;
      // The newest at the front, so the next miss drops the one least recently asked.
      if (at > 0) kept.unshift(...kept.splice(at, 1));
      return entry.answer;
    }
    const answer = compute(...parts);
    kept.unshift({ parts, answer });
    const most = typeof size === 'number' ? size : size();
    while (kept.length > most) kept.pop();
    return answer;
  };
}

/**
 * `keptByParts` for a function of some fields of one value: asked with the
 * value and whatever else it reads, kept by those fields and the rest.
 * `fields` names every field of the type `compute` takes, and `compute` is
 * handed those alone, so what it reads of the value is what its answer is
 * kept by.
 */
export function keptByFields<Read extends object, Rest extends readonly unknown[], Answer>(
  size: number,
  fields: { readonly [Field in keyof Read]-?: true },
  compute: (state: Read, ...rest: Rest) => Answer
): (state: Read, ...rest: Rest) => Answer {
  const names = Object.keys(fields) as Array<keyof Read>;
  const kept = keptByParts(size, (...parts: unknown[]): Answer => {
    const state = Object.fromEntries(names.map((name, index) => [name, parts[index]])) as Read;
    return compute(state, ...(parts.slice(names.length) as unknown as Rest));
  });
  return (state, ...rest) => kept(...names.map((name) => state[name]), ...rest);
}

/**
 * A pure function of one text, its answer kept for each text asked: a name is
 * put in the form it is compared by (`bareName`, `mobKey`) for every item of
 * the pack and every name in the room on each update, and the spellings are
 * a realm's items, monsters and players; a line the server printed is tried
 * against the rule table, and nearly every line has been printed before
 * (`Classifier`). Emptied whole at `size`, which is set well past them, and
 * is read at each new text where it is a function (a tuning number). Every
 * asker is handed the one answer. An answer of `undefined` is worked out
 * again each time.
 */
export function keptByText<Answer = string>(
  size: number | (() => number),
  compute: (text: string) => Answer
): (text: string) => Answer {
  const kept = new Map<string, Answer>();
  return (text) => {
    const held = kept.get(text);
    if (held !== undefined) return held;
    const answer = compute(text);
    if (kept.size >= (typeof size === 'number' ? size : size())) kept.clear();
    kept.set(text, answer);
    return answer;
  };
}

/**
 * The most spellings `keptByText` keeps for a name's form: a realm lists
 * 2,342 items and 1,514 monsters (Paradigm, format 92), a listing adds a slot
 * to some, and the players seen in a session are some hundreds.
 */
export const SPELLINGS_KEPT = 16_384;

/**
 * `next`, or `was` itself where every field of the two is the same. A part of
 * the state a line states again with nothing moved stays the object it was,
 * which is what `keptByParts` keeps an answer by: the statline restated the
 * vitals, the sheet and the purse on every prompt, 97 to 99% of them unmoved
 * (Festus, 2026-12-14, 20,907 states).
 */
export function unmoved<Part extends object>(was: Part, next: Part): Part {
  if (was === next) return was;
  const before = was as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  for (const key in after) if (after[key] !== before[key]) return next;
  for (const key in before) if (!(key in after)) return next;
  return was;
}
