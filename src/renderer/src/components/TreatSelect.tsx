/**
 * How a monster is treated, as a dropdown: the five that are not attacked on
 * sight, each with its glyph, then the five bands of the attack order with
 * bars for how early. The settings form's rows and the monster card's
 * Settings face both draw it.
 */
import { useMemo } from 'react';

import Icon from './Icon';
import LevelBars from './LevelBars';
import Select from './Select';
import {
  bandLevel,
  TREATMENT_HINT,
  TREATMENT_ICON,
  TREATMENT_NAME,
  TREATMENT_TONE,
  treatmentGroup
} from '../lib/mobRuleWords';
import type { SelectOption } from '../lib/select';
import { MOB_PRIORITIES, MOB_TREATMENTS, type MobTreatment } from '@shared/mobRules';

function treatmentOptions(): Array<SelectOption<MobTreatment>> {
  return MOB_TREATMENTS.map((treat) => {
    const level = bandLevel(treat);
    return {
      value: treat,
      label: TREATMENT_NAME[treat](),
      hint: TREATMENT_HINT[treat](),
      tone: TREATMENT_TONE[treat],
      group: treatmentGroup(treat),
      mark:
        level === null ? (
          <Icon name={TREATMENT_ICON[treat]} />
        ) : (
          <LevelBars lit={level} of={MOB_PRIORITIES.length - 1} />
        )
    };
  });
}

export default function TreatSelect({
  value,
  onChange,
  ariaLabel,
  name
}: {
  value: MobTreatment;
  onChange(treat: MobTreatment): void;
  ariaLabel: string;
  name?: string;
}): React.JSX.Element {
  const options = useMemo(treatmentOptions, []);
  return (
    <Select
      ariaLabel={ariaLabel}
      className="treat-select"
      name={name}
      onChange={onChange}
      options={options}
      value={value}
    />
  );
}
