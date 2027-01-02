import SpellField, { usedFor } from './SpellPicker';
import { t } from '../lib/i18n';
import { CURES, type Cure } from '@shared/castOrder';
import type { CuresDraft } from '@shared/drafts';
import type { SpellOption } from '@shared/ipc';
import { CURE_CONDITION, type CureGates } from '@shared/spellcraft';

export interface CureFieldsProps {
  cures: CuresDraft;
  onChange(cures: CuresDraft): void;
  spells: readonly SpellOption[];
  /**
   * What the realm says the book can cure — null while no book has been
   * read, which disables nothing: unknown must never switch a cure off.
   */
  gates: CureGates | null;
  namePrefix: string;
}

/** Each field's label; exhaustive, so a fifth cure is a compile error until it has one. */
function labelOf(cure: Cure): string {
  switch (cure) {
    case 'blindness':
      return t('settings.spells.cureBlindnessLabel');
    case 'poison':
      return t('settings.spells.curePoisonLabel');
    case 'disease':
      return t('settings.spells.cureDiseaseLabel');
    case 'freedom':
      return t('settings.spells.cureFreedomLabel');
    default: {
      const unreachable: never = cure;
      return unreachable;
    }
  }
}

/**
 * The spells this realm says would end that condition (`usedFor`). A realm
 * that answers for every spell and says none of them serves leaves the field
 * empty, which is the true answer: the gate beside it has already said the
 * book cannot cure this.
 */
function serving(spells: readonly SpellOption[], cure: Cure): SpellOption[] {
  return usedFor(spells, CURE_CONDITION[cure]);
}

/**
 * The cures as one row of the settings grid, a track each, drawn by both
 * settings forms. A field open to casting has no hint: the fieldset's note
 * already says when each is cast and that blank does nothing.
 *
 * **Each field offers only the spells the realm says end its own condition**
 * (todo 00). The first three drew the whole book before, so *Cure Poison* listed
 * every spell the character knows; blindness only looked filtered because its
 * gate closes more often. `spellServes` is the one reading, shared with the
 * item picker, and a spell the realm cannot place is offered by every field.
 *
 * A field is disabled — with the reason in its hint — when the character's
 * book has been read and the realm marks nothing in it as curing that
 * condition. Blindness, poison and a hold are the realm's own unambiguous marks;
 * disease is only the negative gate (`shared/spellcraft.ts` has the whole
 * argument), and everything stays enabled while the book is unread, because
 * "the client has not looked" is not "the character cannot".
 */
export default function CureFields({
  cures,
  onChange,
  spells,
  gates,
  namePrefix
}: CureFieldsProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="spells-cures">
      <legend>{t('settings.spells.cureLegend')}</legend>
      <p className="settings-note">{t('settings.spells.cureNote')}</p>
      <div className="settings-inline">
        {CURES.map((cure) => {
          const closed = gates !== null && !gates[cure];
          return (
            <SpellField
              disabled={closed}
              {...(closed ? { hint: t('settings.spells.cureClosedHint') } : {})}
              key={cure}
              label={labelOf(cure)}
              name={`${namePrefix}-cure-${cure}`}
              setting="automation.spells.cures"
              onChange={(value) => onChange({ ...cures, [cure]: value })}
              spells={serving(spells, cure)}
              value={cures[cure]}
            />
          );
        })}
      </div>
    </fieldset>
  );
}
