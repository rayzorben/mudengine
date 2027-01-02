/** A treatment without its words: a stance's glyph, or a band's bars for how early it is attacked. */
import Icon from './Icon';
import LevelBars from './LevelBars';
import { bandLevel, TREATMENT_ICON } from '../lib/mobRuleWords';
import { MOB_PRIORITIES, type MobTreatment } from '@shared/mobRules';

export default function TreatmentGlyph({ treat }: { treat: MobTreatment }): React.JSX.Element {
  const level = bandLevel(treat);
  return level === null ? (
    <Icon name={TREATMENT_ICON[treat]} />
  ) : (
    <LevelBars lit={level} of={MOB_PRIORITIES.length - 1} />
  );
}
