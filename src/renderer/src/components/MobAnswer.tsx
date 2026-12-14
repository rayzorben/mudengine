/**
 * A monster's answer (user, 2026-12-14, mockup A with tabs): the regen time
 * and the fight verdict stay put on every tab, and everything else is in the
 * tabs under them (`MobTabs`). See `mudengine-ui` › `parts/tables.md`.
 */
import MobClock from './MobClock';
import MobTabs from './MobTabs';
import MobVerdict from './MobVerdict';
import type { MobPaneProps } from './mobPane';
import { bossBell } from '../lib/bossBell';
import type { MonsterRuleDoor } from '../lib/monsterRule';
import type { AlertRule } from '@shared/notifications';

export default function MobAnswer({
  door,
  alertRules,
  ...pane
}: MobPaneProps & {
  door: MonsterRuleDoor | null;
  /** The alert rows in force, for a boss's bell; null draws none. */
  alertRules: readonly AlertRule[] | null;
}) {
  const { entry } = pane;
  const bell = alertRules === null ? null : bossBell(alertRules, entry.mob.regenHours ?? null);
  return (
    <>
      <MobClock bell={bell} fights={entry.fights} mob={entry.mob} />
      <MobVerdict verdict={entry.verdict} />
      {/* Keyed by the monster, so another one opens on its Fight tab. */}
      <MobTabs door={door} key={entry.name} {...pane} />
    </>
  );
}
