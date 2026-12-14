/**
 * What every tab of a monster card is handed (`MobTabs`): the answer, the
 * names its rows can open, the realm, and the three controls a row may hold.
 */
import type { EffectNames } from './EffectRows';
import type { StripNames } from '../lib/itemStrip';
import type { ReferenceEntry } from '../lib/reference';
import type { RealmFamily } from '@shared/character';

export interface MobPaneProps {
  entry: Extract<ReferenceEntry, { kind: 'mob' }>;
  names: EffectNames;
  strip: StripNames;
  realm: RealmFamily | null;
  onRoom: ((map: number, room: number) => void) | null;
  onResize: (() => void) | null;
  onAsk: ((word: string) => void) | null;
}
