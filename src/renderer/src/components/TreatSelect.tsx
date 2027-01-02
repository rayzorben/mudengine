/**
 * How a monster is treated, as a dropdown: the five that are not attacked on
 * sight, each with its glyph, then the five bands of the attack order with
 * bars for how early. What each does is said in the list, not on the closed
 * control. The settings form's rows and the monster card's
 * Settings face both draw it.
 */
import { useMemo } from 'react';

import Select from './Select';
import TreatmentGlyph from './TreatmentGlyph';
import {
  TREATMENT_HINT,
  TREATMENT_NAME,
  TREATMENT_TONE,
  treatmentGroup
} from '../lib/mobRuleWords';
import type { SelectOption } from '../lib/select';
import { MOB_TREATMENTS, type MobTreatment } from '@shared/mobRules';

function treatmentOptions(): Array<SelectOption<MobTreatment>> {
  return MOB_TREATMENTS.map((treat) => ({
    value: treat,
    label: TREATMENT_NAME[treat](),
    hint: TREATMENT_HINT[treat](),
    tone: TREATMENT_TONE[treat],
    group: treatmentGroup(treat),
    mark: <TreatmentGlyph treat={treat} />
  }));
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
