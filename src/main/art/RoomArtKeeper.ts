/**
 * One character's room picture (todo 20261020-2015-01). On each certain room:
 * the bundled set's drawing for its map and room, turned to its exits (todo
 * 20261021-1417-01), where the description read is the one it was drawn from
 * or brief printed none. Otherwise the server draws the description read for
 * that realm's room and its exits: the store on disk has it under all three,
 * or with `art.rooms` on the server is asked once per key, one ask in flight,
 * and the drawing kept. An unknown realm has no world to draw it from. A brief
 * room the set has no drawing for waits for the look `BriefLook` offers. A
 * room left while its drawing was under way shows it on the next visit. An
 * unreachable server is asked again on the next entry to the realm, as
 * portraits are. A room drawn, or shipped for the description read, goes on to
 * its still and idle loop through `RoomStages` (todo 20261209-1800-01).
 */
import type { CharacterState, RealmFamily, Room } from '../../shared/character';
import { certainRoom, describedRoom } from '../../shared/descriptions';
import {
  NO_ROOM_ART,
  sameRoomPicture,
  type RoomArtSource,
  type RoomArtView,
  type RoomPicture
} from '../../shared/roomArt';
import { errorMessage } from '../../shared/values';
import { InFlight } from '../app/inFlight';
import { AskLedger } from './AskLedger';
import { dataUrlOf, type Loop, type Picture, type PictureCache } from './pictureCache';
import { drawnRoomKey, roomKey } from './roomKey';
import { RoomStages, type RoomStagesDeps } from './RoomStages';
import { whyNot } from './stagedAsk';
import type { ShippedDrawing, ShippedRoomArt } from './ShippedRoomArt';

export interface RoomArtKeeperDeps {
  shipped: Pick<ShippedRoomArt, 'drawingOf' | 'loaded'>;
  source: RoomArtSource;
  cache: PictureCache;
  /** The later stages' stores, stay and activity log. */
  stages: Pick<RoomStagesDeps, 'stills' | 'loops' | 'dwellMs' | 'record'>;
  /** `art.rooms`, read through. */
  enabled(): boolean;
  /** The view changed. */
  publish(view: RoomArtView): void;
  /** A refusal or a failure, said once for each description. */
  say(message: string): void;
}

export class RoomArtKeeper {
  private view: RoomArtView = NO_ROOM_ART;
  /** The keys asked for, and which the server did not answer. */
  private readonly ledger = new AskLedger();
  private inFlight = false;
  /** The end of the server's hold last said on this character's console. */
  private saidUntil: number | null = null;
  /** Whether `art.rooms` was on at the last state: turned back on, everything may be asked again. */
  private wasEnabled = false;
  private latest: Latest | null = null;
  /** The parts of the room the decision is made of, as last seen. */
  private seen: readonly unknown[] = [];
  /** Counts each decision, so an answer for a room left meanwhile is dropped. */
  private turn = 0;
  private disposed = false;
  /** Each decision under way, its look in the store and its draw, so a caller can wait for the disk to go quiet. */
  private readonly working = new InFlight();
  private readonly stages: RoomStages;

  constructor(private readonly deps: RoomArtKeeperDeps) {
    this.stages = new RoomStages(
      {
        ...deps.stages,
        source: deps.source,
        drawings: deps.cache,
        ledger: this.ledger,
        enabled: () => deps.enabled(),
        track: (work) => void this.working.track(work)
      },
      {
        // A drawing never takes the place of its own room's still.
        drawing: (key, picture) => {
          if (this.view.picture?.kind !== 'still' || this.view.picture.key !== key) {
            this.set(drawn(key, picture));
          }
        },
        still: (key, picture) => this.set({ kind: 'still', key, picture: dataUrlOf(picture) }),
        loop: (key, loop) => this.setLoop(key, loop)
      }
    );
  }

  current(): RoomArtView {
    return this.view;
  }

  observe(state: CharacterState): void {
    const entered = this.ledger.entered(state.phase);
    const enabled = this.deps.enabled();
    if (enabled && !this.wasEnabled) this.ledger.clear();
    this.wasEnabled = enabled;
    const { room, realm } = state;
    const parts = [
      entered,
      enabled,
      realm,
      room.map,
      room.number,
      room.name,
      room.description,
      room.ambiguous,
      room.resolvedBy
    ];
    if (parts.length === this.seen.length && parts.every((part, at) => part === this.seen[at])) {
      return;
    }
    this.seen = parts;
    this.latest = { room, realm };
    void this.working.track(this.consider(room, realm));
  }

  dispose(): void {
    this.disposed = true;
    this.stages.stop();
  }

  /** Resolves once no decision, read, draw or write is in flight, including one a finished draw started. */
  settled(): Promise<void> {
    return this.working.settled();
  }

  private async consider(room: Room, realm: RealmFamily | null): Promise<void> {
    const turn = ++this.turn;
    const certain = certainRoom(room);
    if (certain === null) {
      this.stages.stop();
      this.set(null);
      return;
    }
    await this.deps.shipped.loaded;
    if (turn !== this.turn || this.disposed) return;
    const read = describedRoom(room);
    const shipped = this.deps.shipped.drawingOf(realm, certain.map, certain.number);
    if (read === null || realm === null) {
      this.stages.stop();
    }
    if (read === null) {
      this.set(shipped === null ? null : shippedPicture(shipped));
      return;
    }
    // Another description at that number is another room than the one drawn.
    const isShipped = shipped?.described === roomKey(read.text);
    if (realm === null) {
      this.set(isShipped && shipped !== null ? shippedPicture(shipped) : null);
      return;
    }
    const key = drawnRoomKey(realm, certain.map, certain.number, read.text);
    const request = {
      realm,
      map: certain.map,
      room: certain.number,
      name: certain.name,
      description: read.text
    };
    if (isShipped && shipped !== null) {
      // The shipped picture is the first stage: shown until the server's drawing replaces it.
      if (this.view.picture?.key !== key) this.set(shippedPicture(shipped));
      this.stages.develop(request, key);
      return;
    }
    if (this.view.picture?.key === key) {
      // Shown already: the stages go on from where they stopped, or stay as they are.
      this.stages.develop(request, key);
      return;
    }
    try {
      const kept = await this.deps.cache.get(key);
      if (turn !== this.turn || this.disposed) return;
      if (kept !== null) {
        this.set(drawn(key, kept));
        this.stages.develop(request, key);
        return;
      }
    } catch (error) {
      this.deps.say(errorMessage(error));
    }
    this.stages.stop();
    this.set(null);
    if (!this.deps.enabled() || this.ledger.has(key) || this.inFlight) return;
    this.ledger.begin(key);
    this.inFlight = true;
    try {
      await this.draw(key, turn, request);
    } finally {
      this.inFlight = false;
      // A room entered while the ask was under way was held off: decided now.
      if (this.turn !== turn && this.latest !== null && !this.disposed) {
        void this.working.track(this.consider(this.latest.room, this.latest.realm));
      }
    }
  }

  private async draw(
    key: string,
    turn: number,
    request: Parameters<RoomArtSource['roomArtOf']>[0]
  ): Promise<void> {
    try {
      const result = await this.deps.source.roomArtOf(request, () => this.disposed);
      if (this.disposed) return;
      if (result.kind === 'picture') {
        const picture = { bytes: result.bytes, type: result.type };
        await this.deps.cache.put(key, picture);
        if (turn === this.turn && !this.disposed) {
          this.set(drawn(key, picture));
          this.stages.develop(request, key);
        }
        return;
      }
      if (result.kind === 'limited') {
        // Asked again on a visit after the hold; said once for each hold, not in every room.
        this.ledger.forget(key);
        this.deps.stages.record(`room picture ${key} not drawn: ${whyNot(result, 'room picture')}`);
        if (result.until !== this.saidUntil) this.deps.say(result.reason);
        this.saidUntil = result.until;
        return;
      }
      if (result.kind === 'unreachable') this.ledger.failed(key);
      if (result.kind !== 'unavailable') this.deps.say(result.reason);
    } catch (error) {
      // The disk, not the server: said, and asked again on the next entry.
      this.deps.say(errorMessage(error));
      this.ledger.failed(key);
    }
  }

  private set(picture: RoomPicture | null): void {
    if (sameRoomPicture(picture, this.view.picture)) return;
    // A loop belongs to its room's still: another room's picture, or none, takes it away.
    const loop = picture !== null && picture.key === this.view.picture?.key ? this.view.loop : null;
    this.view = { picture, loop };
    this.deps.publish(this.view);
  }

  private setLoop(key: string, loop: Loop): void {
    const url = dataUrlOf(loop);
    if (this.view.picture?.key !== key || this.view.loop === url) return;
    this.view = { ...this.view, loop: url };
    this.deps.publish(this.view);
  }
}

/** The room last seen and the realm it is on, for the decision held off by an ask under way. */
interface Latest {
  room: Room;
  realm: RealmFamily | null;
}

function shippedPicture(drawing: ShippedDrawing): RoomPicture {
  return { kind: 'shipped', key: drawing.key, turn: drawing.turn };
}

function drawn(key: string, picture: Picture): RoomPicture {
  return { kind: 'drawn', key, picture: dataUrlOf(picture) };
}
