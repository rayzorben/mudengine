/**
 * How much a figure last moved by, for the Self card's HP and mana. Nothing
 * until it has moved once while drawn.
 */
import { useEffect, useRef, useState } from 'react';

/** How much a figure last moved by, numbered so each move draws afresh; null before it has moved. */
export interface LastChange {
  by: number;
  count: number;
}

export function useLastChange(value: number | null): LastChange | null {
  const [change, setChange] = useState<LastChange | null>(null);
  const held = useRef(value);
  useEffect(() => {
    const before = held.current;
    held.current = value;
    if (before === null || value === null || before === value) return;
    setChange((last) => ({ by: value - before, count: (last?.count ?? 0) + 1 }));
  }, [value]);
  return change;
}
