/**
 * One monster's row in each list a character reads, for the monster card's
 * Settings face, and the write of one. A change shows at once and is written
 * after the settings screen's own delay, so a spell typed letter by letter is
 * one write; a pending one is written as the face goes. A refusal is kept to
 * say, and the rows are read again so the face shows what the files hold.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { MonsterRuleDoor } from '../lib/monsterRule';
import { tuning } from '../lib/tuning';
import { weaponsIn } from '@shared/gearSetChoices';
import { rowsKeyOf, type MobRule, type MobRuleScope, type MonsterRuleRows } from '@shared/mobRules';

export interface MonsterRuleState {
  /** Undefined until read; null for a character this client holds no file for, whose rules it cannot set. */
  rows: MonsterRuleRows | null | undefined;
  /** Why the last write was refused, until the next one. */
  refused: string | null;
  /** The weapons in the inventory, which the row's Wield offers; none until read. */
  weapons: readonly string[];
  /** Put `row` in `scope`'s list for this monster, or take its row out with null. */
  write(scope: MobRuleScope, row: MobRule | null): void;
}

interface Pending {
  scope: MobRuleScope;
  row: MobRule | null;
  timer: ReturnType<typeof setTimeout>;
}

export function useMonsterRule({ session, api }: MonsterRuleDoor, mob: string): MonsterRuleState {
  const [rows, setRows] = useState<MonsterRuleRows | null | undefined>(undefined);
  const [refused, setRefused] = useState<string | null>(null);
  const [weapons, setWeapons] = useState<readonly string[]>([]);
  const pending = useRef<Pending | null>(null);
  const live = useRef(true);

  const read = useCallback(() => {
    void api.monsterRule(session, mob).then((found) => {
      // A write still waiting is newer than what the files hold.
      if (live.current && pending.current === null) setRows(found);
    });
  }, [api, session, mob]);

  const send = useCallback(
    ({ scope, row, timer }: Pending) => {
      clearTimeout(timer);
      pending.current = null;
      void api.setMonsterRule(session, scope, mob, row).then((why) => {
        if (!live.current) return;
        setRefused(why);
        if (why !== null) read();
      });
    },
    [api, session, mob, read]
  );

  useEffect(() => {
    live.current = true;
    setRows(undefined);
    setRefused(null);
    read();
    return () => {
      live.current = false;
      // The face is going: what was changed is written now, not dropped.
      if (pending.current !== null) send(pending.current);
    };
  }, [read, send]);

  useEffect(() => {
    let stale = false;
    void api.gearSetChoices(session).then(
      (found) => void (stale || setWeapons(weaponsIn(found))),
      // Wield still takes a typed name.
      () => void (stale || setWeapons([]))
    );
    return () => {
      stale = true;
    };
  }, [api, session]);

  const write = useCallback(
    (scope: MobRuleScope, row: MobRule | null) => {
      const waiting = pending.current;
      // A change to another list must not replace the one waiting for this list.
      if (waiting !== null && waiting.scope !== scope) send(waiting);
      else if (waiting !== null) clearTimeout(waiting.timer);
      setRows((held) => (held == null ? held : { ...held, [rowsKeyOf(scope)]: row }));
      const next: Pending = {
        scope,
        row,
        timer: setTimeout(() => send(next), tuning().autoSaveDelayMs)
      };
      pending.current = next;
    },
    [send]
  );

  return { rows, refused, weapons, write };
}
