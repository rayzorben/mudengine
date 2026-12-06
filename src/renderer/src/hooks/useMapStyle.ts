/**
 * How every map draws its rooms (`ui.mapStyle`, user 2026-12-06): read by each
 * map surface from the options file, and switched from the palette by the
 * settings page's own path, the global draft saved whole with the one field
 * changed, as `useAlwaysUpdate` does. The file's push redraws every map.
 */
import { useCallback, useState } from 'react';

import { useConfig } from './useConfig';
import type { MapStyle } from '@shared/config';
import { errorMessage } from '@shared/values';

/** The style the options file names, for a surface that draws a map. */
export function useMapStyle(): MapStyle {
  return useConfig().config.ui.mapStyle;
}

export interface MapStylePick {
  mapStyle: MapStyle;
  /** Resolves to why the save was refused (main records it too), or null. */
  setMapStyle(style: MapStyle): Promise<string | null>;
}

/**
 * The palette's switch. The pick shows at once in the palette's own label
 * until the file says the same; a refused save goes back to what the file
 * says, and the caller says why where the player is looking.
 */
export function useMapStylePick(file: MapStyle): MapStylePick {
  const [picked, setPicked] = useState<MapStyle | null>(null);
  // The file caught up, or was changed since from the Settings page: it speaks again.
  if (picked !== null && picked === file) setPicked(null);
  const setMapStyle = useCallback(async (mapStyle: MapStyle): Promise<string | null> => {
    setPicked(mapStyle);
    const refused = await window.mudengine
      .settingsSnapshot()
      .then(({ global }) =>
        window.mudengine.saveGlobal({ ...global, ui: { ...global.ui, mapStyle } })
      )
      .catch((error: unknown) => errorMessage(error));
    if (refused !== null) setPicked(null);
    return refused;
  }, []);
  return { mapStyle: picked ?? file, setMapStyle };
}
