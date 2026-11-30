/**
 * Vital Colors (`ui.rewrites.bands`), one fieldset for the character form and
 * the options page, under Rewrites after Your Designs: the colour a health or mana figure wears
 * on every line the client draws, by its share of the maximum.
 */
import AddButton from './AddButton';
import Icon from './Icon';
import NumberInput from './NumberInput';
import { t } from '../lib/i18n';
import { fractionOf, percentOf } from '../lib/form';
import type { RewritesUiConfig } from '@shared/config';
import { ANSI_COLOURS, isAnsiColour, type AnsiColour, type ColourBand } from '@shared/template';
import type { TerminalPalette } from '@shared/themes';

export interface VitalColorsFieldsetProps {
  bands: RewritesUiConfig['bands'];
  onChange(bands: RewritesUiConfig['bands']): void;
  /** The console's colours, for the swatch beside each band's choice. */
  palette: TerminalPalette;
  /** The stem every control's name is built from, so two pages never share an id. */
  idPrefix: string;
}

/**
 * The palette's own names as words: `brightGreen` is drawn "bright green".
 * Closed vocabulary, so the words stay in code.
 */
function colourWord(colour: AnsiColour): string {
  return colour.replace(/[A-Z]/g, (capital) => ` ${capital.toLowerCase()}`);
}

export default function VitalColorsFieldset({
  bands,
  onChange,
  palette,
  idPrefix
}: VitalColorsFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="rewrites-colors">
      <legend>{t('settings.rewrites.bandsLegend')}</legend>
      <p className="settings-note">{t('settings.rewrites.bandsNote')}</p>
      <p className="settings-note">{t('settings.rewrites.bandsBarsNote')}</p>
      <Bands
        bands={bands.hp}
        idPrefix={`${idPrefix}-hp`}
        label={t('settings.rewrites.bandsHp')}
        onChange={(hp) => onChange({ ...bands, hp })}
        palette={palette}
      />
      <Bands
        bands={bands.mana}
        idPrefix={`${idPrefix}-mana`}
        label={t('settings.rewrites.bandsMana')}
        onChange={(mana) => onChange({ ...bands, mana })}
        palette={palette}
      />
    </fieldset>
  );
}

/**
 * One vital's bands under a subhead: the column headings drawn once, then a
 * row per band of a floor, a colour with its swatch and a remove at the end,
 * as the alert rows are drawn.
 */
function Bands({
  bands,
  idPrefix,
  label,
  onChange,
  palette
}: {
  bands: readonly ColourBand[];
  idPrefix: string;
  label: string;
  onChange(next: ColourBand[]): void;
  palette: TerminalPalette;
}): React.JSX.Element {
  const set = (index: number, change: Partial<ColourBand>): void =>
    onChange(bands.map((entry, at) => (at === index ? { ...entry, ...change } : entry)));
  return (
    <>
      <h4 className="settings-subhead">{label}</h4>
      {bands.length > 0 && (
        <ul className="vital-bands">
          {/* Hidden from assistive technology: each control names its own row. */}
          <li aria-hidden="true" className="vital-band-heading">
            <span>{t('settings.rewrites.bandFromLabel')}</span>
            <span>{t('settings.rewrites.bandColourLabel')}</span>
          </li>
          {bands.map((band, index) => (
            <li key={index}>
              <NumberInput
                ariaLabel={`${label}: ${t('settings.rewrites.bandFromLabel')} ${index + 1}`}
                name={`${idPrefix}-band-${index}-from`}
                onChange={(typed) => set(index, { atLeast: fractionOf(typed) })}
                unit="percent"
                value={percentOf(band.atLeast)}
              />
              <span className="vital-band-colour">
                <span
                  aria-hidden="true"
                  className="vital-band-swatch"
                  style={{ background: palette[band.colour] }}
                />
                <select
                  aria-label={`${label}: ${t('settings.rewrites.bandColourLabel')} ${index + 1}`}
                  name={`${idPrefix}-band-${index}-colour`}
                  onChange={(event) => {
                    const colour = event.target.value;
                    if (isAnsiColour(colour)) set(index, { colour });
                  }}
                  value={band.colour}
                >
                  {ANSI_COLOURS.map((colour) => (
                    <option key={colour} value={colour}>
                      {colourWord(colour)}
                    </option>
                  ))}
                </select>
              </span>
              <button
                aria-label={t('settings.rewrites.bandRemoveAria', { number: index + 1 })}
                className="quiet"
                onClick={() => onChange(bands.filter((_, at) => at !== index))}
                title={t('settings.rewrites.bandRemoveAria', { number: index + 1 })}
                type="button"
              >
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <AddButton
        label={t('settings.rewrites.addBand')}
        onClick={() => onChange([...bands, { atLeast: 0, colour: 'white' }])}
      />
    </>
  );
}
