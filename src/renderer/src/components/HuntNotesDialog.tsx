import HuntDialog from './HuntDialog';
import { t } from '../lib/i18n';

/**
 * How the Hunting card's figures are made and where they can be wrong: what
 * is priced, what the figures were checked against, and what is left out.
 * Each line is one fact a player can hold a figure up to.
 */
export default function HuntNotesDialog({ onClose }: { onClose(): void }) {
  return (
    <HuntDialog onClose={onClose} title={t('cards.hunting.notes.title')}>
      <section className="hunt-notes">
        <h3>{t('cards.hunting.notes.priced.heading')}</h3>
        <ul>
          <li>{t('cards.hunting.notes.priced.blows')}</li>
          <li>{t('cards.hunting.notes.priced.spells')}</li>
          <li>{t('cards.hunting.notes.priced.taken')}</li>
          <li>{t('cards.hunting.notes.priced.hour')}</li>
          <li>{t('cards.hunting.notes.priced.method')}</li>
          <li>{t('cards.hunting.notes.priced.loops')}</li>
          <li>{t('cards.hunting.notes.priced.dying')}</li>
          <li>{t('cards.hunting.notes.priced.party')}</li>
        </ul>
        <h3>{t('cards.hunting.notes.checked.heading')}</h3>
        <ul>
          <li>{t('cards.hunting.notes.checked.monsters')}</li>
          <li>{t('cards.hunting.notes.checked.sheet')}</li>
          <li>{t('cards.hunting.notes.checked.measured')}</li>
          <li>{t('cards.hunting.notes.checked.error')}</li>
        </ul>
        <h3>{t('cards.hunting.notes.wrong.heading')}</h3>
        <ul>
          <li>{t('cards.hunting.notes.wrong.way')}</li>
          <li>{t('cards.hunting.notes.wrong.walkIn')}</li>
          <li>{t('cards.hunting.notes.wrong.drag')}</li>
          <li>{t('cards.hunting.notes.wrong.mates')}</li>
          <li>{t('cards.hunting.notes.wrong.items')}</li>
          <li>{t('cards.hunting.notes.wrong.search')}</li>
          <li>{t('cards.hunting.notes.wrong.self')}</li>
        </ul>
      </section>
    </HuntDialog>
  );
}
