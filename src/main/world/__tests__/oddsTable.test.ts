import { describe, expect, it } from 'vitest';

import type { MobEntity } from '../../../shared/entities';
import type { Standing } from '../../../shared/mobs';
import type { Odds, Survival } from '../../../shared/survival';
import type { WorldRoom } from '../../../shared/world';
import {
  lairFight,
  lairFightId,
  mobFightId,
  putToBook,
  tableOdds,
  type FightOwed,
  type OddsReaders,
  type OddsTable
} from '../oddsTable';

/*
 * The odds book read as a table, for a route read planned on the route
 * worker: each reader answers as the book's own does, and a fight the table
 * lacks is said back for the book.
 */

const STANDING: Standing = { alignment: 'Good', pack: [] };
const run = (survives: number): Odds => ({
  kind: 'run',
  survival: { survives, horizons: [] } as unknown as Survival
});
const den = {
  map: 1,
  room: 2,
  name: 'Den',
  exits: [],
  lair: '(Max 2): 7,'
} as unknown as WorldRoom;
const road = { map: 1, room: 3, name: 'Road', exits: [] } as unknown as WorldRoom;
/** A monster that attacks on sight, and one that waits to be struck. */
const hostile = { name: 'ogre', disposition: 'hostile' } as unknown as MobEntity;
const passive = { name: 'cow', disposition: 'passive' } as unknown as MobEntity;

const worldOf = (inDen: MobEntity[]): Parameters<typeof tableOdds>[0] => ({
  lairEntities: () => inDen,
  mobAsPrinted: (name: string) => (name === 'fierce ogre' ? ({ name: 'ogre' } as never) : undefined)
});
const tableOf = (over: Partial<OddsTable> = {}): OddsTable => ({
  open: true,
  mobs: new Map(),
  lairs: new Map(),
  latest: new Map(),
  ...over
});

describe('the key a lair’s fight is kept under', () => {
  it('keeps a pass apart from the hunt only where something waits to be struck', () => {
    const hunt = lairFight(worldOf([hostile]), den, 'hunt', STANDING);
    // Nothing waits: the pass is the hunt's fight, under the hunt's key.
    expect(lairFight(worldOf([hostile]), den, 'pass', STANDING)).toEqual(hunt);
    expect(hunt.way).toBe('hunt');
    const past = lairFight(worldOf([hostile, passive]), den, 'pass', STANDING);
    expect(past).toEqual({ key: `${hunt.key}#pass`, way: 'pass' });
    expect(lairFight(worldOf([hostile, passive]), den, 'hunt', STANDING)).toEqual(hunt);
  });
});

describe('the odds book as a table', () => {
  it('answers every fight unread with no book open, and a room with no lair unrun', () => {
    const shut = tableOdds(worldOf([hostile]), tableOf({ open: false }), STANDING);
    expect(shut.readers.mob('ogre')).toEqual({ kind: 'unread' });
    expect(shut.readers.lairKnown(den)).toEqual({ kind: 'unread' });
    expect(shut.readers.pass(road)).toEqual({ kind: 'unrun' });
    expect(shut.owed()).toEqual([]);
  });

  it('answers a fight the book has run, by the realm’s row for a printed name', () => {
    const key = lairFight(worldOf([hostile]), den, 'hunt', STANDING).key;
    const table = tableOf({
      mobs: new Map([['ogre', run(0.9)]]),
      lairs: new Map([[key, run(0.4)]])
    });
    const { readers, owed } = tableOdds(worldOf([hostile]), table, STANDING);
    expect(readers.mob('fierce ogre')).toEqual(run(0.9));
    expect(readers.mobKnown('ogre')).toEqual(run(0.9));
    expect(readers.lair(den)).toEqual(run(0.4));
    expect(readers.passKnown(den)).toEqual(run(0.4));
    expect(owed()).toEqual([]);
  });

  it('answers a fight it lacks pending, or with its last run under any book, and says it back once', () => {
    const key = lairFight(worldOf([hostile, passive]), den, 'pass', STANDING).key;
    const earlier = { ...run(0.7), earlier: true } as Odds;
    const table = tableOf({ latest: new Map([[lairFightId(key), earlier]]) });
    const { readers, owed } = tableOdds(worldOf([hostile, passive]), table, STANDING);
    expect(readers.mobKnown('fierce ogre')).toEqual({ kind: 'pending' });
    expect(readers.mobKnown('ogre')).toEqual({ kind: 'pending' });
    expect(readers.mob('ogre')).toEqual({ kind: 'pending' });
    expect(readers.passKnown(den)).toEqual(earlier);
    expect(readers.lair(den)).toEqual({ kind: 'pending' });
    expect(readers.lair(den)).toEqual({ kind: 'pending' });
    expect(owed()).toEqual([
      { kind: 'mob', name: 'ogre', asked: false },
      { kind: 'mob', name: 'ogre', asked: true },
      { kind: 'lair', room: '1/2', way: 'pass', asked: false },
      { kind: 'lair', room: '1/2', way: 'hunt', asked: true }
    ]);
    expect(mobFightId('ogre')).not.toBe(lairFightId('ogre'));
  });

  it('puts each fight owed to the book by the reader that asked it', () => {
    const asked: string[] = [];
    const note =
      (reader: string) =>
      (subject: string | WorldRoom): Odds => {
        asked.push(`${reader} ${typeof subject === 'string' ? subject : subject.name}`);
        return { kind: 'pending' };
      };
    const book: OddsReaders = {
      mob: note('mob'),
      mobKnown: note('mobKnown'),
      lair: note('lair'),
      lairKnown: note('lairKnown'),
      pass: note('pass'),
      passKnown: note('passKnown')
    };
    const owed: FightOwed[] = [
      { kind: 'mob', name: 'ogre', asked: true },
      { kind: 'mob', name: 'cow', asked: false },
      { kind: 'lair', room: '1/2', way: 'hunt', asked: true },
      { kind: 'lair', room: '1/2', way: 'hunt', asked: false },
      { kind: 'lair', room: '1/2', way: 'pass', asked: true },
      { kind: 'lair', room: '1/2', way: 'pass', asked: false },
      // A room the realm no longer has is asked of nobody.
      { kind: 'lair', room: '9/9', way: 'hunt', asked: true }
    ];
    putToBook(book, (id) => (id === '1/2' ? den : undefined), owed);
    expect(asked).toEqual([
      'mob ogre',
      'mobKnown cow',
      'lair Den',
      'lairKnown Den',
      'pass Den',
      'passKnown Den'
    ]);
  });
});
