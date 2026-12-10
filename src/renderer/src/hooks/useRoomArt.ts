/**
 * The picture of the room the character is in (todo 20261020-2015-01), as
 * main holds it: read when the game view opens and followed while it stays
 * open, then decoded once outside the draw loop, with the turn that lays it
 * north up (todo 20261021-1417-01). Main alone decides when to ask the art
 * server. A picture that fails to load draws nothing, as the arena looked before.
 * The room's idle loop (todo 20261209-1800-01) comes with it as a URL; the
 * arena plays it (`useRoomLoop`), and the Room card keeps the still.
 */
import { useEffect, useState } from 'react';

import type { IpcApi, SessionId } from '@shared/ipc';
import { NO_ROOM_ART, roomPictureUrl, turnOf, type RoomArtView } from '@shared/roomArt';
import type { ArenaPicture } from '../components/game/drawArena';

/** What the hook reads the pictures through: the bridge's two room-art calls. */
export type RoomArtApi = Pick<IpcApi, 'roomArt' | 'onRoomArt'>;

/** What main holds for the room, read once and followed: the phone's banner draws its picture as is. */
export function useRoomArtView(api: RoomArtApi, session: SessionId): RoomArtView {
  const [view, setView] = useState<RoomArtView>(NO_ROOM_ART);
  useEffect(() => {
    let live = true;
    // A push that lands before the read answers is newer than it.
    let pushed = false;
    const off = api.onRoomArt((message) => {
      if (message.session !== session) return;
      pushed = true;
      setView(message.payload);
    });
    api.roomArt(session).then(
      (current) => {
        if (live && !pushed) setView(current);
      },
      (error: unknown) => console.warn(`room art: main did not answer: ${String(error)}`)
    );
    return () => {
      live = false;
      off();
    };
  }, [api, session]);
  return view;
}

export function useRoomArt(api: RoomArtApi, session: SessionId): ArenaPicture | null {
  const view = useRoomArtView(api, session);
  const [image, setImage] = useState<ArenaPicture | null>(null);
  useEffect(() => {
    const { picture, loop } = view;
    if (picture === null) {
      setImage(null);
      return;
    }
    let live = true;
    const loading = new Image();
    loading.decoding = 'async';
    loading.src = roomPictureUrl(picture);
    loading.decode().then(
      () => {
        if (live) setImage({ image: loading, turn: turnOf(picture), loop });
      },
      () => {
        if (live) setImage(null);
      }
    );
    return () => {
      live = false;
    };
  }, [view]);
  return image;
}
