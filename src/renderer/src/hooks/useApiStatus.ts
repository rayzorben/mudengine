import { useEffect, useState } from 'react';

import { API_OFF, type ApiStatus } from '@shared/apiConfig';

/**
 * Where the control API answers, mirrored as `useUpdate` mirrors the update:
 * `getApi` covers the time before the first push, and a push that landed
 * while it was in flight is kept, since a push is never the older of the two.
 */
export function useApiStatus(): ApiStatus {
  const [status, setStatus] = useState<ApiStatus>(API_OFF);

  useEffect(() => {
    let live = true;
    let pushed = false;
    const off = window.mudengine.onApi((next) => {
      pushed = true;
      setStatus(next);
    });
    void window.mudengine.getApi().then((current) => {
      if (live && !pushed) setStatus(current);
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  return status;
}
