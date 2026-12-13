/**
 * A card that threw while drawing, in its own place: the card's frame, so it
 * can still be moved, closed or docked, with what broke and a button to draw
 * it again. The rest of the window carries on. See `ErrorBoundary`.
 */
import { cardLabel, type CardId } from '../lib/cards';
import { t } from '../lib/i18n';
import BentoCard, { type CardChrome } from './BentoCard';

interface CardFaultProps {
  id: CardId;
  chrome: CardChrome;
  message: string;
  retry: () => void;
}

function CardFault({ id, chrome, message, retry }: CardFaultProps) {
  return (
    <BentoCard {...chrome} className="card-fault" scroll title={cardLabel(id)}>
      <div className="card-fault-body" role="alert">
        <p>{t('cards.fault.body')}</p>
        <pre>{message}</pre>
        <button type="button" onClick={retry}>
          {t('cards.fault.retry')}
        </button>
      </div>
    </BentoCard>
  );
}

export default CardFault;
