/**
 * The Rewrites section on both settings pages: the designs this player
 * keeps, as a list with a switch, a name and what each draws, and an editor
 * behind each row (`RewriteEditor`), then the colours a vital wears
 * (`VitalColorsFieldset`). `mudengine-settings` § The Rewrites section is a
 * list, and a design opens in an editor.
 */
import { useCallback, useRef, useState } from 'react';

import AddButton from './AddButton';
import Icon from './Icon';
import VitalColorsFieldset from './VitalColorsFieldset';
import RewriteEditor, { ENTITY_WORD, shippedTemplate } from './RewriteEditor';
import { t } from '../lib/i18n';
import type { RewritesUiConfig } from '@shared/config';
import { withEnabled, type RewriteDesign } from '@shared/rewrites';
import type { StatlineFigures } from '@shared/statline';
import type { TerminalPalette } from '@shared/themes';

export interface RewritesDesignerProps {
  value: RewritesUiConfig;
  onChange(next: RewritesUiConfig): void;
  palette: TerminalPalette;
  /** The character's own figures for the preview, or null for the sample. */
  figures: StatlineFigures | null;
  /** The stem every control's name is built from, so two pages never share an id. */
  idPrefix: string;
}

/** What a new design starts as: the pack, since it shows the most of what the grammar does. */
function freshDesign(): RewriteDesign {
  return { name: '', entity: 'inventory', enabled: false, template: shippedTemplate('inventory') };
}

export default function RewritesDesigner({
  value,
  onChange,
  palette,
  figures,
  idPrefix
}: RewritesDesignerProps): React.JSX.Element {
  const [editing, setEditing] = useState<number | null>(null);
  /** The control that opened the editor, handed the caret back when it closes. */
  const opener = useRef<HTMLElement | null>(null);

  const designs = value.designs;
  const setDesigns = (next: RewriteDesign[]): void => onChange({ ...value, designs: next });

  const open = (index: number, from: HTMLElement | null): void => {
    opener.current = from;
    setEditing(index);
  };
  const close = useCallback(() => {
    setEditing(null);
    // A dialog drawn over a dialog hands the caret back to the one that
    // asked: the row's pencil, if it is still on screen.
    const back = opener.current;
    opener.current = null;
    if (back !== null && back.isConnected) back.focus();
  }, []);

  const add = (event: React.MouseEvent<HTMLButtonElement>): void => {
    setDesigns([...designs, freshDesign()]);
    open(designs.length, event.currentTarget);
  };
  const remove = (index: number): void => {
    if (editing === index) setEditing(null);
    setDesigns(designs.filter((_, at) => at !== index));
  };

  const edited = editing === null ? undefined : designs[editing];

  return (
    <>
      <fieldset className="settings-menus" data-fieldset="rewrites-designs">
        <legend>{t('settings.rewrites.listLegend')}</legend>
        <p className="settings-note">{t('settings.rewrites.note')}</p>
        {designs.length === 0 ? (
          <p className="settings-note">{t('settings.rewrites.empty')}</p>
        ) : (
          <ul className="settings-loops rewrite-list">
            {designs.map((design, index) => {
              const name = design.name.length > 0 ? design.name : ENTITY_WORD[design.entity];
              return (
                <li data-on={design.enabled ? 'true' : 'false'} key={index}>
                  <input
                    aria-label={t('settings.rewrites.enabledAria', { name })}
                    checked={design.enabled}
                    className="switch"
                    onChange={(event) =>
                      setDesigns(withEnabled(designs, index, event.target.checked))
                    }
                    type="checkbox"
                  />
                  <span className="rewrite-name">{name}</span>
                  <span className="hint">{ENTITY_WORD[design.entity]}</span>
                  <button
                    aria-label={t('settings.rewrites.editAria', { name })}
                    className="quiet"
                    onClick={(event) => open(index, event.currentTarget)}
                    title={t('settings.rewrites.editTitle')}
                    type="button"
                  >
                    <Icon name="edit" />
                  </button>
                  <button
                    aria-label={t('settings.rewrites.removeAria', { name })}
                    className="quiet"
                    onClick={() => remove(index)}
                    title={t('settings.rewrites.removeTitle')}
                    type="button"
                  >
                    <Icon name="close" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <AddButton keepsFocus label={t('settings.rewrites.add')} onClick={add} />
      </fieldset>

      <VitalColorsFieldset
        bands={value.bands}
        idPrefix={idPrefix}
        onChange={(bands) => onChange({ ...value, bands })}
        palette={palette}
      />

      {editing !== null && edited !== undefined && (
        <RewriteEditor
          bands={value.bands}
          figures={figures}
          idPrefix={`${idPrefix}-${editing}`}
          onChange={(next) =>
            setDesigns(designs.map((design, at) => (at === editing ? next : design)))
          }
          onClose={close}
          palette={palette}
          value={edited}
        />
      )}
    </>
  );
}
