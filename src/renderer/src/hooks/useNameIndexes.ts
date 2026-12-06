/**
 * The console's own name index, per character: every name that character's
 * realm knows, asked once per realm, with the people and gangs it knows set
 * onto it in place as they change. The same objects go to the console and to
 * the cards, so the two cannot disagree about what is a name.
 *
 * Out of `App` (todo 733). See `mudengine-ui` › `parts/console.md`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { useKnownNames } from './useKnownNames';
import type { SessionView } from './useSessionViews';
import { NameIndex } from '../lib/names';
import { RealmNameAsks, realmKey, type OnRealm } from '../lib/realmNames';
import type { IpcApi, SessionId } from '@shared/ipc';
import type { WorldNames } from '@shared/world';
import { errorMessage } from '@shared/values';

/** What the indexes read of a view: the people, and whether its attach has answered. */
type Named = Pick<SessionView, 'players' | 'character' | 'attached'>;

/** One character's index, and the realm's list it was built on. */
interface Built {
  names: WorldNames;
  index: NameIndex;
}

export function useNameIndexes(
  api: Pick<IpcApi, 'names'>,
  sessions: readonly OnRealm[],
  views: Readonly<Record<SessionId, Named>>
): Record<SessionId, NameIndex> {
  /** The people and the gangs each character knows, for its console to recognise. */
  const knownNames = useKnownNames(views);

  /**
   * Every name each realm knows, for its characters' consoles to recognise.
   *
   * Once per realm rather than per hover: the list is a few thousand words
   * and the link provider is asked on every row the pointer crosses. Keyed on
   * the realm (`realmKey`), since characters on one realm read one list, and
   * asked only once one of them has attached: the list is for hovering, and
   * asked at mount it was 1.5 MB answered ahead of the shown console.
   */
  const [names, setNames] = useState<Record<string, WorldNames>>({});
  const [asks] = useState(() => new RealmNameAsks());
  useEffect(() => asks.rosterMoved(), [asks, sessions]);
  useEffect(() => {
    for (const { key, session } of asks.due(sessions, (id) => views[id]?.attached === true)) {
      api.names(session).then(
        (found) => setNames((current) => ({ ...current, [key]: found })),
        (error: unknown) => {
          // Asked again when the roster next moves; the console links nothing until then.
          asks.failed(key);
          console.error(`[names] the names of ${key} were not answered: ${errorMessage(error)}`);
        }
      );
    }
  }, [api, asks, sessions, views]);

  /*
   * The console's own index, per character, for the cards that quote the
   * server's sentences: built when the realm's names arrive and kept, so a
   * card and the console cannot disagree about what is a name. The record is
   * the same object while every character's index is, since the roster is
   * pushed anew whenever any character's link changes.
   */
  const built = useRef(new Map<SessionId, Built>());
  const held = useRef<Record<SessionId, NameIndex>>({});
  const realmIndexes = useMemo<Record<SessionId, NameIndex>>(() => {
    const out: Record<SessionId, NameIndex> = {};
    const kept = new Map<SessionId, Built>();
    for (const entry of sessions) {
      const found = names[realmKey(entry)];
      if (found === undefined) continue;
      const before = built.current.get(entry.id);
      const now = before?.names === found ? before : { names: found, index: new NameIndex(found) };
      kept.set(entry.id, now);
      out[entry.id] = now.index;
    }
    built.current = kept;
    const ids = Object.keys(out) as SessionId[];
    const same =
      ids.length === Object.keys(held.current).length &&
      ids.every((id) => held.current[id] === out[id]);
    if (!same) held.current = out;
    return held.current;
  }, [names, sessions]);
  /*
   * The people change while the realm's names do not — every arrival and
   * departure, against a realm index of thousands of names that is built
   * once — so they are set onto each index in place rather than the index
   * being rebuilt. The same objects go to the console and to the cards, which
   * is what makes "the console's own index" literally true rather than two
   * instances fed the same inputs. `knownNames` is value-keyed, so this
   * reruns when the people change and not on every status line.
   */
  const nameIndexes = useMemo<Record<SessionId, NameIndex>>(() => {
    for (const [id, index] of Object.entries(realmIndexes)) {
      const people = knownNames[id as SessionId];
      index.setPlayers(people?.known ?? [], people?.present ?? []);
      // Set in place beside the people and for the same reason: a gang changes
      // when a `who` lands, and the realm's thousands of names do not.
      index.setGangs(people?.gangs ?? []);
    }
    return realmIndexes;
  }, [realmIndexes, knownNames]);

  return nameIndexes;
}
