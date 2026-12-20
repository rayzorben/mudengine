import { useEffect, useState } from 'react';

import { errorMessage } from '@shared/values';

/** What a card asked main for: the last answer, whether an ask is out, and why the last one failed. */
export interface Loaded<T> {
  value: T | null;
  loading: boolean;
  failed: string | null;
}

/**
 * Asks `load` again whenever it or `key` changes, keeping the last answer
 * while the next is out, and drops an answer that arrives after a newer ask.
 */
export function useLoaded<T>(load: () => Promise<T | null>, key: string): Loaded<T> {
  const [value, setValue] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    setLoading(true);
    void load().then(
      (answer) => {
        if (stale) return;
        setValue(answer);
        setFailed(null);
        setLoading(false);
      },
      (error: unknown) => {
        if (stale) return;
        setFailed(errorMessage(error));
        setLoading(false);
      }
    );
    return () => {
      stale = true;
    };
  }, [load, key]);

  return { value, loading, failed };
}
