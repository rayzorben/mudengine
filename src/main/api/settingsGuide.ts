/**
 * What each setting is, read off the options template for the control API:
 * the path, the shipped value and the paragraph written above it. The template
 * is the one place a setting is explained (`mudengine-config` › *Adding an
 * option is three edits*), so nothing here restates one.
 */
import { isMap, isScalar, parseDocument, type Document, type YAMLMap } from 'yaml';

export interface SettingGuide {
  /** `automation.health.restBelow`. */
  path: string;
  /** The shipped value; absent for a block, whose settings follow it. */
  default?: unknown;
  /** The template's paragraph above the key, or empty. */
  about: string;
}

/** A comment as prose: the `#` is gone already, and each line's leading space goes too. */
function prose(comment: string | null | undefined): string {
  return (comment ?? '')
    .split('\n')
    .map((line) => line.replace(/^ /, ''))
    .join('\n')
    .trim();
}

function walk(map: YAMLMap, lead: string, at: readonly string[], out: SettingGuide[]): void {
  map.items.forEach((pair, index) => {
    if (!isScalar(pair.key)) return;
    const path = [...at, String(pair.key.value)];
    // `yaml` puts the comment above a map's first key on the map itself.
    const about = prose(pair.key.commentBefore) || (index === 0 ? lead : '');
    if (isMap(pair.value)) {
      out.push({ path: path.join('.'), about });
      walk(pair.value, prose(pair.value.commentBefore), path, out);
    } else {
      const value: unknown = (pair.value as { toJSON?(): unknown } | null)?.toJSON?.() ?? null;
      out.push({ path: path.join('.'), default: value, about });
    }
  });
}

/** Every setting the template states at or under `under`, in the template's order. */
export function guideOf(template: string, under: string): SettingGuide[] {
  const document: Document = parseDocument(template);
  if (!isMap(document.contents)) return [];
  const out: SettingGuide[] = [];
  const lead = prose(document.commentBefore) || prose(document.contents.commentBefore);
  walk(document.contents, lead, [], out);
  if (under.length === 0) return out;
  return out.filter((entry) => entry.path === under || entry.path.startsWith(`${under}.`));
}
