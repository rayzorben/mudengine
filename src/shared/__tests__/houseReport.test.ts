import { describe, expect, it } from 'vitest';

import {
  copiesIn,
  isHouseReport,
  outOfPlace,
  reportFor,
  withRoomSeen,
  type HouseReport,
  type ReportItem,
  type ReportRoomPlan
} from '../houseReport';
import type { HouseLayout } from '../houseSort';

const LAYOUT: HouseLayout = {
  pins: [
    { room: '1/2', category: 'keys', holds: ['keys', 'rings'] },
    { room: '1/3', category: 'plate', holds: ['plate'] }
  ],
  spare: ['1/1']
};

const ROOMS: ReportRoomPlan[] = [
  { room: '1/1', name: 'Brass House Room', place: { x: 0, y: 0 }, ways: ['s'] },
  { room: '1/2', name: 'Brass House Room', place: { x: 0, y: 1 }, ways: ['n', 'd'] },
  { room: '1/3', name: 'Brass House Room', place: null, ways: ['u'] }
];

const ring: ReportItem = {
  name: 'bloodstone ring',
  count: 7,
  hidden: false,
  belongs: null,
  unknown: false
};
const shield: ReportItem = {
  name: 'aegis shield',
  count: 2,
  hidden: true,
  belongs: '1/3',
  unknown: false
};

describe('the ganghouse report', () => {
  it('starts with every planned room, what each keeps, and nothing seen', () => {
    const report = reportFor(null, 5, LAYOUT, ROOMS, 100);
    expect(report.rooms.map((each) => each.holds)).toEqual([[], ['keys', 'rings'], ['plate']]);
    expect(report.rooms.every((each) => each.seenAt === null && each.items.length === 0)).toBe(
      true
    );
  });

  it('keeps a room’s list until the sort stands in it again, for the same house only', () => {
    const first = withRoomSeen(reportFor(null, 5, LAYOUT, ROOMS, 100), '1/2', [ring, shield], 150);
    const again = reportFor(first, 5, LAYOUT, ROOMS, 200);
    expect(again.rooms[1]).toMatchObject({ seenAt: 150, items: [ring, shield] });
    expect(reportFor(first, 6, LAYOUT, ROOMS, 200).rooms[1]).toMatchObject({
      seenAt: null,
      items: []
    });
  });

  it('writes one room’s floor and leaves a room outside the house alone', () => {
    const report = reportFor(null, 5, LAYOUT, ROOMS, 100);
    const seen = withRoomSeen(report, '1/2', [ring, shield], 150);
    expect(seen.at).toBe(150);
    expect(copiesIn(seen.rooms[1]!)).toBe(9);
    expect(outOfPlace(seen.rooms[1]!)).toBe(2);
    expect(withRoomSeen(report, '9/9', [ring], 150)).toBe(report);
  });

  it('reads back what it wrote, and refuses another shape', () => {
    const report: HouseReport = withRoomSeen(
      reportFor(null, 5, LAYOUT, ROOMS, 100),
      '1/2',
      [ring, shield],
      150
    );
    expect(isHouseReport(JSON.parse(JSON.stringify(report)))).toBe(true);
    expect(isHouseReport({ ...report, rooms: [{ room: '1/1' }] })).toBe(false);
    expect(isHouseReport({ ...report, house: 'five' })).toBe(false);
  });
});
