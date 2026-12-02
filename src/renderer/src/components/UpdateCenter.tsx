import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

import UpdatePanel from './UpdatePanel';
import { UpdateContext, useUpdateCenterState } from '../hooks/useUpdateCenter';

/**
 * Provides the window's update state to everything under it and draws its one
 * panel. The panel is on the body, as the hunt dialog is, so it lies over the
 * settings page when that page's button opened it.
 */
export default function UpdateCenter({ children }: { children: ReactNode }): React.JSX.Element {
  const center = useUpdateCenterState();
  const { state, panel } = center;
  return (
    <UpdateContext.Provider value={center}>
      {children}
      {state !== null &&
        panel !== null &&
        createPortal(
          <UpdatePanel
            always={panel.always}
            onCheck={center.recheck}
            onChoose={center.choose}
            onClose={center.close}
            onRestart={center.restart}
            state={state}
          />,
          document.body
        )}
    </UpdateContext.Provider>
  );
}
