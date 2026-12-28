import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { compareSettings } from '../lib/comparedSettings';
import { keepFocus } from '../lib/focus';
import { grantWords } from '../lib/grantWords';
import { t } from '../lib/i18n';
import {
  changesOn,
  pagesOf,
  seenFields,
  settingOf,
  valueWords,
  type PlacedChange,
  type SeenField
} from '../lib/sanePlaces';
import type { SaneChange } from '@shared/saneDefaults';
import { sameJson } from '@shared/values';

/** The words that say where the offered values come from. */
export interface CompareWords {
  title: string;
  /** Said when nothing would change. */
  nothing: string;
  /** Under a field left as it is: the value offered, `recommended 50%`. */
  offeredIs(value: string): string;
}

export interface SettingsCompareDialogProps {
  words: CompareWords;
  /** What would change for the character, or why there is nothing to show. */
  offer: { changes: SaneChange[]; note?: string | null } | { why: string };
  /** Why the last write was refused, if it was. */
  error: string | null;
  /** Writes the settings at these paths into the character's file. */
  onAdopt(paths: string[]): void;
  onClose(): void;
}

/** A value as the page would show it, with the three that read as nothing named. */
function wordsFor(change: PlacedChange, value: unknown): string {
  if (change.field?.face === 'grant') return grantWords(value) ?? t('saneDefaults.none');
  const words = valueWords(change, value);
  if (words !== null) return words;
  if (typeof value === 'boolean') return value ? t('saneDefaults.on') : t('saneDefaults.off');
  return Array.isArray(value) ? t('saneDefaults.none') : t('saneDefaults.blank');
}

/** The character's settings form behind the dialog, drawn whole while it is open (`comparedSettings`). */
function useSeenFields(): SeenField[] {
  const [fields, setFields] = useState<SeenField[]>([]);
  useLayoutEffect(() => {
    const form = document.querySelector('form.settings-form');
    if (form === null) return;
    const read = (): void =>
      setFields((was) => {
        const next = seenFields(form);
        return sameJson(was, next) ? was : next;
      });
    read();
    // A section the form draws a moment later brings its fields with it.
    const watch = new MutationObserver(read);
    watch.observe(form, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  return fields;
}

/** A tick for several settings at once: on with all kept, off with none, between otherwise. */
function Tick({
  changes,
  left,
  label,
  onSet
}: {
  changes: readonly PlacedChange[];
  left: ReadonlySet<string>;
  label: string;
  onSet(paths: string[], keep: boolean): void;
}): React.JSX.Element {
  const kept = changes.filter((change) => !left.has(change.path)).length;
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current !== null) box.current.indeterminate = kept > 0 && kept < changes.length;
  }, [kept, changes.length]);
  return (
    <input
      aria-label={label}
      checked={kept === changes.length}
      onChange={(event) =>
        onSet(
          changes.map((change) => change.path),
          event.target.checked
        )
      }
      ref={box}
      type="checkbox"
    />
  );
}

/** One setting as its field on the page: the label, the control at the value kept, the other value under it. */
function SaneField({
  change,
  kept,
  offeredIs,
  onSet
}: {
  change: PlacedChange;
  kept: boolean;
  offeredIs: CompareWords['offeredIs'];
  onSet(paths: string[], keep: boolean): void;
}): React.JSX.Element {
  const shown = kept ? change.proposed : change.now;
  const other = wordsFor(change, kept ? change.now : change.proposed);
  return (
    <label
      className="settings-field sane-compare-field"
      data-face={change.field?.face}
      data-kept={kept ? 'true' : 'false'}
    >
      <span>
        <input
          checked={kept}
          onChange={(event) => onSet([change.path], event.target.checked)}
          type="checkbox"
        />
        {change.field?.label ?? change.path}
      </span>
      <output className="sane-compare-value">
        {change.field?.face === 'switch' && (
          <input
            aria-hidden="true"
            checked={shown === true}
            className="switch"
            readOnly
            tabIndex={-1}
            type="checkbox"
          />
        )}
        {wordsFor(change, shown)}
        <em className="hint">
          {kept ? t('saneDefaults.nowIs', { value: other }) : offeredIs(other)}
        </em>
      </output>
    </label>
  );
}

/**
 * Compare Recommended Settings and Import From MegaMUD, drawn like the
 * settings page they change (the user, 2026-11-30): a rail of the page's
 * sections, each with how many settings would change, and the chosen
 * section's fieldsets with each field at its offered value and the value now
 * under it. A tick on a field, a fieldset or a section keeps or leaves what is
 * under it. Nothing is written until the button is pressed; Escape and Cancel
 * write nothing.
 */
export default function SettingsCompareDialog({
  words,
  offer,
  error,
  onAdopt,
  onClose
}: SettingsCompareDialogProps): React.JSX.Element {
  const changes = useMemo(() => ('changes' in offer ? offer.changes : []), [offer]);
  // While it is open, the form behind it is drawn whole for it to read.
  useEffect(() => {
    compareSettings(changes.length > 0 ? changes.map((change) => settingOf(change.path)) : null);
    return () => compareSettings(null);
  }, [changes]);
  const fields = useSeenFields();
  const pages = useMemo(
    () =>
      pagesOf(fields, changes, t('saneDefaults.otherPage'), t('settings.remotes.playersLegend')),
    [fields, changes]
  );
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setChosen] = useState<string | null>(null);
  const page = pages.find((entry) => entry.id === chosen) ?? pages[0];
  const cancel = useRef<HTMLButtonElement>(null);
  const kept = changes.map((change) => change.path).filter((path) => !left.has(path));

  useEffect(() => {
    // After paint, so the surface exists to take it. The button that writes nothing.
    const id = window.requestAnimationFrame(() => cancel.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, []);

  const set = (paths: string[], keep: boolean): void =>
    setLeft((current) => {
      const next = new Set(current);
      for (const path of paths)
        if (keep) next.delete(path);
        else next.add(path);
      return next;
    });

  // On the body, as the hunt dialog is: the button that opens it sits in the settings heading,
  // whose own type and drag would otherwise reach in.
  return createPortal(
    <div className="palette-scrim sane-compare-scrim" data-panel-child role="presentation">
      <div
        aria-labelledby="sane-defaults-title"
        aria-modal="true"
        className="surface reset-prompt sane-compare-dialog"
        data-owns-keys
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        role="dialog"
      >
        <h2 id="sane-defaults-title">{words.title}</h2>
        {'why' in offer ? (
          <p className="settings-warn">{offer.why}</p>
        ) : page === undefined ? (
          <p className="settings-note">{words.nothing}</p>
        ) : (
          <div className="settings-body sane-compare">
            <ul className="settings-nav-sections">
              {pages.map((entry) => (
                <li className="sane-compare-page" key={entry.id}>
                  <Tick
                    changes={changesOn(entry)}
                    label={t('saneDefaults.keepAll', { name: entry.label })}
                    left={left}
                    onSet={set}
                  />
                  <button
                    className="settings-nav-section"
                    data-active={entry.id === page.id ? 'true' : 'false'}
                    data-section={entry.id}
                    onClick={() => setChosen(entry.id)}
                    onMouseDown={keepFocus}
                    type="button"
                  >
                    {entry.label}
                    <span className="sane-compare-count">{changesOn(entry).length}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="settings-form">
              <div className="settings-section" data-section={page.id}>
                {page.groups.map((group) => {
                  const drawn = (
                    <div className="settings-inline">
                      {group.changes.map((change) => (
                        <SaneField
                          change={change}
                          kept={!left.has(change.path)}
                          key={change.path}
                          offeredIs={words.offeredIs}
                          onSet={set}
                        />
                      ))}
                    </div>
                  );
                  return group.legend === '' ? (
                    <div className="sane-compare-loose" key="">
                      {drawn}
                    </div>
                  ) : (
                    <fieldset className="settings-menus" key={group.legend}>
                      <legend className="sane-compare-legend">
                        <Tick
                          changes={group.changes}
                          label={t('saneDefaults.keepAll', { name: group.legend })}
                          left={left}
                          onSet={set}
                        />
                        {group.legend}
                      </legend>
                      {drawn}
                    </fieldset>
                  );
                })}
              </div>
            </div>
          </div>
        )}
        {'changes' in offer && typeof offer.note === 'string' && (
          <p className="settings-note" data-compare-note>
            {offer.note}
          </p>
        )}
        {error !== null && <p className="settings-warn">{error}</p>}
        <div className="reset-actions">
          {changes.length > 0 && (
            <span className="hint sane-compare-kept">
              {t('saneDefaults.kept', { count: kept.length, total: changes.length })}
            </span>
          )}
          <button
            className="quiet"
            onClick={onClose}
            onMouseDown={keepFocus}
            ref={cancel}
            type="button"
          >
            {t('saneDefaults.cancel')}
          </button>
          {kept.length > 0 && (
            <button
              className="primary"
              onClick={() => onAdopt(kept)}
              onMouseDown={keepFocus}
              type="button"
            >
              {t('saneDefaults.adopt')}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
