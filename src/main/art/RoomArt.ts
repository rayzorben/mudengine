/**
 * Every loaded character's room picture (todo 20261020-2015-01): a
 * `RoomArtKeeper` each, over the one shipped index, one art server client and
 * one store on disk for each stage: drawings, stills and idle loops.
 */
import type { CharacterState } from '../../shared/character';
import type { SessionId } from '../../shared/ipc';
import type { RoomArtSource, RoomArtView } from '../../shared/roomArt';
import type { LoopCache, PictureCache } from './pictureCache';
import { RoomArtKeeper } from './RoomArtKeeper';
import { SessionKeepers } from './SessionKeepers';
import type { ShippedRoomArt } from './ShippedRoomArt';

export interface RoomArtDeps {
  shipped: ShippedRoomArt;
  source: RoomArtSource;
  cache: PictureCache;
  stills: PictureCache;
  loops: LoopCache;
  /** `art.rooms`, read through. */
  enabled(): boolean;
  /** `art.roomDwellMs`, read through. */
  dwellMs(): number;
  publish(id: SessionId, view: RoomArtView): void;
  say(id: SessionId, message: string): void;
  record(id: SessionId, text: string): void;
}

export class RoomArt {
  private readonly keepers: SessionKeepers<RoomArtKeeper>;

  constructor(deps: RoomArtDeps) {
    this.keepers = new SessionKeepers(
      (id) =>
        new RoomArtKeeper({
          shipped: deps.shipped,
          source: deps.source,
          cache: deps.cache,
          stages: {
            stills: deps.stills,
            loops: deps.loops,
            dwellMs: () => deps.dwellMs(),
            record: (text) => deps.record(id, text)
          },
          enabled: () => deps.enabled(),
          publish: (view) => deps.publish(id, view),
          say: (message) => deps.say(id, message)
        })
    );
  }

  observe(id: SessionId, state: CharacterState): void {
    this.keepers.of(id).observe(state);
  }

  view(id: SessionId): RoomArtView {
    return this.keepers.of(id).current();
  }

  remove(id: SessionId): void {
    this.keepers.remove(id);
  }
}
