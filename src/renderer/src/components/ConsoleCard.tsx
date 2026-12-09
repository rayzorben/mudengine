import BentoCard, { type CardChrome } from './BentoCard';
import { t } from '../lib/i18n';

/**
 * The console as a card on the card desktop: the card's heading, grip and
 * controls, and an empty body the terminal stack is drawn over
 * (`useConsoleSlot`). The terminals stay where they were mounted, so nothing
 * here holds them. Not copyable: the console has its own selection and copy.
 */
export default function ConsoleCard(chrome: CardChrome) {
  return (
    <BentoCard
      {...chrome}
      className="console-card"
      copyable={false}
      paned
      title={t('cards.console.title')}
    >
      <div className="console-slot" data-console-slot="true" />
    </BentoCard>
  );
}
