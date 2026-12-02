/**
 * The client updating itself: the two channels, what a channel publishes
 * (`update.json`, written by `scripts/build-update.mjs`), and what a window is
 * told. The installed program stays as installed; a build is the client's
 * built code, downloaded beside the home and chosen at the next start
 * (`main/boot.ts`, `main/update/`).
 */
import { isRecord } from './values';

/** `release` follows each published release, `commit` each commit to main that passed its checks. */
export const UPDATE_CHANNELS = ['release', 'commit'] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

/**
 * Which installed program a build runs on. A build is JavaScript and runs on
 * the Electron that was installed, so this goes up with every Electron major
 * (`shell.test.ts` holds the pair) and a build asking for more than the
 * program has is offered as a new installer instead.
 */
export const SHELL = 1;
export const SHELL_ELECTRON_MAJOR = 33;

export const UPDATE_REPOSITORY = 'https://github.com/rayzorben/mudengine';
/** The one release the commit channel's files are replaced on. */
export const COMMIT_CHANNEL_TAG = 'commit';
export const MANIFEST_ASSET = 'update.json';
/** Where a person downloads an installer. */
export const INSTALLERS_PAGE = `${UPDATE_REPOSITORY}/releases/latest`;

/**
 * The public half of the key every `update.json` is signed with (Ed25519). The
 * private half is the repository's `UPDATE_SIGNING_KEY` secret, made
 * 2026-12-01. A new key reaches clients only in a new installer, since a
 * client checks each build against the key it already holds.
 */
export const UPDATE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAEJllpyYHpuLNDjqWYLYp7RUMUv+oppZk2mzjzp8dJ4M=
-----END PUBLIC KEY-----
`;

/**
 * What a build's archive holds: the built halves, the resources, and the one
 * file at its top that says its `.js` files are ES modules.
 */
export const BUILD_FOLDERS = ['out', 'resources'] as const;
export const BUILD_PACKAGE = 'package.json';

/** A build's file on its release, named by commit so a newer push never replaces one being read. */
export function buildAssetName(commit: string): string {
  return `mudengine-build-${commit}.tar.gz`;
}

/** Where a channel's `update.json` is. Served without the API, which allows 60 asks an hour. */
export function manifestUrl(channel: UpdateChannel): string {
  switch (channel) {
    case 'release':
      return `${UPDATE_REPOSITORY}/releases/latest/download/${MANIFEST_ASSET}`;
    case 'commit':
      return `${UPDATE_REPOSITORY}/releases/download/${COMMIT_CHANNEL_TAG}/${MANIFEST_ASSET}`;
    default: {
      const never: never = channel;
      return never;
    }
  }
}

/**
 * What a one-line note says of its change: something that was not there, a
 * fault that is gone, or a commit that said neither and is listed by subject.
 */
export const UPDATE_NOTE_KINDS = ['new', 'fixed', 'changed'] as const;
export type UpdateNoteKind = (typeof UPDATE_NOTE_KINDS)[number];

/** One thing that changed: a line of a commit on the commit channel, a section of a release's notes. */
export interface UpdateNote {
  /** The commit this is from, or null for a release's notes. */
  commit: string | null;
  /** A commit's line, whole. A release's section heading. */
  title: string;
  /** A release's section, in prose. Empty for a commit's line. */
  paragraphs: string[];
  /** Null for a release's section, and for a kind this client has no name for. */
  kind: UpdateNoteKind | null;
}

export interface UpdateManifest {
  format: 1;
  channel: UpdateChannel;
  /** The whole hash of the commit the build was made from. */
  commit: string;
  version: string;
  /** When it was built, ISO 8601. */
  builtAt: string;
  /** The least `SHELL` it runs on. */
  shell: number;
  /** The hosts it can be started on by their start file. */
  hosts: UpdateHost[];
  /** The release its file is on. */
  tag: string;
  /** The gzipped tar's size in bytes and SHA-256 in hex. */
  size: number;
  sha256: string;
  /** Newest first. */
  notes: UpdateNote[];
}

/** `update.json` as published: the manifest's exact text and a signature over it. */
export interface SignedManifest {
  signed: string;
  /** Ed25519, base64. */
  signature: string;
}

const COMMIT = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TAG = /^(?:commit|v\d+\.\d+\.\d+)$/;
const VERSION = /^\d+\.\d+\.\d+$/;

/**
 * The hosts that update themselves: the desktop program, and the web host
 * under its image's start file. A build names the ones it can be started on,
 * because a build from before the web host learned to serve the installed
 * program's pictures would come up there with none, and with no way back.
 */
export const UPDATE_HOSTS = ['electron', 'web'] as const;
export type UpdateHost = (typeof UPDATE_HOSTS)[number];

/**
 * What a manifest with no `hosts` runs on. v0.14.0's manifest and the commit
 * channel's builds of 2026-12-01 were published before the field and before
 * the web host could run a downloaded build. Remove this once the latest
 * release is one whose manifest names its hosts, and require the field.
 */
const HOSTS_BEFORE_THE_FIELD: UpdateHost[] = ['electron'];

function asHosts(raw: unknown): UpdateHost[] | null {
  if (!Array.isArray(raw)) return null;
  const hosts = UPDATE_HOSTS.filter((host) => raw.includes(host));
  // A host this client has no name for is another client's to read.
  return hosts.length > 0 ? hosts : null;
}

/** A whole commit hash, which is also what a build's directory is named. */
export function isCommit(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && COMMIT.test(candidate);
}

function asNote(raw: unknown): UpdateNote | null {
  if (!isRecord(raw)) return null;
  const { commit, title, paragraphs } = raw;
  if (commit !== null && (typeof commit !== 'string' || !COMMIT.test(commit))) return null;
  if (typeof title !== 'string' || title.length === 0) return null;
  if (!Array.isArray(paragraphs) || !paragraphs.every((each) => typeof each === 'string')) {
    return null;
  }
  // A release's sections have none, and neither does a build from before the field.
  const kind = UPDATE_NOTE_KINDS.find((each) => each === raw['kind']) ?? null;
  return { commit, title, paragraphs: paragraphs as string[], kind };
}

export function asSignedManifest(raw: unknown): SignedManifest | null {
  if (!isRecord(raw)) return null;
  const { signed, signature } = raw;
  return typeof signed === 'string' && typeof signature === 'string' ? { signed, signature } : null;
}

/** The manifest a channel published, or null when any field is not what a build writes. */
export function asUpdateManifest(raw: unknown): UpdateManifest | null {
  if (!isRecord(raw) || raw['format'] !== 1) return null;
  const { channel, commit, version, builtAt, shell, tag, size, sha256, notes } = raw;
  const named = UPDATE_CHANNELS.find((each) => each === channel);
  if (named === undefined) return null;
  if (typeof commit !== 'string' || !COMMIT.test(commit)) return null;
  if (typeof version !== 'string' || !VERSION.test(version)) return null;
  if (typeof builtAt !== 'string' || Number.isNaN(Date.parse(builtAt))) return null;
  if (typeof shell !== 'number' || !Number.isInteger(shell) || shell < 1) return null;
  if (typeof tag !== 'string' || !TAG.test(tag)) return null;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) return null;
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return null;
  if (!Array.isArray(notes)) return null;
  const read = notes.map(asNote);
  if (read.some((note) => note === null)) return null;
  const hosts = raw['hosts'] === undefined ? HOSTS_BEFORE_THE_FIELD : asHosts(raw['hosts']);
  if (hosts === null) return null;
  return {
    format: 1,
    channel: named,
    commit,
    version,
    builtAt,
    shell,
    hosts,
    tag,
    size,
    sha256,
    notes: read as UpdateNote[]
  };
}

/** Where a manifest's build is downloaded from. */
export function buildUrl(manifest: Pick<UpdateManifest, 'tag' | 'commit'>): string {
  return `${UPDATE_REPOSITORY}/releases/download/${manifest.tag}/${buildAssetName(manifest.commit)}`;
}

/** Whether a build stamped with `running` (a short hash, or null where unstamped) is this commit. */
export function sameCommit(running: string | null, commit: string): boolean {
  return running !== null && running.length > 0 && commit.startsWith(running);
}

/**
 * The notes a client running `running` has not had: those above its own
 * commit. All of them where its commit is not among them, which is a release's
 * notes and a client further behind than the channel lists.
 */
export function notesSince(notes: readonly UpdateNote[], running: string | null): UpdateNote[] {
  const at = notes.findIndex((note) => note.commit !== null && sameCommit(running, note.commit));
  return at === -1 ? [...notes] : notes.slice(0, at);
}

/** The word that opens a line written for players in a commit's body, and the kind it names. */
const NOTE_WORDS = { New: 'new', Fixed: 'fixed' } as const satisfies Record<string, UpdateNoteKind>;

function isNoteWord(word: string): word is keyof typeof NOTE_WORDS {
  return Object.hasOwn(NOTE_WORDS, word);
}

/** A `Word: text` line. Under a word that is not a note's it is a trailer (`Co-Authored-By: …`). */
const WORD_LINE = /^([A-Za-z-]+): (\S.*)$/;

/**
 * A commit's message as notes: each `New: …` or `Fixed: …` line of its body,
 * with the lines it wraps onto, up to a blank line or a trailer. The rest of
 * the body is written for whoever reads the code and is left out (the user,
 * 2026-12-02). A commit with no such line is one note, its subject.
 */
export function notesOfCommit(commit: string, subject: string, body: string): UpdateNote[] {
  const notes: UpdateNote[] = [];
  let open: UpdateNote | null = null;
  for (const line of body.split(/\r?\n/).map((each) => each.trim())) {
    const [, word, said] = WORD_LINE.exec(line) ?? [];
    if (word !== undefined && said !== undefined && isNoteWord(word)) {
      open = { commit, title: said, paragraphs: [], kind: NOTE_WORDS[word] };
      notes.push(open);
    } else if (line.length === 0 || word !== undefined) {
      open = null;
    } else if (open !== null) {
      open.title = `${open.title} ${line}`;
    }
  }
  if (notes.length > 0) return notes;
  return [{ commit, title: subject.trim(), paragraphs: [], kind: 'changed' }];
}

/**
 * A release's notes file as notes: paragraphs apart by a blank line, a
 * paragraph opening `## ` titling those under it. Text before any title is
 * titled with `untitled`.
 */
export function notesOfText(text: string, untitled: string): UpdateNote[] {
  const notes: UpdateNote[] = [];
  for (const block of text.split(/\r?\n\s*\r?\n/)) {
    const paragraph = block
      .split(/\r?\n/)
      .map((line) => line.trim())
      .join(' ')
      .trim();
    if (paragraph.length === 0) continue;
    if (paragraph.startsWith('## ')) {
      notes.push({ commit: null, title: paragraph.slice(3).trim(), paragraphs: [], kind: null });
      continue;
    }
    if (notes.length === 0) {
      notes.push({ commit: null, title: untitled, paragraphs: [], kind: null });
    }
    notes[notes.length - 1]!.paragraphs.push(paragraph);
  }
  return notes.filter((note) => note.paragraphs.length > 0);
}

/**
 * A build's pictures: each room and item picture's path under the renderer
 * (`room-art/<key>.webp`) and the SHA-256 of its bytes. Written beside
 * `index.html` by every build (`scripts/lib/pictures-list.mjs`). A build
 * travels without its pictures, 272 MB of them, so this says which the
 * installed program already has and which are fetched.
 */
export type Pictures = Readonly<Record<string, string>>;
export const PICTURES_FILE = 'pictures.json';
/** The folders of the renderer whose files are pictures, left out of a build. */
export const PICTURE_FOLDERS = ['room-art', 'item-art'] as const;

// Folders may come first: `item-art/portraits/` is one inside a picture folder.
const PICTURE_IN_FOLDER = /^(?:[0-9A-Za-z_-]+\/)*[0-9A-Za-z_-]+\.[0-9a-z]+$/;

/** Whether a path under the renderer names a picture. */
export function isPicturePath(candidate: string): boolean {
  const slash = candidate.indexOf('/');
  return (
    PICTURE_FOLDERS.some((folder) => folder === candidate.slice(0, slash)) &&
    PICTURE_IN_FOLDER.test(candidate.slice(slash + 1))
  );
}

export function asPictures(raw: unknown): Pictures | null {
  if (!isRecord(raw)) return null;
  const whole = Object.entries(raw).every(
    ([at, hash]) => isPicturePath(at) && typeof hash === 'string' && SHA256.test(hash)
  );
  return whole ? (raw as Record<string, string>) : null;
}

/** What a fetched picture is kept as: its bytes' hash, with the extension its path has. */
export function pictureFileName(at: string, hash: string): string {
  return `${hash}${at.slice(at.lastIndexOf('.'))}`;
}

/** Where one picture of a commit is fetched from: the repository tracks them. */
export function pictureUrl(commit: string, at: string): string {
  return `https://raw.githubusercontent.com/rayzorben/mudengine/${commit}/src/renderer/public/${at}`;
}

/** A build a window may offer. */
export interface UpdateOffer {
  commit: string;
  version: string;
  builtAt: string;
  channel: UpdateChannel;
  /** What changed since the build that is running, newest first. */
  notes: UpdateNote[];
  /** It asks for a newer installed program than this one, so it was not downloaded. */
  needsInstaller: boolean;
}

/** What a window is told about updates. Null from a host that does not update itself. */
export interface UpdateState {
  channel: UpdateChannel;
  /** Downloaded and ready, or wanting a new installer; null when the channel has nothing newer. */
  offered: UpdateOffer | null;
  /** The offered build is the one the next start runs. */
  chosen: boolean;
  /** A check is under way. */
  checking: boolean;
  /** When the channel last answered, or null before it has. */
  checkedAt: number | null;
  /** Why the last check or download came to nothing, as a sentence, or null. */
  problem: string | null;
}
