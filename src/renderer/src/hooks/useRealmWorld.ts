/**
 * The world database a realm's characters walk, as an open session read it
 * (todo 80): fetched once per address, so the realm form's note and its
 * teleport example answer from the same read. `null` until it is read, and
 * while no character on the realm is open.
 */
import { useEffect, useState } from 'react';

import type { RealmWorld } from '@shared/realm';
import { errorMessage } from '@shared/values';

export interface RealmWorldRead {
  world: RealmWorld | null;
  /** Why the read failed, shown as the form's warning. */
  problem: string | null;
}

export function useRealmWorld(host: string, port: number): RealmWorldRead {
  const [read, setRead] = useState<RealmWorldRead>({ world: null, problem: null });

  useEffect(() => {
    let current = true;
    setRead({ world: null, problem: null });
    window.mudengine
      .realmWorld(host, port)
      .then((world) => {
        if (current) setRead({ world, problem: null });
      })
      .catch((error: unknown) => {
        if (current) setRead({ world: null, problem: errorMessage(error) });
      });
    return () => {
      current = false;
    };
  }, [host, port]);

  return read;
}
