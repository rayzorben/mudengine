/**
 * Every loaded character's portrait (todo 20261019-0931-01): a `PortraitKeeper`
 * each, made the first time its state or its panel is seen and put down with
 * its session, over one art server client and one store on disk, and with it
 * a `LivingKeeper` for the film still and idle loop its portraits become.
 */
import type { CharacterState } from '../../shared/character';
import type { SessionId } from '../../shared/ipc';
import type {
  LivingSource,
  PortraitChange,
  PortraitSource,
  PortraitView
} from '../../shared/portrait';
import { closestKept, type FilmFacts } from './filmFacts';
import { LivingKeeper } from './LivingKeeper';
import type { LastPortrait, LoopCache, Picture, PictureCache } from './pictureCache';
import { PortraitKeeper } from './PortraitKeeper';
import { SessionKeepers } from './SessionKeepers';

export interface PortraitsDeps {
  source: PortraitSource & LivingSource;
  cache: PictureCache;
  /** Film stills, under the hash of the portrait each was made from. */
  films: PictureCache;
  /** Idle loops, the same. */
  loops: LoopCache;
  /** The facts each kept film was drawn from, for the closest to stand in. */
  filmFacts: FilmFacts;
  /** The character's own record of its last portrait. */
  lastFor(id: SessionId): LastPortrait;
  enabled(): boolean;
  /** The least time between one character's new drawings. */
  everyMs(): number;
  publish(id: SessionId, change: PortraitChange): void;
  say(id: SessionId, message: string): void;
  record(id: SessionId, text: string): void;
}

export class Portraits {
  private readonly keepers: SessionKeepers<PortraitKeeper>;

  constructor(deps: PortraitsDeps) {
    this.keepers = new SessionKeepers(
      (id) =>
        new PortraitKeeper({
          source: deps.source,
          cache: deps.cache,
          last: deps.lastFor(id),
          enabled: () => deps.enabled(),
          everyMs: () => deps.everyMs(),
          publish: (change) => deps.publish(id, change),
          say: (message) => deps.say(id, message),
          record: (text) => deps.record(id, text),
          standIn: (facts, hash) =>
            closestKept(
              {
                films: deps.films,
                loops: deps.loops,
                filmFacts: deps.filmFacts,
                record: (text) => deps.record(id, text)
              },
              facts,
              hash
            ),
          living: (shown, track) =>
            new LivingKeeper(
              {
                source: deps.source,
                films: deps.films,
                loops: deps.loops,
                filmFacts: deps.filmFacts,
                enabled: () => deps.enabled(),
                record: (text) => deps.record(id, text),
                track
              },
              shown
            )
        })
    );
  }

  observe(id: SessionId, state: CharacterState): void {
    this.keepers.of(id).observe(state);
  }

  view(id: SessionId): PortraitView {
    return this.keepers.of(id).current();
  }

  /** The picture shown for a character already kept, or null. */
  picture(id: SessionId): Picture | null {
    return this.keepers.get(id)?.picture() ?? null;
  }

  remove(id: SessionId): void {
    this.keepers.remove(id);
  }
}
