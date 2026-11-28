import { useState } from 'react';

import HuntDialog from './HuntDialog';
import type { HuntPlanStore } from '../lib/huntPlanStore';
import { t } from '../lib/i18n';
import type { HuntData } from '@shared/huntData';
import type { HuntFound } from '@shared/huntFacts';

/** One thing read off a pasted sheet, in the words the sheet prints it. */
function foundWord(D: HuntData, found: HuntFound): string {
  switch (found.kind) {
    case 'level':
      return t('cards.hunting.paste.found.level', { level: found.level });
    case 'class':
      return D.classes.find((one) => one.n === found.cls)?.name ?? '';
    case 'race':
      return D.races.find((one) => one.n === found.race)?.name ?? '';
    case 'worn':
      return t('cards.hunting.paste.found.worn', { count: found.count });
    case 'stats':
      return t('cards.hunting.paste.found.stats');
    case 'weight':
      return t('cards.hunting.paste.found.weight', { current: found.current, max: found.max });
    case 'hits':
      return t('cards.hunting.paste.found.hits', { max: found.max });
    case 'armour':
      return t('cards.hunting.paste.found.armour', { ac: found.ac, dr: found.dr });
    case 'magicRes':
      return t('cards.hunting.paste.found.magicRes', { value: found.value });
    case 'mana':
      return t('cards.hunting.paste.found.mana', { max: found.max });
    case 'spellcasting':
      return t('cards.hunting.paste.found.spellcasting', { value: found.value });
    case 'attack':
      return t('cards.hunting.paste.found.attack', {
        accuracy: found.accuracy,
        min: found.min,
        max: found.max,
        crits: found.crits
      });
    case 'smash':
      return t('cards.hunting.method.smash');
    case 'martial':
      return t('cards.hunting.paste.found.martial', {
        attack: found.attack,
        min: found.min,
        max: found.max,
        accuracy: found.accuracy
      });
    case 'prev':
      return t('cards.hunting.paste.found.prev', { value: found.value });
    default: {
      const unhandled: never = found;
      return String(unhandled);
    }
  }
}

type Read = { found: readonly HuntFound[]; missing: readonly string[] } | null;

export interface HuntPasteDialogProps {
  store: HuntPlanStore;
  data: HuntData;
  onClose(): void;
}

/**
 * A saved character's sheet, pasted from the game: `stat`, the inventory and
 * `st a` for a monster. What was read is said back, with any worn item the
 * world database does not hold. The character on the tab has no paste, since
 * its sheet is read from the game as it is played.
 */
export default function HuntPasteDialog({ store, data, onClose }: HuntPasteDialogProps) {
  const [text, setText] = useState('');
  const [read, setRead] = useState<Read>(null);
  return (
    <HuntDialog onClose={onClose} title={t('cards.hunting.paste.title')}>
      <textarea
        aria-label={t('cards.hunting.paste.title')}
        className="hunt-paste"
        onChange={(event) => setText(event.target.value)}
        placeholder={t('cards.hunting.paste.placeholder')}
        spellCheck={false}
        value={text}
      />
      <div className="hunt-form-row">
        <button
          className="primary"
          data-action="hunt-read-paste"
          onClick={() => setRead(store.paste(text))}
          type="button"
        >
          {t('cards.hunting.paste.read')}
        </button>
        {read !== null && (
          <span data-paste={read.found.length > 0 ? 'read' : 'nothing'} role="status">
            {read.found.length === 0
              ? t('cards.hunting.paste.nothing')
              : t('cards.hunting.paste.readBack', {
                  found: read.found
                    .map((one) => foundWord(data, one))
                    .filter((word) => word !== '')
                    .join(', ')
                })}
            {read.missing.length > 0 &&
              ` ${t('cards.hunting.sheet.missing', { names: read.missing.join(', ') })}`}
          </span>
        )}
      </div>
      <p className="quiet-note">{t('cards.hunting.paste.replaces')}</p>
    </HuntDialog>
  );
}
