import EntityName from './EntityName';
import { NameList } from './Sentence';
import { countedLabel } from '@shared/items';

export interface CountedNamesProps {
  items: ReadonlyArray<{ name: string; count: number }>;
  /** Opens an item's card beside its name. */
  inspect: ((name: string, anchor: HTMLElement) => void) | undefined;
}

/** Piles as the server lists them (`2 bone key, torch`), each name opening its card. */
export default function CountedNames({ items, inspect }: CountedNamesProps): React.JSX.Element {
  return (
    <NameList
      draw={(pile) => (
        <EntityName inspect={inspect} name={pile.name}>
          {countedLabel(pile)}
        </EntityName>
      )}
      items={items}
    />
  );
}
