import { useCallback, useState } from 'react';

import { useConfig } from './useConfig';
import { errorMessage } from '@shared/values';

export interface AlwaysUpdate {
  always: boolean;
  /** Why the last change was not saved, as main said it, or null. */
  refusal: string | null;
  set(always: boolean): void;
}

/**
 * `updates.always` changed from outside the settings page, by the page's own
 * path: the global draft as main holds it now, with the one field changed,
 * saved whole. The pick shows at once and the options file's push confirms it.
 */
export function useAlwaysUpdate(): AlwaysUpdate {
  const { config } = useConfig();
  const [picked, setPicked] = useState<boolean | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  const set = useCallback((always: boolean): void => {
    setPicked(always);
    const save = async (): Promise<string | null> => {
      const { global } = await window.mudengine.settingsSnapshot();
      return window.mudengine.saveGlobal({ ...global, updates: { ...global.updates, always } });
    };
    // A call that never came back is a refusal too, said in its own words.
    void save()
      .catch((error: unknown) => errorMessage(error))
      .then((refused) => {
        setRefusal(refused);
        // A refused pick goes back to what the file says.
        if (refused !== null) setPicked(null);
      });
  }, []);

  return { always: picked ?? config.updates.always, refusal, set };
}
