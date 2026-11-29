/**
 * Vital Colors (`ui.rewrites.bands`), one fieldset for the character form and
 * the options page, under Rewrites after Your Designs: the colour a health or mana figure wears
 * on every line the client draws, by its share of the maximum.
 */
import AddButton from './AddButton';
import Icon from './Icon';
import { NumberField, SelectField } from './FormField';
import { t } from '../lib/i18n';
import { fractionOf, percentOf } from '../lib/form';
import type { RewritesUiConfig } from '@shared/config';
import { ANSI_COLOURS, isAnsiColour, type ColourBand } from '@shared/template';

export interface VitalColorsFieldsetProps {
  bands: RewritesUiConfig['bands'];
  onChange(bands: RewritesUiConfig['bands']): void;
  /** The stem every control's name is built from, so two pages never share an id. */
  idPrefix: string;
}

/** The palette's own names: closed vocabulary, so the words stay in code. */
const COLOUR_OPTIONS = ANSI_COLOURS.map((colour) => ({ value: colour, label: colour }));

export default function VitalColorsFieldset({
  bands,
  onChange,
  idPrefix
}: VitalColorsFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="rewrites-colors">
      <legend>{t('settings.rewrites.bandsLegend')}</legend>
      <p className="settings-note">{t('settings.rewrites.bandsNote')}</p>
      <Bands
        bands={bands.hp}
        idPrefix={`${idPrefix}-hp`}
        label={t('settings.rewrites.bandsHp')}
        onChange={(hp) => onChange({ ...bands, hp })}
      />
      <Bands
        bands={bands.mana}
        idPrefix={`${idPrefix}-mana`}
        label={t('settings.rewrites.bandsMana')}
        onChange={(mana) => onChange({ ...bands, mana })}
      />
    </fieldset>
  );
}

/**
 * One vital's bands, each a floor and a colour with a remove beside them — a
 * control row, not a field grid, because a button dressed as a field would
 * have the label removing the band. The sentence about them is written out
 * rather than hung off a mark: a mark nothing points at describes nothing.
 */
function Bands({
  bands,
  idPrefix,
  label,
  onChange
}: {
  bands: readonly ColourBand[];
  idPrefix: string;
  label: string;
  onChange(next: ColourBand[]): void;
}): React.JSX.Element {
  return (
    <>
      <span className="settings-label">{label}</span>
      {bands.map((band, index) => (
        <div className="settings-control-row statline-band" key={index}>
          <NumberField
            label={t('settings.rewrites.bandFromLabel')}
            name={`${idPrefix}-band-${index}-from`}
            onChange={(typed) =>
              onChange(
                bands.map((entry, at) =>
                  at === index ? { ...entry, atLeast: fractionOf(typed) } : entry
                )
              )
            }
            value={percentOf(band.atLeast)}
          />
          <SelectField
            label={t('settings.rewrites.bandColourLabel')}
            name={`${idPrefix}-band-${index}-colour`}
            onChange={(colour) => {
              if (!isAnsiColour(colour)) return;
              onChange(bands.map((entry, at) => (at === index ? { ...entry, colour } : entry)));
            }}
            options={COLOUR_OPTIONS}
            value={band.colour}
          />
          <button
            aria-label={t('settings.rewrites.bandRemoveAria', { number: index + 1 })}
            className="quiet"
            onClick={() => onChange(bands.filter((_, at) => at !== index))}
            type="button"
          >
            <Icon name="close" /> {t('settings.rewrites.bandRemove')}
          </button>
        </div>
      ))}
      <AddButton
        label={t('settings.rewrites.addBand')}
        onClick={() => onChange([...bands, { atLeast: 0, colour: 'white' }])}
      />
    </>
  );
}
