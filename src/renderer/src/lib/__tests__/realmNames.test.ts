import { describe, expect, it } from 'vitest';

import { RealmNameAsks, realmKey, type OnRealm } from '../realmNames';

const own = (id: string, server: string): OnRealm => ({ id, server, remote: null });
const shared = (id: string, server: string): OnRealm => ({
  id,
  server,
  remote: { via: 'festus', viaName: 'Festus' }
});

describe('the realm a character reads its names from', () => {
  it('is one for every character of this client on a realm', () => {
    expect(realmKey(own('a', 'Realm'))).toBe(realmKey(own('b', 'Realm')));
    expect(realmKey(own('a', 'Realm'))).not.toBe(realmKey(own('b', 'Other')));
  });

  it("is a shared character's own, whatever its realm is called", () => {
    expect(realmKey(shared('s', 'Realm'))).not.toBe(realmKey(own('a', 'Realm')));
    expect(realmKey(shared('s', 'Realm'))).not.toBe(realmKey(shared('t', 'Realm')));
  });
});

describe('the realms asked for', () => {
  const sessions = [own('a', 'Realm'), own('b', 'Realm'), own('c', 'Other'), shared('s', 'Realm')];

  it('asks nothing until a character has attached, then through that character', () => {
    const asks = new RealmNameAsks();
    expect(asks.due(sessions, () => false)).toEqual([]);
    // The control: the same roster asks once `b` has attached.
    expect(asks.due(sessions, (id) => id === 'b')).toEqual([{ key: 'realm:Realm', session: 'b' }]);
  });

  it('asks for each realm once', () => {
    const asks = new RealmNameAsks();
    expect(asks.due(sessions, () => true).map((ask) => ask.session)).toEqual(['a', 'c', 's']);
    expect(asks.due(sessions, () => true)).toEqual([]);
  });

  it('asks again for a realm whose ask failed once the roster moves, and not before', () => {
    const asks = new RealmNameAsks();
    asks.due(sessions, () => true);
    asks.failed('realm:Other');
    expect(asks.due(sessions, () => true)).toEqual([]);
    asks.rosterMoved();
    // Only the one that failed: the realms that answered stay asked.
    expect(asks.due(sessions, () => true)).toEqual([{ key: 'realm:Other', session: 'c' }]);
  });
});
