/**
 * One character's living portrait (todo 20261209-1200-01): once its portrait
 * is drawn and shown, the film still made from the same facts, then the idle
 * loop made from that still, each from disk when kept there, else asked of
 * the art server, which draws them on another machine one at a time. Asked
 * once for each drawn portrait; new facts stop what is under way, and the
 * portrait drawn for them starts it again.
 */
import type { LivingResult, LivingSource, LivingStage, PortraitFacts } from '../../shared/portrait';
import { errorMessage } from '../../shared/values';
import type { Drawn, DrawnCache, Loop, LoopCache, Picture, PictureCache } from './pictureCache';

/** Where a character's portrait shows the living stages as they come. */
export interface LivingShown {
  film(picture: Picture): void;
  loop(loop: Loop): void;
}

/** What a character's portrait keeper hands its drawn portraits to. */
export interface LivingPortrait {
  /** The portrait for these facts is shown: its film still and idle loop are wanted. */
  develop(facts: PortraitFacts, hash: string): void;
  /** Another portrait is wanted, or none: what was under way is not. */
  stop(): void;
}

export interface LivingKeeperDeps {
  source: LivingSource;
  films: PictureCache;
  loops: LoopCache;
  /** `art.enabled`, read through. */
  enabled(): boolean;
  /** A line in the session's activity log: a stage asked for, refused or not reached. */
  record(text: string): void;
  /** The ask in flight, so a caller can wait for the disk to go quiet. */
  track(work: Promise<void>): void;
}

const SAID: Record<LivingStage, string> = { film: 'film still', idle: 'idle loop' };

/** What each stage keeps of an answer. */
const pictureIn = (result: LivingResult): Picture | null =>
  result.kind === 'picture' ? { bytes: result.bytes, type: result.type } : null;
const loopIn = (result: LivingResult): Loop | null =>
  result.kind === 'loop' ? { bytes: result.bytes, type: result.type } : null;

export class LivingKeeper implements LivingPortrait {
  /** The portrait's hash being developed or developed, else null. */
  private hash: string | null = null;
  /** Bumped by each develop and stop, so an answer for an earlier one is dropped. */
  private generation = 0;

  constructor(
    private readonly deps: LivingKeeperDeps,
    private readonly shown: LivingShown
  ) {}

  develop(facts: PortraitFacts, hash: string): void {
    if (hash === this.hash) return;
    this.hash = hash;
    const mine = ++this.generation;
    this.deps.track(this.run(facts, hash, () => mine !== this.generation));
  }

  stop(): void {
    this.hash = null;
    this.generation++;
  }

  private async run(facts: PortraitFacts, hash: string, gone: () => boolean): Promise<void> {
    try {
      const film = await this.stage(facts, hash, 'film', gone, this.deps.films, pictureIn);
      if (film === null || gone()) return;
      this.shown.film(film);
      const loop = await this.stage(facts, hash, 'idle', gone, this.deps.loops, loopIn);
      if (loop === null || gone()) return;
      this.shown.loop(loop);
    } catch (error) {
      // A disk error: recorded, and tried again for the next portrait drawn.
      this.deps.record(`living portrait ${hash}: ${errorMessage(error)}`);
      if (!gone()) this.hash = null;
    }
  }

  /** One stage from disk, else from the server and kept; null when it is not drawn. */
  private async stage<T extends string>(
    facts: PortraitFacts,
    hash: string,
    stage: LivingStage,
    gone: () => boolean,
    cache: DrawnCache<T>,
    keep: (result: LivingResult) => Drawn<T> | null
  ): Promise<Drawn<T> | null> {
    const kept = await cache.get(hash);
    if (kept !== null) return kept;
    if (!this.deps.enabled() || gone()) return null;
    this.deps.record(`${SAID[stage]} ${hash} asked for`);
    const result = await this.deps.source.livingOf(facts, stage, gone);
    const drawn = keep(result);
    if (drawn !== null) {
      await cache.put(hash, drawn);
      return drawn;
    }
    const why =
      result.kind === 'unavailable'
        ? 'this build cannot ask the art server'
        : result.kind === 'refused' || result.kind === 'unreachable'
          ? result.reason
          : `the art server sent a ${result.type} for the ${SAID[stage]}`;
    this.deps.record(`${SAID[stage]} ${hash} not drawn: ${why}`);
    // Not reached: the next portrait drawn for these facts asks again. A refusal is not asked
    // again for this portrait.
    if (result.kind !== 'refused' && !gone()) this.hash = null;
    return null;
  }
}
