/**
 * The faces of a looked-up thing's answer as a row of pills, the Player
 * flyout's register: an item's Stats, Get and Auto, a monster's Monster and
 * Settings. One is tonal, and a face may carry a note after its word.
 */
import type { ReactNode } from 'react';

import { keepFocus } from '../lib/focus';

export interface FaceTab<F extends string> {
  id: F;
  label: string;
  /** After the word: how many ways the Get face lists, the dot that says a rule is set. */
  note?: ReactNode;
}

export default function FaceTabs<F extends string>({
  faces,
  face,
  onFace
}: {
  faces: ReadonlyArray<FaceTab<F>>;
  face: F;
  onFace(face: F): void;
}): React.JSX.Element {
  return (
    <div className="crumbs item-faces" role="tablist">
      {faces.map((each) => (
        <button
          aria-selected={face === each.id}
          className="crumb"
          data-active={face === each.id ? 'true' : 'false'}
          data-tab={each.id}
          key={each.id}
          onClick={() => onFace(each.id)}
          onMouseDown={keepFocus}
          role="tab"
          type="button"
        >
          {each.label}
          {each.note}
        </button>
      ))}
    </div>
  );
}
