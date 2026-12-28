import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { PictureBadge } from '../CharacterBadge';
import { SideTabFace, SideTabText } from '../SideTab';
import { mount } from '../../hooks/__tests__/mount';
import { t } from '../../lib/i18n';
import type { SideTabCharacter } from '../../lib/sideCharacter';
import type { TabMark } from '../../lib/tabMark';
import { RAIL_GROUP_HUES } from '../../lib/railGroups';
import { NO_PORTRAIT } from '@shared/portrait';

/*
 * A character's tab down a side (Ray, 2026-12-27): its level, race and class
 * beside the picture, and nothing drawn for a figure the game has not said.
 */
const probe = mount();
afterEach(() => probe.unmount());

const cretin: SideTabCharacter = {
  name: 'Cretin',
  level: 41,
  waiting: null,
  race: 'Elf',
  className: 'Mage'
};
const textOf = (className: string): string[] =>
  probe
    .root()
    .findAll((node) => node.props['className'] === className)
    .map((node) => node.children.filter((child) => typeof child === 'string').join(''));
const count = (className: string): number =>
  probe.root().findAll((node) => node.props['className'] === className).length;
const face = (character: SideTabCharacter): void =>
  probe.render(createElement(SideTabFace, { character, children: null }));
const row = (character: SideTabCharacter, marks: TabMark[], room: string | null): void =>
  probe.render(createElement(SideTabText, { character, marks, room, keys: null }));

describe('the picture cell of a side tab', () => {
  it('has the level, and both levels once there is one to train to', () => {
    face(cretin);
    expect(textOf('level-tag')).toEqual(['41']);
    face({ ...cretin, waiting: 43 });
    expect(textOf('level-tag')).toEqual(['41']);
    expect(textOf('level-next')).toEqual(['43']);
  });

  it('has no level tag while the level is unknown', () => {
    face({ ...cretin, level: null });
    expect(count('level-tag')).toBe(0);
    expect(textOf('column-name')).toEqual(['Cretin']);
  });
});

describe('the row of a side tab', () => {
  it('says the level, race and class, and a dash for a level not read', () => {
    row(cretin, [], null);
    expect(textOf('side-level')).toEqual(['41']);
    expect(textOf('side-kind')).toEqual(['Elf Mage']);
    row({ ...cretin, level: null, race: null }, [], null);
    expect(textOf('side-level')).toEqual(['—']);
    expect(textOf('side-kind')).toEqual(['Mage']);
  });

  it('shows the room only while the character is doing nothing, beside an alert too', () => {
    row(cretin, [], 'Jagged Cavern');
    expect(textOf('where')).toEqual(['Jagged Cavern']);
    const alerts = t('tabs.tab.alertPlural', { count: 4 });
    row(cretin, [{ level: 'critical', label: alerts, kind: 'alert', count: 4 }], 'Jagged Cavern');
    expect(textOf('where')).toEqual(['Jagged Cavern']);
    const mark = probe.root().find((node) => node.props['className'] === 'mark');
    expect(mark.props['aria-label']).toBe(alerts);
    expect(textOf('mark-word')).toEqual(['4']);
    row(cretin, [{ level: 'info', label: 'fighting', kind: 'fighting' }], 'Jagged Cavern');
    expect(count('where')).toBe(0);
  });
});

describe('a portrait cropped to the head', () => {
  const figureOf = (picture: string, race: string): unknown => {
    probe.render(
      createElement(PictureBadge, {
        portrait: { ...NO_PORTRAIT, picture },
        name: 'Yin',
        race,
        className: 'Ranger'
      })
    );
    return probe.root().find((node) => node.props['className'] === 'char-badge').props[
      'data-figure'
    ];
  };

  it('looks lower for a short race, in a film still only', () => {
    expect(figureOf('/drawn/0a.webp', 'Halfling')).toBe('short');
    expect(figureOf('data:image/webp;base64,AA==', 'Gnome')).toBe('short');
    expect(figureOf('/drawn/0a.webp', 'Kang')).toBeUndefined();
    expect(figureOf('data:image/png;base64,AA==', 'Halfling')).toBeUndefined();
  });
});

describe('the rail group colours', () => {
  it('has a token for every hue handed out', () => {
    const tokens = fs.readFileSync(
      path.resolve(__dirname, '..', '..', 'styles', 'tokens.css'),
      'utf8'
    );
    const named = [...tokens.matchAll(/--rail-group-(\d+):/g)].map((match) => Number(match[1]));
    expect(named).toEqual(Array.from({ length: RAIL_GROUP_HUES }, (_, at) => at));
  });
});
