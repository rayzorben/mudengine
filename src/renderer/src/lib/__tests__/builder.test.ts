import { describe, expect, it } from 'vitest';

import {
  againAsNext,
  commandsLine,
  flagOn,
  homeLeg,
  legRooms,
  loopFor,
  notableSteps,
  onlyWayOut,
  openedPicks,
  pickRoom,
  plannedPicks,
  shapeOf,
  suggestedName,
  walksBack,
  withCommands,
  withFlag,
  withoutStop
} from '../builder';
import type { MapAway, MapCell } from '@shared/map';
import type { Direction, LoopDraft, RoomId, RouteStep } from '@shared/world';

const step = (over: Partial<RouteStep> = {}): RouteStep => ({
  from: '1/1',
  to: '1/2',
  direction: 'n',
  command: 'n',
  name: 'Somewhere',
  requirement: null,
  dark: false,
  ...over
});

const draftOf = (
  waypoints: Array<[string, string]>,
  legs: Array<{ from: string; to: string; blocked?: boolean; steps?: RouteStep[] }>
): LoopDraft => ({
  path: [],
  waypoints: waypoints.map(([id, name]) => ({ id, name })),
  legs: legs.map((leg) => ({
    from: leg.from,
    to: leg.to,
    route: { steps: leg.steps ?? [step()], cost: 1, blocked: leg.blocked ?? false }
  }))
});

describe('clicking a room', () => {
  it('makes the first room the start and any other room the next stop', () => {
    expect(pickRoom([], '1/1')).toEqual({ kind: 'add', picks: ['1/1'] });
    expect(pickRoom(['1/1'], '1/2')).toEqual({ kind: 'add', picks: ['1/1', '1/2'] });
  });

  /* Ray, 2026-12-22: "click room room room and back to beginning". */
  it('closes the loop on a click on the start once there is a second stop', () => {
    expect(pickRoom(['15/1101', '15/1079', '15/1081'], '15/1101')).toEqual({ kind: 'close' });
    expect(pickRoom(['1/1', '1/2'], '1/1')).toEqual({ kind: 'close' });
  });

  it('selects any other stop, and the start while it is the only one', () => {
    expect(pickRoom(['1/1'], '1/1')).toEqual({ kind: 'select' });
    expect(pickRoom(['1/1', '1/2', '1/3'], '1/2')).toEqual({ kind: 'select' });
    expect(pickRoom(['1/1', '1/2', '1/3'], '1/3')).toEqual({ kind: 'select' });
  });

  it('walks a stop through again as the next, never twice in a row', () => {
    expect(againAsNext(['1/1', '1/2', '1/3'], '1/2')).toEqual(['1/1', '1/2', '1/3', '1/2']);
    expect(againAsNext(['1/1', '1/2', '1/3'], '1/3')).toBeNull();
    expect(againAsNext([], '1/3')).toBeNull();
  });
});

describe('the leg home', () => {
  const ring = draftOf(
    [
      ['1/1', 'A'],
      ['1/2', 'B'],
      ['1/3', 'C'],
      ['1/1', 'A']
    ],
    [
      { from: '1/1', to: '1/2' },
      { from: '1/2', to: '1/3' },
      { from: '1/3', to: '1/1' }
    ]
  );

  it('is the last leg of a closed loop whose plan has come back', () => {
    expect(homeLeg(ring, ['1/1', '1/2', '1/3'], 'loop')).toBe(2);
    expect(homeLeg(ring, ['1/1', '1/2', '1/3'], 'bounce')).toBeNull();
  });

  /* A stop removed and another added before main answers: the old plan has as
     many legs, and its last one is not the way home of these picks. */
  it('is none while the plan on screen is for other picks', () => {
    expect(homeLeg(ring, ['1/1', '1/2', '1/4'], 'loop')).toBeNull();
    expect(homeLeg(ring, ['1/1'], 'loop')).toBeNull();
  });

  it('removes one visit of a stop walked through twice', () => {
    expect(withoutStop(['1/1', '1/2', '1/3', '1/2'], 3)).toEqual(['1/1', '1/2', '1/3']);
    expect(withoutStop(['1/1', '1/2', '1/3', '1/2'], 1)).toEqual(['1/1', '1/3', '1/2']);
  });

  /* 15/1101's one exit is n, through the door to 1097 (gmud.zip, v89). */
  it('finds a start with one way out and no way off the plane', () => {
    const cell = (id: RoomId, exits: Direction[], away?: MapAway[]): MapCell =>
      ({ id, exits, ...(away ? { away } : {}) }) as MapCell;
    const cells = [cell('15/1101', ['n']), cell('15/1079', ['s', 'e', 'nw'])];
    expect(onlyWayOut(cells, '15/1101')).toBe('n');
    expect(onlyWayOut(cells, '15/1079')).toBeNull();
    expect(onlyWayOut(cells, '15/9')).toBeNull();
    expect(onlyWayOut([cell('15/1101', ['n'], [{} as MapAway])], '15/1101')).toBeNull();
  });
});

describe('the rooms a plan is asked for', () => {
  it('closes a loop on its first room, and leaves a there-and-back as picked', () => {
    expect(plannedPicks(['1/1', '1/2'], 'loop')).toEqual(['1/1', '1/2', '1/1']);
    expect(plannedPicks(['1/1', '1/2'], 'bounce')).toEqual(['1/1', '1/2']);
    expect(plannedPicks(['1/1'], 'loop')).toEqual(['1/1']);
  });

  it('opens a ring without its closing room, and sets the switch', () => {
    expect(openedPicks(['1/1', '1/2', '1/1'], true)).toEqual({
      picks: ['1/1', '1/2'],
      shape: 'loop'
    });
    expect(openedPicks(['1/1', '1/2'], false)).toEqual({ picks: ['1/1', '1/2'], shape: 'bounce' });
  });
});

describe('what the picks add up to', () => {
  it('is empty, then a start, then what the switch says', () => {
    expect(shapeOf([], 'loop')).toBe('empty');
    expect(shapeOf(['1/1'], 'loop')).toBe('start');
    expect(shapeOf(['1/1', '1/2'], 'loop')).toBe('loop');
    expect(shapeOf(['1/1', '1/2'], 'bounce')).toBe('route');
  });
});

describe('a leg that walks back', () => {
  /* Ray's Crimson Fortress loop: out 1101 → 1097 → 1079 → 1080 → 1081 and home the same way. */
  it('is told when it walks a corridor an earlier leg walked, either way', () => {
    const legs = [
      ['15/1101', '15/1097', '15/1079'],
      ['15/1079', '15/1080', '15/1081'],
      ['15/1081', '15/1080', '15/1079', '15/1097', '15/1101']
    ];
    expect(walksBack(legs)).toEqual([false, false, true]);
  });

  it('is not told for a ring that comes home another way', () => {
    expect(
      walksBack([
        ['1/1', '1/2'],
        ['1/2', '1/4'],
        ['1/4', '1/3', '1/1']
      ])
    ).toEqual([false, false, false]);
  });

  it('reads the rooms of each leg off a plan', () => {
    const draft = draftOf(
      [
        ['1/1', 'A'],
        ['1/3', 'B']
      ],
      [{ from: '1/1', to: '1/3', steps: [step({ to: '1/2' }), step({ to: '1/3' })] }]
    );
    expect(legRooms(draft)).toEqual([['1/1', '1/2', '1/3']]);
  });
});

describe('the loop a draft saves as', () => {
  const ring = draftOf(
    [
      ['1/1', 'A'],
      ['1/5', 'B'],
      ['1/1', 'A']
    ],
    [
      { from: '1/1', to: '1/5' },
      { from: '1/5', to: '1/1' }
    ]
  );

  it('is nothing while there is only a start', () => {
    expect(loopFor(draftOf([['1/1', 'A']], []), ['1/1'], 'loop', 'x', true)).toBeNull();
  });

  it('is a preferred there-and-back with both ends and the coordinates', () => {
    const draft = draftOf(
      [
        ['1/1', 'Town Gates'],
        ['1/9', 'Bank']
      ],
      [{ from: '1/1', to: '1/9' }]
    );
    expect(loopFor(draft, ['1/1', '1/9'], 'bounce', 'To the bank', true)).toEqual({
      name: 'To the bank',
      bounce: true,
      prefer: true,
      stops: [{ room: 'Town Gates 1/1' }, { room: 'Bank 1/9' }]
    });
  });

  it('saves a loop as its picks, the runner planning the closing leg', () => {
    expect(loopFor(ring, ['1/1', '1/5'], 'loop', 'Round', false)).toEqual({
      name: 'Round',
      stops: [{ room: 'A 1/1' }, { room: 'B 1/5' }]
    });
    // And preferred when the player leaves the toggle on.
    expect(loopFor(ring, ['1/1', '1/5'], 'loop', 'Round', true)).toMatchObject({ prefer: true });
    // A wait typed beside a stop is its linger; none is written for zero.
    expect(
      loopFor(ring, ['1/1', '1/5'], 'loop', 'Round', false, { lingers: { '1/5': 20, '1/1': 0 } })
    ).toEqual({
      name: 'Round',
      stops: [{ room: 'A 1/1' }, { room: 'B 1/5', linger: 20 }]
    });
    // A regen is the stop's clock, and the other stop can then be stayed at.
    expect(
      loopFor(ring, ['1/1', '1/5'], 'loop', 'Round', false, {
        regens: { '1/1': 120 },
        stay: '1/5'
      })
    ).toEqual({
      name: 'Round',
      stops: [
        { room: 'A 1/1', every: 120 },
        { room: 'B 1/5', stay: true }
      ]
    });
    // With no regen anywhere nothing would end a stay, so none is written.
    expect(loopFor(ring, ['1/1', '1/5'], 'loop', 'Round', false, { stay: '1/5' })).toEqual({
      name: 'Round',
      stops: [{ room: 'A 1/1' }, { room: 'B 1/5' }]
    });
  });

  it('keeps a stop the planner would walk through anyway', () => {
    const draft = draftOf(
      [
        ['1/1', 'A'],
        ['1/2', 'B'],
        ['1/3', 'C']
      ],
      [
        { from: '1/1', to: '1/2' },
        { from: '1/2', to: '1/3' }
      ]
    );
    expect(loopFor(draft, ['1/1', '1/2', '1/3'], 'bounce', 'x', false)?.stops).toEqual([
      { room: 'A 1/1' },
      { room: 'B 1/2' },
      { room: 'C 1/3' }
    ]);
  });

  it('refuses a draft with a blocked leg', () => {
    const draft = draftOf(
      [
        ['1/1', 'A'],
        ['1/2', 'B'],
        ['1/3', 'C']
      ],
      [
        { from: '1/1', to: '1/2' },
        { from: '1/2', to: '1/3', blocked: true }
      ]
    );
    expect(loopFor(draft, ['1/1', '1/2', '1/3'], 'bounce', 'x', true)).toBeNull();
  });

  /* The draft is asked for on every pick and on the switch, and arrives
     later; a save between the two would write the other plan's stops. */
  it('refuses a draft that is behind the picks or the switch', () => {
    expect(loopFor(draftOf([['1/1', 'A']], []), ['1/1', '1/2'], 'bounce', 'x', true)).toBeNull();
    expect(loopFor(ring, ['1/1', '1/5'], 'bounce', 'x', true)).toBeNull();
  });

  it('refuses a blank name', () => {
    expect(loopFor(ring, ['1/1', '1/5'], 'loop', '  ', true)).toBeNull();
  });
});

describe('the name offered', () => {
  const join = (a: string, b: string) => `${a} to ${b}`;
  const round = (a: string) => `Round ${a}`;
  const draft = draftOf(
    [
      ['1/1', 'Gates'],
      ['1/2', 'Bank'],
      ['1/1', 'Gates']
    ],
    [
      { from: '1/1', to: '1/2' },
      { from: '1/2', to: '1/1' }
    ]
  );

  it('names a there-and-back by its ends', () => {
    expect(suggestedName(draft, ['1/1', '1/2'], 'bounce', join, round)).toBe('Gates to Bank');
  });

  it('names a loop by where it goes round from', () => {
    expect(suggestedName(draft, ['1/1', '1/2'], 'loop', join, round)).toBe('Round Gates');
  });

  it('offers nothing for a start alone', () => {
    expect(suggestedName(draftOf([['1/1', 'A']], []), ['1/1'], 'loop', join, round)).toBe('');
  });
});

describe('the steps worth listing', () => {
  it('leaves a plain compass step out', () => {
    expect(notableSteps([step(), step({ command: 'ne', direction: 'ne' })])).toEqual([]);
  });

  it('keeps a gated step, a phrase and a portal, with its place in the leg', () => {
    const gated = step({ requirement: { kind: 'door', raw: 'Door' } });
    const phrase = step({ command: 'go vortex' });
    const portal = step({ direction: 'portal', command: 'teleport' });
    expect(notableSteps([step(), gated, phrase, portal])).toEqual([
      { at: 2, step: gated },
      { at: 3, step: phrase },
      { at: 4, step: portal }
    ]);
  });
});

describe("a stop's option chips", () => {
  it('turns one rest off when the other goes on, and states nothing turned off', () => {
    const full = withFlag(undefined, 'restFull', true);
    expect(full).toEqual({ rest: 'full' });
    expect(withFlag(full, 'restNever', true)).toEqual({ rest: 'never' });
    expect(withFlag(full, 'restNever', false)).toEqual({ rest: 'full' });
    expect(withFlag(full, 'restFull', false)).toEqual({});
  });

  it('keeps a stash point naming its own items when other chips change', () => {
    const named = { stash: ['giant crab shell'] };
    const both = withFlag(named, 'noAttack', true);
    expect(both).toEqual({ stash: ['giant crab shell'], attack: false });
    expect(flagOn(both, 'stash')).toBe(true);
    expect(withFlag(both, 'stash', false)).toEqual({ attack: false });
  });

  it('reads arrival commands off one line and writes none for an empty one', () => {
    const sent = withCommands({ stopBefore: true }, ' search ;  ; open chest ');
    expect(sent).toEqual({ stopBefore: true, commands: ['search', 'open chest'] });
    expect(commandsLine(sent)).toBe('search; open chest');
    expect(withCommands(sent, '  ')).toEqual({ stopBefore: true });
  });
});

describe('a chip change keeps what it does not touch', () => {
  it('keeps commands when a flag changes, and leaves out a command that walks', () => {
    expect(withFlag({ commands: ['search'] }, 'stash', true)).toEqual({
      commands: ['search'],
      stash: true
    });
    expect(withCommands(undefined, 'search; north; n')).toEqual({ commands: ['search'] });
  });
});
