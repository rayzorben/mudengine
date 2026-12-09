import { describe, expect, it } from 'vitest';

import { LAYOUT_FILE_KIND } from '@shared/cardLayoutFile';

import {
  arrangementOf,
  LAYOUT_NAME_MAX,
  layoutFileText,
  layoutKey,
  layoutName,
  savedOf,
  shownLayout,
  thumbnailOf,
  withLayout,
  withoutLayout,
  writtenLayoutFile,
  type NamedLayout
} from '../../lib/cardLayouts';
import { CARDS, settingsChanges, type CardArrangement, type CardLayout } from '../../lib/cards';
import { preferredSize } from '../../lib/railCards';
import { normalizeLayout } from '../useCardLayout';
import { namedLayoutOf } from '../useNamedLayouts';

/** A theme and a font on the map, as the gear sets them. */
const SET: CardLayout['settings'] = {
  map: { theme: { dark: 'dark' }, fontFamily: ['Menlo'], fontSize: 14 }
};

/** The shipped layout with the map taken off the rail into a float and Vitals sized. */
function arranged(): CardArrangement {
  const shipped = normalizeLayout({});
  return arrangementOf(
    normalizeLayout({
      ...shipped,
      rail: shipped.rail.filter((id) => id !== 'map'),
      floats: [...shipped.floats, { id: 'map', x: 0.1, y: 0.2, w: 0.3, h: 0.4, solidity: 0.5 }],
      sizes: { vitals: { w: 20, h: 9 } }
    })
  );
}

/** The same value with every object's keys in the opposite order. */
function reversed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversed);
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value).reverse();
  return Object.fromEntries(entries.map(([key, field]) => [key, reversed(field)]));
}

describe('a layout name', () => {
  it('is what was typed, trimmed, with runs of space made one', () => {
    expect(layoutName('  Hunting   the  orcs ')).toBe('Hunting the orcs');
  });

  it('is cut to the longest kept', () => {
    expect(layoutName('x'.repeat(LAYOUT_NAME_MAX + 9))).toHaveLength(LAYOUT_NAME_MAX);
  });

  it('is nothing for blank text', () => {
    expect(layoutName('   ')).toBeNull();
  });
});

describe('which saved layout the cards stand in', () => {
  it('is the one with every card in the same place, whatever order its keys were written in', () => {
    const layout = arranged();
    const reordered = reversed(layout) as CardArrangement;
    expect(layoutKey(reordered)).toBe(layoutKey(layout));
    expect(shownLayout([{ name: 'Hunting', layout }], normalizeLayout(layout))).toBe('Hunting');
  });

  it('is none once a card has moved', () => {
    const layout = arranged();
    const moved = normalizeLayout({ ...layout, sizes: { vitals: { w: 20, h: 10 } } });
    expect(shownLayout([{ name: 'Hunting', layout }], moved)).toBeNull();
  });

  it('is the one set the same on every card, and none once a card is set otherwise', () => {
    const layout = savedOf(normalizeLayout({ ...arranged(), settings: SET }));
    expect(shownLayout([{ name: 'Hunting', layout }], normalizeLayout(layout))).toBe('Hunting');
    const larger = normalizeLayout({ ...layout, settings: { map: { ...SET.map, fontSize: 16 } } });
    expect(shownLayout([{ name: 'Hunting', layout }], larger)).toBeNull();
    expect(shownLayout([{ name: 'Hunting', layout }], normalizeLayout(arranged()))).toBeNull();
  });

  it('is one that keeps no settings wherever the cards are where it has them', () => {
    const layout = arranged();
    const put = normalizeLayout({ ...layout, settings: SET });
    expect(put.settings).toEqual(SET);
    expect(shownLayout([{ name: 'Hunting', layout }], put)).toBe('Hunting');
  });
});

describe('what putting a layout on changes on each card', () => {
  it('is each field that differs, and a field no longer set as undefined', () => {
    expect(
      settingsChanges(
        { map: { fontSize: 14, autoHide: true }, vitals: { fontSize: 12 } },
        { map: { fontSize: 16, autoHide: true }, conversation: { talkStamps: false } }
      )
    ).toEqual([
      ['map', { fontSize: 16 }],
      ['vitals', { fontSize: undefined }],
      ['conversation', { talkStamps: false }]
    ]);
  });

  it('is nothing between two layouts set the same', () => {
    expect(settingsChanges(SET, normalizeLayout({ settings: SET }).settings)).toEqual([]);
  });
});

describe('the saved list', () => {
  const a: NamedLayout = { name: 'A', layout: arranged() };
  const b: NamedLayout = { name: 'B', layout: arrangementOf(normalizeLayout({})) };

  it('replaces a layout saved under the same name where it stands', () => {
    const replaced = { ...a, layout: b.layout };
    expect(withLayout([a, b], replaced)).toEqual([replaced, b]);
  });

  it('adds a new name at the end, and drops one by name', () => {
    expect(withLayout([a], b)).toEqual([a, b]);
    expect(withoutLayout([a, b], 'A')).toEqual([b]);
  });
});

describe('a saved layout drawn small', () => {
  const base = arrangementOf(normalizeLayout({}));
  const layout: CardArrangement = {
    ...base,
    rail: ['vitals', 'map', 'combat'],
    columns: 20,
    spots: { vitals: { x: 0, y: 0 }, map: { x: 10, y: 0 } },
    sizes: { vitals: { w: 10, h: 4 }, map: { w: 10, h: 8 } }
  };

  it('draws each placed card as fractions of the rail, the tallest reaching the foot', () => {
    expect(thumbnailOf(layout).cards).toEqual([
      { id: 'vitals', x: 0, y: 0, w: 0.5, h: 0.5 },
      { id: 'map', x: 0.5, y: 0, w: 0.5, h: 1 }
    ]);
  });

  it('leaves out a card with no spot, and draws one with no size at the size it is preferred at', () => {
    const unsized = thumbnailOf({ ...layout, sizes: { map: { w: 10, h: 8 } } }).cards;
    expect(unsized.map((card) => card.id)).toEqual(['vitals', 'map']);
    expect(unsized[0]!.w).toBe(preferredSize('vitals', 20).w / 20);
  });
});

describe('a card layout file', () => {
  it('reads back as the layout written', () => {
    const entry: NamedLayout = { name: 'Hunting', layout: arranged() };
    const written = writtenLayoutFile(layoutFileText(entry));
    expect(written).not.toBeNull();
    expect(namedLayoutOf(written)).toEqual(entry);
  });

  it('reads back with what is set on each card', () => {
    const entry: NamedLayout = {
      name: 'Hunting',
      layout: savedOf(normalizeLayout({ ...arranged(), settings: SET }))
    };
    const read = namedLayoutOf(writtenLayoutFile(layoutFileText(entry)));
    expect(read).toEqual(entry);
    expect(read?.layout.settings).toEqual(SET);
  });

  it('keeps no settings when it was written with none, and drops a setting that does not read', () => {
    const file = (layout: object): string =>
      JSON.stringify({ kind: LAYOUT_FILE_KIND, name: 'Old', layout });
    expect(namedLayoutOf(writtenLayoutFile(file({ rail: ['map'] })))?.layout.settings).toBe(
      undefined
    );
    const read = namedLayoutOf(
      writtenLayoutFile(file({ settings: { map: { fontSize: 'big', autoHide: true }, nope: {} } }))
    );
    expect(read?.layout.settings).toEqual({ map: { autoHide: true } });
  });

  it('is refused when it is not JSON, not a layout, or has no name', () => {
    expect(writtenLayoutFile('{')).toBeNull();
    expect(writtenLayoutFile(JSON.stringify({ name: 'x', layout: {} }))).toBeNull();
    expect(writtenLayoutFile(JSON.stringify({ kind: LAYOUT_FILE_KIND, layout: {} }))).toBeNull();
    expect(
      writtenLayoutFile(JSON.stringify({ kind: LAYOUT_FILE_KIND, name: ' ', layout: {} }))
    ).toBeNull();
  });

  it('drops a card this build does not have and puts every card it has somewhere', () => {
    const text = JSON.stringify({
      kind: LAYOUT_FILE_KIND,
      name: 'Old',
      layout: { rail: ['map', 'no-such-card'], away: 'not a list' }
    });
    const read = namedLayoutOf(writtenLayoutFile(text));
    expect(read?.layout.rail[0]).toBe('map');
    const seen = [
      ...(read?.layout.rail ?? []),
      ...(read?.layout.above ?? []),
      ...(read?.layout.below ?? []),
      ...(read?.layout.floats.map((float) => float.id) ?? []),
      ...(read?.layout.away ?? [])
    ];
    expect([...seen].sort()).toEqual(CARDS.map((card) => card.id).sort());
  });
});
