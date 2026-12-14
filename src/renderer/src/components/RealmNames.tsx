import EntityName, { type Inspect } from './EntityName';
import { NameList } from './Sentence';

/**
 * Realm names in a row, each one a control that opens its answer: the
 * monsters that drop an item, and the items a monster drops.
 */
export default function RealmNames({
  names,
  onName
}: {
  names: readonly string[];
  onName: Inspect | null;
}) {
  return (
    <dd>
      <NameList draw={(name) => <EntityName inspect={onName} name={name} />} items={names} />
    </dd>
  );
}
