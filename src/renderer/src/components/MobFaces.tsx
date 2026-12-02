/**
 * A monster's answer in two faces (user, 2026-12-02): Monster, what the world
 * data says of it, and Settings, its row of the monster rules. The Settings
 * pill wears a dot while any list this character reads has a row for it. The
 * rows are read here, once for both the dot and the face.
 */
import { useState, type ReactNode } from 'react';

import FaceTabs from './FaceTabs';
import MobRuleFace from './MobRuleFace';
import { useMonsterRule } from '../hooks/useMonsterRule';
import { t } from '../lib/i18n';
import type { MonsterRuleDoor } from '../lib/monsterRule';
import { MOB_RULE_SCOPES, rowsKeyOf } from '@shared/mobRules';

type MobFace = 'monster' | 'settings';

export default function MobFaces({
  mob,
  door,
  children
}: {
  /** The monster, by the name the world data gives it. */
  mob: string;
  door: MonsterRuleDoor;
  /** The Monster face. */
  children: ReactNode;
}): React.JSX.Element {
  const rule = useMonsterRule(door, mob);
  const [face, setFace] = useState<MobFace>('monster');
  // The Monster face alone until the rules are read, and for a character this client
  // holds no file for, which has no rules it can set: a pill that came and went would mislead.
  if (rule.rows == null) return <>{children}</>;
  const ruled = MOB_RULE_SCOPES.some((scope) => rule.rows?.[rowsKeyOf(scope)] != null);
  return (
    <>
      <FaceTabs<MobFace>
        face={face}
        faces={[
          { id: 'monster', label: t('cards.reference.mob.faces.monster') },
          {
            id: 'settings',
            label: t('cards.reference.mob.faces.settings'),
            note: ruled ? <span className="face-dot" /> : undefined
          }
        ]}
        onFace={setFace}
      />
      {face === 'settings' ? <MobRuleFace mob={mob} rule={rule} /> : children}
    </>
  );
}
