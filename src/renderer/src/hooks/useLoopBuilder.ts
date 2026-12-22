/**
 * The loop builder: bringing it out, a loop the Hunting card drew handed to
 * it as a seed, and the calls it plans and files with, addressed at the shown
 * character — it plans on that realm and files into that scope.
 *
 * Out of `App` (todo 733). See `mudengine-ui` › `parts/map.md`.
 */
import { useCallback, useMemo, useState } from 'react';

import type { BuilderDestination, BuilderSeed } from '../components/LoopBuilderCard';
import type { CardId, CardLayoutApi } from '../lib/cards';
import { t } from '../lib/i18n';
import { loopOwner } from '../lib/loops';
import { centredFloat, floatSizeOf } from './useCardLayout';
import { NO_SESSION, type IpcApi, type ProfileSummary, type SessionId } from '@shared/ipc';
import type { Loop, MegamudPath, ScopedLoop } from '@shared/loops';
import { DEFAULT_STASH, type StashConfig } from '@shared/packConfig';
import type { MapLoader } from '@shared/map';
import type { LoopDraft, RoomId } from '@shared/world';
import type { FoundRoom } from '@shared/destinations';

const BUILDER_CARD: CardId = 'builder';

/** What the loop builder needs of the client, built once per character and kept. */
export interface BuilderApi {
  characterName: string;
  realmName: string;
  search(query: string): Promise<FoundRoom[]>;
  loadMap: MapLoader;
  draft(rooms: RoomId[]): Promise<LoopDraft>;
  save(loop: Loop, destination: BuilderDestination): Promise<string | null>;
  /** MegaMUD path files, read against this character's realm into picks. */
  importPaths(files: ReadonlyArray<{ name: string; text: string }>): Promise<MegamudPath[]>;
  /** Stamps the palette's *Import MegaMUD paths* asked at; the card opens its file chooser once per stamp. */
  importAsked: number | null;
  /** Every loop this character can open: its own, its realm's, everybody's. */
  editableLoops(): Promise<ScopedLoop[]>;
  /** One of those read against this character's realm into picks. */
  openLoop(loop: Loop): Promise<MegamudPath>;
  /** This character's items to stash, resolved. */
  stash: StashConfig;
  /** Writes this character's items to stash. Resolves to why it could not, or null. */
  saveStash(stash: StashConfig): Promise<string | null>;
  /** A loop to open drawn — the Hunting card's — or null for an empty map. */
  seed: BuilderSeed | null;
  /**
   * A change to the loop being built that no call to main carries (the shape,
   * a stop's options), as `field=value` words for the activity log, so a
   * builder that "does nothing" can be read back (Soul, 2026-12-22).
   */
  note(change: string): void;
}

export interface LoopBuilderInputs {
  api: Pick<
    IpcApi,
    | 'draftLoop'
    | 'addLoop'
    | 'importMegamud'
    | 'editableLoops'
    | 'openLoop'
    | 'setStash'
    | 'cardSettings'
  >;
  /** The character on screen, or `NO_SESSION`. */
  session: SessionId;
  profiles: readonly Pick<ProfileSummary, 'id' | 'serverName' | 'stash'>[];
  /** The shown character's arrangement, where the builder is brought out. */
  cards: Pick<CardLayoutApi, 'isShown' | 'lift' | 'floatOf' | 'raise'>;
  /** The name the realm knows the character by, once the sheet has said. */
  characterName: string | null;
  search: BuilderApi['search'];
  loadMap: BuilderApi['loadMap'];
  returnFocus(): void;
  /** A sentence into one character's console. */
  say(session: SessionId, message: string): void;
}

export interface LoopBuilder {
  openBuilder(): void;
  /** Opens the builder and has it ask for MegaMUD path files. */
  openImport(): void;
  /** Opens the builder on the rooms of a lair the Hunting card has open, named. */
  createHunt(rooms: readonly RoomId[], name: string): void;
  builderApi: BuilderApi;
}

export function useLoopBuilder({
  api,
  session,
  profiles,
  cards,
  characterName,
  search: searchRooms,
  loadMap,
  returnFocus,
  say
}: LoopBuilderInputs): LoopBuilder {
  /**
   * Bring the loop builder out.
   *
   * As a **float**, three quarters of the workspace and centred (`floatSizeOf`), the first time: a map
   * somebody clicks rooms on wants more of the screen than a rail slot, and
   * the float is the one placement whose height is the player's. Already on
   * screen, it is raised if floating and otherwise left where the player put
   * it — the arrangement is theirs. Refused with no character, for the
   * reason the Loops modal is: everything it does is addressed at one.
   */
  const openBuilder = useCallback(() => {
    if (session === NO_SESSION) return;
    if (!cards.isShown(BUILDER_CARD)) {
      cards.lift(BUILDER_CARD, centredFloat(floatSizeOf(BUILDER_CARD)));
    } else if (cards.floatOf(BUILDER_CARD) !== undefined) cards.raise(BUILDER_CARD);
    returnFocus();
  }, [cards, returnFocus, session]);

  /*
   * A loop the Hunting card drew, handed to the builder as picks drawn as a
   * loop, with its name offered (todo 00, 2026-09-13). The seed is
   * a request and not a state of the builder: the card takes it once, and
   * from there the picks are its own to edit, undo and file. Held with the
   * character it was drawn for, so another tab's builder never takes it.
   */
  const [seeded, setSeeded] = useState<{ for: SessionId; seed: BuilderSeed } | null>(null);
  const createHunt = useCallback(
    (ids: readonly RoomId[], name: string) => {
      if (ids.length < 2) return;
      setSeeded({ for: session, seed: { picks: [...ids], name, stamp: Date.now() } });
      openBuilder();
    },
    [openBuilder, session]
  );
  /*
   * The palette's way into the import: the builder is brought out and told, by
   * a stamp, to open its file chooser. Held with the character, like the seed,
   * so another tab's builder never opens a chooser it was not asked for.
   */
  const [asked, setAsked] = useState<{ for: SessionId; stamp: number } | null>(null);
  const openImport = useCallback(() => {
    if (session === NO_SESSION) return;
    setAsked({ for: session, stamp: Date.now() });
    openBuilder();
  }, [openBuilder, session]);
  const importAsked = asked !== null && asked.for === session ? asked.stamp : null;
  const importPaths = useCallback(
    (files: ReadonlyArray<{ name: string; text: string }>) => api.importMegamud(session, files),
    [api, session]
  );

  const editableLoops = useCallback(() => api.editableLoops(session), [api, session]);
  const openLoop = useCallback((loop: Loop) => api.openLoop(session, loop), [api, session]);
  const saveStash = useCallback(
    (stash: StashConfig) => api.setStash(session, stash),
    [api, session]
  );
  const stash = profiles.find((profile) => profile.id === session)?.stash ?? DEFAULT_STASH;

  const builderSeed = seeded !== null && seeded.for === session ? seeded.seed : null;

  /**
   * The picks of a loop being built, planned on this character's realm.
   * Addressed like every world query.
   */
  const draftLoop = useCallback((rooms: RoomId[]) => api.draftLoop(session, rooms), [api, session]);

  /**
   * File a built loop where the builder's chip says, under the owner
   * `loopOwner` gives that scope, and say so in the character's own console.
   */
  const saveDraftLoop = useCallback(
    async (loop: Loop, destination: BuilderDestination): Promise<string | null> => {
      const refused = await api.addLoop(
        destination,
        loopOwner(destination, session, profiles),
        loop
      );
      if (refused === null) say(session, t('cards.builder.savedNotice', { loopName: loop.name }));
      return refused;
    },
    [api, profiles, say, session]
  );

  const noteBuilder = useCallback(
    (change: string) => api.cardSettings(session, BUILDER_CARD, change),
    [api, session]
  );

  const builderRealmName = profiles.find((profile) => profile.id === session)?.serverName ?? '';
  const builderCharacterName = characterName ?? session;
  const builderApi = useMemo<BuilderApi>(
    () => ({
      characterName: builderCharacterName,
      realmName: builderRealmName,
      search: searchRooms,
      loadMap,
      draft: draftLoop,
      save: saveDraftLoop,
      importPaths,
      importAsked,
      editableLoops,
      openLoop,
      stash,
      saveStash,
      seed: builderSeed,
      note: noteBuilder
    }),
    [
      builderCharacterName,
      builderRealmName,
      searchRooms,
      loadMap,
      draftLoop,
      saveDraftLoop,
      importPaths,
      importAsked,
      editableLoops,
      openLoop,
      stash,
      saveStash,
      builderSeed,
      noteBuilder
    ]
  );

  return { openBuilder, openImport, createHunt, builderApi };
}
