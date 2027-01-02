/**
 * What Goes First (Ray, 2027-01-02): the order the round's one cast is offered
 * in, drawn by the character form and the options page. The emergency heal
 * heads the list and has no grip, since nothing goes before it; the rows under
 * it are dragged, or moved by the arrow keys. The cures are one row until they
 * are split. Each value is as the page holds it, a percent for a share.
 */
import { curesOf, isCure, joinCures, splitCures, type CastRow } from '@shared/castOrder';
import type { VitalsUiConfig } from '@shared/config';
import { useRowReorder } from '../hooks/useRowReorder';
import { barOf, figureOf } from '../lib/form';
import { t } from '../lib/i18n';
import { NumberField } from './FormField';
import Icon, { type IconName } from './Icon';
import RowGrip from './RowGrip';

/** The order, and the emergency heal's two lines as typed. */
export interface CastOrderValues {
  castOrder: readonly CastRow[];
  emergencyRounds: string;
  emergencyBelow: string | number;
}

export interface CastOrderFieldsetProps {
  /** With the ordinary heal's thresholds, for its row's own words. */
  values: CastOrderValues & { healBelow: string | number; healTo: string | number };
  onChange(change: Partial<CastOrderValues>): void;
  bands: VitalsUiConfig['hp'];
  /** The character's maximum, for the figure beside the share; absent on the options page. */
  hpMax?: number | null;
  namePrefix: string;
}

export default function CastOrderFieldset({
  values,
  onChange,
  bands,
  hpMax,
  namePrefix
}: CastOrderFieldsetProps): React.JSX.Element {
  const { castOrder: order, emergencyRounds, emergencyBelow, healBelow, healTo } = values;
  const onOrder = (castOrder: CastRow[]): void => onChange({ castOrder });
  const reorder = useRowReorder(order, onOrder);
  const share = Number.parseInt(String(emergencyBelow), 10) || 0;
  const split = order.some(isCure);
  const noteOf = (row: CastRow): string | null => {
    if (row === 'blessings') return t('settings.spells.castRowBlessingsNote');
    if (row === 'cures') return split ? null : t('settings.spells.castRowCuresNote');
    if (row !== 'heal') return null;
    return Number(healBelow) > 0
      ? t('settings.spells.castRowHealNote', {
          below: healBelow,
          to: Math.max(Number(healTo), Number(healBelow))
        })
      : t('settings.spells.castRowHealOff');
  };
  return (
    <fieldset className="settings-menus" data-fieldset="spells-order">
      <legend>{t('settings.spells.castOrderLegend')}</legend>
      <p className="settings-note">{t('settings.spells.castOrderNote')}</p>
      <div className="cast-row cast-row-emergency" data-cast="emergency">
        <span className="cast-place">1</span>
        <Icon name="alertTriangle" />
        <div className="cast-row-words">
          <strong>{t('settings.spells.emergencyTitle')}</strong>
          <span className="quiet-note">{t('settings.spells.emergencyNote')}</span>
        </div>
        <div className="settings-inline">
          <NumberField
            hint={t('settings.spells.emergencyRoundsHint')}
            label={t('settings.spells.emergencyRoundsLabel')}
            name={`${namePrefix}emergency-rounds`}
            onChange={(typed) => onChange({ emergencyRounds: typed })}
            setting="automation.spells.emergencyRounds"
            value={emergencyRounds}
          />
          <NumberField
            bar={barOf(share, bands)}
            {...(hpMax === undefined ? {} : { figure: figureOf(share, hpMax) })}
            hint={t('settings.spells.emergencyBelowHint')}
            label={t('settings.spells.emergencyBelowLabel')}
            name={`${namePrefix}emergency-below`}
            onChange={(typed) => onChange({ emergencyBelow: typed })}
            setting="automation.spells.emergencyBelow"
            value={emergencyBelow}
          />
        </div>
      </div>
      <ul
        className="settings-steps cast-order"
        data-setting="automation.spells.castOrder"
        {...reorder.listProps}
      >
        {order.map((row, index) => {
          const note = noteOf(row);
          const name = nameOf(row, split);
          return (
            <li
              className="cast-row"
              data-cast={lookOf(row).tone}
              key={index}
              {...reorder.rowProps(index)}
            >
              <span className="cast-place">{index + 2}</span>
              <Icon name={lookOf(row).icon} />
              <div className="cast-row-words">
                <strong>{name}</strong>
                {note !== null && <span className="quiet-note">{note}</span>}
              </div>
              {row === 'cures' && curesOf(row, order).length > 1 && (
                <button className="quiet" onClick={() => onOrder(splitCures(order))} type="button">
                  {t('settings.spells.castOrderSplit')}
                </button>
              )}
              {isCure(row) && order.findIndex(isCure) === index && (
                <button className="quiet" onClick={() => onOrder(joinCures(order))} type="button">
                  {t('settings.spells.castOrderJoin')}
                </button>
              )}
              <RowGrip
                handlers={reorder.grip(index)}
                label={t('settings.spells.castOrderGripAria', { row: name })}
                title={t('settings.spells.castOrderGripTitle')}
              />
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

/** A row's colour, by what it casts, and its glyph. */
function lookOf(row: CastRow): { tone: 'heal' | 'bless' | 'cure'; icon: IconName } {
  if (row === 'heal') return { tone: 'heal', icon: 'heart' };
  if (row === 'blessings') return { tone: 'bless', icon: 'sparkle' };
  return { tone: 'cure', icon: 'flask' };
}

function nameOf(row: CastRow, split: boolean): string {
  switch (row) {
    case 'cures':
      return split ? t('settings.spells.castRowCuresRest') : t('settings.spells.castRowCures');
    case 'blindness':
      return t('settings.spells.cureBlindnessLabel');
    case 'poison':
      return t('settings.spells.curePoisonLabel');
    case 'disease':
      return t('settings.spells.cureDiseaseLabel');
    case 'freedom':
      return t('settings.spells.cureFreedomLabel');
    case 'blessings':
      return t('settings.spells.castRowBlessings');
    case 'heal':
      return t('settings.spells.castRowHeal');
    default: {
      const unreachable: never = row;
      return unreachable;
    }
  }
}
