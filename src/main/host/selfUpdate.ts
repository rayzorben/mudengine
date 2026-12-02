/**
 * What the desktop host knows about updating itself: whether it was started
 * through the start file, which build is running, and where a downloaded
 * build's pictures are read from. A downloaded build has no pictures of its
 * own (272 MB of them stay with the installed program), so its window's
 * picture requests are answered from the installed program, or from the home
 * for a picture the build has that the installed program lacks.
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  asPictures,
  isCommit,
  isPicturePath,
  pictureFileName,
  PICTURES_FILE,
  type Pictures
} from '../../shared/update';
import { SHELL_ENV, updateLayout } from '../update/updateLayout';
import type { SelfUpdate } from './Host';

export function selfUpdateOf(from: {
  packaged: boolean;
  env: NodeJS.ProcessEnv;
  /** The installed program's own directory, holding its `out/`. */
  appPath: string;
  rendererDir: string;
  relaunch: SelfUpdate['relaunch'];
}): SelfUpdate | null {
  const shell = Number.parseInt(from.env[SHELL_ENV] ?? '', 10);
  // A checkout, or an entry started without the start file: nothing chooses its build.
  if (!from.packaged || !Number.isInteger(shell) || shell < 1) return null;
  const installedRenderer = path.join(from.appPath, 'out', 'renderer');
  // A build's renderer is `<home>/updates/builds/<commit>/out/renderer`.
  const build = path.basename(path.dirname(path.dirname(from.rendererDir)));
  const own = path.resolve(from.rendererDir) === path.resolve(installedRenderer);
  return {
    shell,
    installedRenderer,
    downloaded: !own && isCommit(build) ? build : null,
    relaunch: from.relaunch
  };
}

/** The list of pictures beside a renderer's `index.html`, or null where there is none. */
export function picturesOf(rendererDir: string): Pictures | null {
  try {
    return asPictures(JSON.parse(fs.readFileSync(path.join(rendererDir, PICTURES_FILE), 'utf8')));
  } catch {
    // An installed program from before builds listed their pictures.
    return null;
  }
}

export interface PictureSources {
  /** The running build's renderer, which the window asks under. */
  rendererDir: string;
  installedRenderer: string;
  /** `updates/pictures/` under the home. */
  fetchedDir: string;
  wanted: Pictures | null;
  installed: Pictures | null;
}

/** Where a downloaded build's pictures are, for a host whose window asks under `rendererDir`. */
export function pictureSourcesOf(
  selfUpdate: Pick<SelfUpdate, 'installedRenderer'>,
  rendererDir: string,
  homeRoot: string
): PictureSources {
  return {
    rendererDir,
    installedRenderer: selfUpdate.installedRenderer,
    fetchedDir: updateLayout(homeRoot).pictures,
    wanted: picturesOf(rendererDir),
    installed: picturesOf(selfUpdate.installedRenderer)
  };
}

/**
 * Where the file a window asked for is read from instead, or null when it is
 * read where it was asked for: anything that is not a picture.
 */
export function pictureFile(asked: string, sources: PictureSources): string | null {
  const at = path.relative(sources.rendererDir, asked).split(path.sep).join('/');
  if (!isPicturePath(at)) return null;
  const hash = sources.wanted?.[at];
  // The build names other bytes than the installed program has: the fetched ones.
  if (hash !== undefined && sources.installed?.[at] !== hash) {
    return path.join(sources.fetchedDir, pictureFileName(at, hash));
  }
  return path.join(sources.installedRenderer, ...at.split('/'));
}
