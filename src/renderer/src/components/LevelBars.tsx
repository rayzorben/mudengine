/** How far up an order something is, as bars lit from the left: a monster's attack band. */
export default function LevelBars({ of, lit }: { of: number; lit: number }): React.JSX.Element {
  return (
    <span className="level-bars">
      {Array.from({ length: of }, (_, index) => (
        <i data-lit={index < lit ? '' : undefined} key={index} />
      ))}
    </span>
  );
}
