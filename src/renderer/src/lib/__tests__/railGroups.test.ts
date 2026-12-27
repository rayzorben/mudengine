import { describe, expect, it } from 'vitest';

import { RAIL_GROUP_HUES, railGroups } from '../railGroups';

const tabs = (...servers: string[]) => servers.map((server, at) => ({ id: at, server }));
const shape = (servers: string[]) =>
  railGroups(tabs(...servers)).map((group) => ({
    server: group.server,
    from: group.from,
    ids: group.members.map((tab) => tab.id),
    hue: group.hue
  }));

describe('railGroups', () => {
  it('groups neighbours on one BBS, a tab alone on its BBS included', () => {
    expect(
      shape(['Paradigm', 'Paradigm', 'Paradigm Game 1 PVE', 'Omniverse', 'MajorBBS', 'MajorBBS'])
    ).toEqual([
      { server: 'Paradigm', from: 0, ids: [0, 1], hue: 0 },
      { server: 'Paradigm Game 1 PVE', from: 2, ids: [2], hue: 1 },
      { server: 'Omniverse', from: 3, ids: [3], hue: 2 },
      { server: 'MajorBBS', from: 4, ids: [4, 5], hue: 3 }
    ]);
  });

  it('splits a BBS another stands between, and keeps its colour in both places', () => {
    const groups = shape(['MajorBBS', 'MajorBBS', 'Paradigm', 'Paradigm', 'MajorBBS', 'MajorBBS']);
    expect(groups.map((group) => group.ids)).toEqual([
      [0, 1],
      [2, 3],
      [4, 5]
    ]);
    expect(groups.map((group) => group.hue)).toEqual([0, 1, 0]);
  });

  it('never groups tabs with no BBS named', () => {
    expect(shape(['', '']).map((group) => group.ids)).toEqual([[0], [1]]);
    expect(shape(['', '']).map((group) => group.hue)).toEqual([null, null]);
  });

  it('cycles the colours past the last one', () => {
    const servers = ['a', 'a', 'b', 'b', 'c', 'c', 'd', 'd', 'e'];
    expect(shape(servers).map((group) => group.hue)).toEqual([0, 1, 2, 3, 4 % RAIL_GROUP_HUES]);
  });
});
