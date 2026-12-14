/**
 * One character's living portrait (todo 20261209-1200-01): once its portrait
 * is drawn and shown, the film still made from the same facts, then the idle
 * loop made from that still, then its attack and cast clips (todo
 * 20261212-0111-01), each from disk when kept there, else asked of the art
 * server, which draws them on another machine one at a time. Asked
 * once for each drawn portrait; new facts stop what is under way, and the
 * portrait drawn for them starts it again. While a stand-in's loop plays
 * (todo 20261210-2329-01), the film still waits for its own loop.
 */
import {
  ACTION_CLIPS,
  type ActionClip,
  type LivingSource,
  type LivingStage,
  type PortraitAsker,
  type PortraitFacts
} from '../../shared/portrait';
import { errorMessage } from '../../shared/values';
import type { FilmFacts } from './filmFacts';
import type { Drawn, DrawnCache, Loop, LoopCache, Picture, PictureCache } from './pictureCache';
import { askAndKeep, loopIn, pictureIn, type StageAnswer } from './stagedAsk';

/** Where a character's portrait shows the living stages as they come. */
export interface LivingShown {
  film(picture: Picture): void;
  loop(loop: Loop): void;
  /** A one-shot clip made from the film still shown, played over its loop when the character acts. */
  clip(kind: ActionClip, clip: Loop): void;
}

/** What a character's portrait keeper hands its drawn portraits to. */
export interface LivingPortrait {
  /**
   * The portrait for these facts is shown: its film still and idle loop are wanted, for this
   * asker. `playing`: a stand-in's loop is playing, so the film still waits for its own loop.
   */
  develop(facts: PortraitFacts, hash: string, asker: PortraitAsker | null, playing?: boolean): void;
  /** Another portrait is wanted, or none: what was under way is not. */
  stop(): void;
}

export interface LivingKeeperDeps {
  source: LivingSource;
  films: PictureCache;
  loops: LoopCache;
  /** Attack and cast clips, under the same hash. */
  clips: Record<ActionClip, LoopCache>;
  /** The facts each kept film was drawn from. */
  filmFacts: FilmFacts;
  /** `art.enabled`, read through. */
  enabled(): boolean;
  /** A line in the session's activity log: a stage asked for, refused or not reached. */
  record(text: string): void;
  /** The ask in flight, so a caller can wait for the disk to go quiet. */
  track(work: Promise<void>): void;
}

/** The drawn portrait being developed: its facts, their hash, and whose it is. */
interface Developing {
  facts: PortraitFacts;
  hash: string;
  asker: PortraitAsker | null;
  playing: boolean;
}

const SAID: Record<LivingStage, string> = {
  film: 'film still',
  idle: 'idle loop',
  attack: 'attack clip',
  cast: 'cast clip'
};

export class LivingKeeper implements LivingPortrait {
  /** The portrait's hash being developed or developed, else null. */
  private hash: string | null = null;
  /** Bumped by each develop and stop, so an answer for an earlier one is dropped. */
  private generation = 0;

  constructor(
    private readonly deps: LivingKeeperDeps,
    private readonly shown: LivingShown
  ) {}

  develop(facts: PortraitFacts, hash: string, asker: PortraitAsker | null, playing = false): void {
    if (hash === this.hash) return;
    this.hash = hash;
    const mine = ++this.generation;
    this.deps.track(this.run({ facts, hash, asker, playing }, () => mine !== this.generation));
  }

  stop(): void {
    this.hash = null;
    this.generation++;
  }

  private async run(portrait: Developing, gone: () => boolean): Promise<void> {
    const { facts, hash, playing } = portrait;
    try {
      const film = await this.stage(portrait, 'film', gone, this.deps.films, pictureIn);
      if (film === null || gone()) return;
      await this.deps.filmFacts
        .note(hash, facts)
        .catch((error: unknown) =>
          this.deps.record(`living portrait ${hash}: facts not noted: ${errorMessage(error)}`)
        );
      if (gone()) return;
      if (playing) this.deps.record(`film still ${hash} held until its loop: a stand-in plays`);
      else this.shown.film(film);
      const loop = await this.stage(portrait, 'idle', gone, this.deps.loops, loopIn);
      if (gone()) return;
      // A stand-in's loop played until now; without a loop of its own the film shows still.
      if (playing) this.shown.film(film);
      if (loop === null) {
        if (playing) this.deps.record(`film still ${hash} shown without its loop`);
        return;
      }
      this.shown.loop(loop);
      // Each is made from the film still and cut in over the loop; a class that casts nothing
      // is refused its cast clip, and the loop plays on alone.
      for (const kind of ACTION_CLIPS) {
        const clip = await this.stage(portrait, kind, gone, this.deps.clips[kind], loopIn);
        if (gone()) return;
        if (clip !== null) this.shown.clip(kind, clip);
        // Not reached: the next clip would not be either, and the next develop asks again.
        else if (this.hash === null) return;
      }
    } catch (error) {
      // A disk error: recorded, and tried again for the next portrait drawn.
      this.deps.record(`living portrait ${hash}: ${errorMessage(error)}`);
      if (!gone()) this.hash = null;
    }
  }

  /** One stage from disk, else from the server and kept; null when it is not drawn. */
  private async stage<T extends string>(
    { facts, hash, asker }: Developing,
    stage: LivingStage,
    gone: () => boolean,
    cache: DrawnCache<T>,
    keep: (result: StageAnswer) => Drawn<T> | null
  ): Promise<Drawn<T> | null> {
    const kept = await cache.get(hash);
    if (kept !== null) return kept;
    if (!this.deps.enabled() || gone()) return null;
    const asked = await askAndKeep({
      said: SAID[stage],
      key: hash,
      cache,
      fetch: () => this.deps.source.livingOf(facts, stage, gone, asker),
      keep,
      record: (text) => this.deps.record(text)
    });
    if (asked.drawn !== null) return asked.drawn;
    // Not reached: the next portrait drawn for these facts asks again. A refusal is not asked
    // again for this portrait.
    if (asked.result.kind !== 'refused' && !gone()) this.hash = null;
    return null;
  }
}
