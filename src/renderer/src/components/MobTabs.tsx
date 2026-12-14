/**
 * A monster card's tabs under its regen time and fight verdict (user,
 * 2026-12-14, mockup A with tabs): Fight, Traits, Pays, Where, Record and
 * Settings, each with how many rows it holds, so no tab scrolls to be read.
 * Settings is this monster's row of the monster rules (user, 2026-12-02); it
 * wears a dot while any list this character reads has a row for it, and is
 * offered once the rows are read. The tab picked is the card's own and goes
 * back to Fight for another monster, as an item card's face does.
 */
import { useState, type ReactNode } from 'react';

import FaceTabs from './FaceTabs';
import MobFightTab from './MobFightTab';
import MobPaysTab from './MobPaysTab';
import MobRecordTab from './MobRecordTab';
import MobRuleFace from './MobRuleFace';
import MobTraitsTab from './MobTraitsTab';
import MobWhereTab from './MobWhereTab';
import type { MobPaneProps } from './mobPane';
import { useMonsterRule, type MonsterRuleState } from '../hooks/useMonsterRule';
import { t } from '../lib/i18n';
import { mobTabs, type MobTab } from '../lib/mobTabs';
import type { MonsterRuleDoor } from '../lib/monsterRule';
import { MOB_RULE_SCOPES, rowsKeyOf } from '@shared/mobRules';

/** Each tab's word; a literal `t` call apiece, which is what the coverage test reads. */
const TAB_WORD: Record<MobTab, () => string> = {
  fight: () => t('cards.reference.mob.tabs.fight'),
  traits: () => t('cards.reference.mob.tabs.traits'),
  pays: () => t('cards.reference.mob.tabs.pays'),
  where: () => t('cards.reference.mob.tabs.where'),
  record: () => t('cards.reference.mob.tabs.record'),
  settings: () => t('cards.reference.mob.tabs.settings')
};

function paneOf(tab: MobTab, pane: MobPaneProps, rule: MonsterRuleState | null): ReactNode {
  switch (tab) {
    case 'fight':
      return <MobFightTab {...pane} />;
    case 'traits':
      return <MobTraitsTab {...pane} />;
    case 'pays':
      return <MobPaysTab {...pane} />;
    case 'where':
      return <MobWhereTab {...pane} />;
    case 'record':
      return <MobRecordTab {...pane} />;
    case 'settings':
      return rule === null ? null : <MobRuleFace mob={pane.entry.name} rule={rule} />;
    default: {
      const never: never = tab;
      return never;
    }
  }
}

function TabStrip({ pane, rule }: { pane: MobPaneProps; rule: MonsterRuleState | null }) {
  const [picked, setPicked] = useState<MobTab>('fight');
  const offered = mobTabs(pane.entry, rule !== null);
  const tab = offered.some((each) => each.tab === picked) ? picked : 'fight';
  const ruled =
    rule !== null && MOB_RULE_SCOPES.some((scope) => rule.rows?.[rowsKeyOf(scope)] != null);
  return (
    <>
      <FaceTabs<MobTab>
        face={tab}
        faces={offered.map(({ tab: each, count }) => ({
          id: each,
          label: TAB_WORD[each](),
          note:
            each === 'settings' ? (
              ruled ? (
                <span className="face-dot" />
              ) : undefined
            ) : count !== null && count > 0 ? (
              <span className="item-face-count">{count}</span>
            ) : undefined
        }))}
        onFace={setPicked}
      />
      <div className="mob-pane" data-tab={tab}>
        {paneOf(tab, pane, rule)}
      </div>
    </>
  );
}

/** The rules read for the Settings tab, before the strip is drawn. */
function RuledTabs({ door, pane }: { door: MonsterRuleDoor; pane: MobPaneProps }) {
  const rule = useMonsterRule(door, pane.entry.name);
  // No Settings tab until the rules are read, and none for a character this client
  // holds no file for, which has no rules it can set: a tab that came and went would mislead.
  return <TabStrip pane={pane} rule={rule.rows == null ? null : rule} />;
}

export default function MobTabs({
  door,
  ...pane
}: MobPaneProps & {
  /** The monster rules, for the Settings tab; null offers none. */
  door: MonsterRuleDoor | null;
}) {
  return door === null ? (
    <TabStrip pane={pane} rule={null} />
  ) : (
    <RuledTabs door={door} pane={pane} />
  );
}
