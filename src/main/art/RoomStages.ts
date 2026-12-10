/**
 * One character's room picture past its first stage (todo 20261209-1800-01):
 * the server's drawing for a room the shipped set drew, then the still painted
 * over it, then the idle loop made from that still. What is on disk shows at
 * once, the furthest stage first; asking the server waits until the character
 * has stayed in the room `dwellMs`, so walking through a town queues nothing.
 * Another room stops what is under way. Asks go through the keeper's
 * `AskLedger`: each stage once, an unanswered one again on the next entry to
 * the realm or when `art.rooms` is turned back on. Refusals go to the activity
 * log only, since the room's picture is already shown.
 */
import type { RoomArtRequest, RoomArtSource } from '../../shared/roomArt';
import { errorMessage } from '../../shared/values';
import type { AskLedger } from './AskLedger';
import type { Drawn, DrawnCache, Loop, LoopCache, Picture, PictureCache } from './pictureCache';
import { askAndKeep, loopIn, pictureIn, type StageAnswer } from './stagedAsk';

export interface RoomStagesDeps {
  source: Pick<RoomArtSource, 'roomArtOf' | 'roomStageOf'>;
  /** The server's drawings, the store `RoomArtKeeper` reads too. */
  drawings: PictureCache;
  stills: PictureCache;
  loops: LoopCache;
  /** The keeper's ledger: the drawing is asked under the room's key, as the keeper asks it. */
  ledger: AskLedger;
  /** `art.rooms`, read through. */
  enabled(): boolean;
  /** How long the character stays in a room before the server is asked for its later stages. */
  dwellMs(): number;
  /** A line in the session's activity log: a stage asked for, refused or not reached. */
  record(text: string): void;
  /** A read or an ask under way, so a caller can wait for the disk to go quiet; never the stay. */
  track(work: Promise<void>): void;
}

/** Where the room's picture shows each stage as it comes; called only while the room is current. */
export interface RoomStagesShown {
  drawing(key: string, picture: Picture): void;
  still(key: string, picture: Picture): void;
  loop(key: string, loop: Loop): void;
}

type Stage = 'drawing' | 'still' | 'idle';

const SAID: Record<Stage, string> = {
  drawing: 'room drawing',
  still: 'room still',
  idle: 'room loop'
};

/** The ledger's name for a stage: the drawing under the room's own key, as `RoomArtKeeper` asks it. */
const askedAs = (stage: Stage, key: string): string =>
  stage === 'drawing' ? key : `${stage} ${key}`;

export class RoomStages {
  /** The room's key being developed or developed in full, else null. */
  private key: string | null = null;
  /** Bumped by each develop and stop, so an answer for an earlier room is dropped. */
  private generation = 0;
  /** Ends the stay being waited out: false when the room was left. */
  private leave: ((stayed: boolean) => void) | null = null;

  constructor(
    private readonly deps: RoomStagesDeps,
    private readonly shown: RoomStagesShown
  ) {}

  develop(request: RoomArtRequest, key: string): void {
    if (key === this.key) return;
    this.stop();
    this.key = key;
    const mine = this.generation;
    void this.run(request, key, () => mine !== this.generation);
  }

  stop(): void {
    this.key = null;
    this.generation++;
    this.leave?.(false);
    this.leave = null;
  }

  private async run(request: RoomArtRequest, key: string, gone: () => boolean): Promise<void> {
    const { drawings, stills, loops, source } = this.deps;
    // One stay per room, waited out before the first stage asked.
    let staying: Promise<boolean> | null = null;
    const stayed = (): Promise<boolean> => (staying ??= this.stay());
    let complete = false;
    try {
      const [drawing, keptStill, keptLoop] = await this.read(
        Promise.all([drawings.get(key), stills.get(key), loops.get(key)])
      );
      if (gone()) return;
      // The furthest stage on disk first: a kept still needs no drawing shown before it.
      let still = keptStill;
      if (still === null) {
        const drawn =
          drawing ??
          (await this.ask(
            'drawing',
            key,
            drawings,
            () => source.roomArtOf(request, gone),
            pictureIn,
            gone,
            stayed
          ));
        if (drawn === null || gone()) return;
        this.shown.drawing(key, drawn);
        still = await this.ask(
          'still',
          key,
          stills,
          () => source.roomStageOf(request, 'still', gone),
          pictureIn,
          gone,
          stayed
        );
        if (still === null || gone()) return;
      }
      this.shown.still(key, still);
      const loop =
        keptLoop ??
        (await this.ask(
          'idle',
          key,
          loops,
          () => source.roomStageOf(request, 'idle', gone),
          loopIn,
          gone,
          stayed
        ));
      if (loop === null || gone()) return;
      this.shown.loop(key, loop);
      complete = true;
    } catch (error) {
      // A disk error: recorded, and tried again on the next visit.
      this.deps.record(`room stages ${key}: ${errorMessage(error)}`);
    } finally {
      // Developed in full, the room is not developed again; otherwise the next visit goes on.
      if (!gone() && !complete) this.key = null;
    }
  }

  /** A stage not on disk: asked once the character has stayed, unless the ledger has it. */
  private async ask<T extends string>(
    stage: Stage,
    key: string,
    cache: DrawnCache<T>,
    fetch: () => Promise<StageAnswer>,
    keep: (result: StageAnswer) => Drawn<T> | null,
    gone: () => boolean,
    stayed: () => Promise<boolean>
  ): Promise<Drawn<T> | null> {
    const said = SAID[stage];
    const name = askedAs(stage, key);
    if (!this.deps.enabled()) return null;
    if (this.deps.ledger.has(name)) {
      this.deps.record(`${said} ${key} not asked: asked already this session`);
      return null;
    }
    if (!(await stayed()) || gone() || !this.deps.enabled()) return null;
    this.deps.ledger.begin(name);
    let asked;
    try {
      asked = await this.read(
        askAndKeep({ said, key, cache, fetch, keep, record: (text) => this.deps.record(text) })
      );
    } catch (error) {
      // The disk, not the server: asked again on the next entry, as the keeper's own draw is.
      this.deps.ledger.failed(name);
      throw error;
    }
    if (asked.drawn !== null) return asked.drawn;
    // Left while it was asked: the server may still draw it, so the next visit asks again. Held
    // by the server's limit: the client answers the next visit itself until the hold is over.
    if (gone() || asked.result.kind === 'limited') this.deps.ledger.forget(name);
    else if (asked.result.kind === 'unreachable') this.deps.ledger.failed(name);
    return null;
  }

  /** Work that reads or writes the disk or asks the server, tracked for `settled`; the stay is not. */
  private read<T>(work: Promise<T>): Promise<T> {
    this.deps.track(
      work.then(
        () => undefined,
        () => undefined
      )
    );
    return work;
  }

  /** Resolves true once the character has stayed `dwellMs`, false as soon as the room is left. */
  private stay(): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.leave = null;
        resolve(true);
      }, this.deps.dwellMs());
      this.leave = (stayed) => {
        clearTimeout(timer);
        resolve(stayed);
      };
    });
  }
}
