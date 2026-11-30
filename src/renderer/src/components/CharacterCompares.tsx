import MegamudCompare from './MegamudCompare';
import SaneDefaultsCompare from './SaneDefaultsCompare';

/**
 * The settings heading's buttons for the character on the page: Compare
 * Recommended Settings and Import From MegaMUD. Nothing while no character
 * is chosen.
 */
export default function CharacterCompares({
  session
}: {
  session: string | null;
}): React.JSX.Element | null {
  if (session === null) return null;
  return (
    <>
      <SaneDefaultsCompare session={session} />
      <MegamudCompare session={session} />
    </>
  );
}
