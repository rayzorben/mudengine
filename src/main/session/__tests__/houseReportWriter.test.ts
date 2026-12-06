import { describe, expect, it } from 'vitest';

import { houseReportWriter } from '../houseReportWriter';
import { planHouseSort } from '../houseSortPlan';
import { NO_HOUSE_REPORT, type HouseReportSink } from '../../../shared/belongings';
import type { HouseReport } from '../../../shared/houseReport';
import { WorldGraph } from '../../world/WorldGraph';

const shipped = WorldGraph.load('resources/world/paradigm.jsonl.gz');

/** A record that keeps what it is handed. */
function recording(): HouseReportSink & { report: HouseReport | null } {
  const kept: HouseReportSink & { report: HouseReport | null } = {
    ...NO_HOUSE_REPORT,
    report: null,
    recallHouseReport: () => kept.report,
    rememberHouseReport: (report) => void (kept.report = report)
  };
  return kept;
}

describe('the ganghouse report written from the world file', () => {
  it('gives every room of the Brass house a cell of its own and the exits that join it', () => {
    const plan = planHouseSort(shipped, '6/3429');
    if (typeof plan === 'string') throw new Error(plan);
    const record = recording();
    const writer = houseReportWriter({ world: () => shipped, record: () => record }, () => 100);
    writer.begin(plan);

    const rooms = record.report!.rooms;
    expect(rooms).toHaveLength(18);
    const cells = rooms.map((each) => `${each.place?.x},${each.place?.y}`);
    expect(new Set(cells).size).toBe(18);
    // The room past the door is the centre; the walk goes west, then south.
    expect(rooms[0]).toMatchObject({ room: '6/3429', place: { x: 0, y: 0 }, holds: [] });
    expect(rooms[1]).toMatchObject({ room: '6/3430', place: { x: -1, y: 0 }, holds: ['junk'] });
    expect(rooms[1]!.ways).toEqual(expect.arrayContaining(['e', 'w']));
    // No way out of a room names the realm outside the door.
    expect(rooms[0]!.ways).not.toContain('n');
  });

  it('writes a room’s floor as the sort leaves it, and keeps it for the next sort', () => {
    const plan = planHouseSort(shipped, '6/3429');
    if (typeof plan === 'string') throw new Error(plan);
    const record = recording();
    const writer = houseReportWriter({ world: () => shipped, record: () => record }, () => 100);
    writer.begin(plan);
    const talisman = {
      name: 'amber talisman',
      count: 47,
      hidden: false,
      belongs: '6/3447',
      unknown: false
    };
    writer.seen('6/3431', [talisman]);
    writer.begin(plan);
    expect(record.report!.rooms[2]).toMatchObject({ seenAt: 100, items: [talisman] });
  });
});
