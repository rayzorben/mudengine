import { describe, expect, it } from 'vitest';

import { sampleFacts } from '../RewriteEditor';
import { t } from '../../lib/i18n';
import { figureTags, repeatTag } from '../../lib/templateTags';
import { ENTITY_SPECS, REWRITE_ENTITIES, renderRewrite } from '@shared/rewrites';

describe('every figure the completion offers', () => {
  /*
   * Drawn alone and in each of the entity's loops, both spellings: `{for
   * item in items}` binds the row under its name and bare, `{for items}` bare
   * only. A tag that none of them draws comes back as typed.
   */
  it.each(REWRITE_ENTITIES)('is drawn as a figure in the %s preview', (entity) => {
    const lists = ENTITY_SPECS[entity].fields.filter((field) => field.kind === 'list');
    const facts = sampleFacts(entity, null);
    const drawn = (template: string): string =>
      renderRewrite({ entity, template }, facts, { hp: [], mana: [] }, t)
        .map((line) => line.segments.map((segment) => segment.text).join(''))
        .join('\n');
    const typed = figureTags(entity).filter((tag) =>
      [
        tag,
        ...lists.flatMap((list) => [
          `${repeatTag(list)}${tag}{/for}`,
          `{for ${list.key}}${tag}{/for}`
        ])
      ].every((template) => drawn(template).includes(tag))
    );
    expect(typed).toEqual([]);
  });
});
