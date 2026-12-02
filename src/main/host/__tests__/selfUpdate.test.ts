import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { pictureFileName } from '../../../shared/update';
import { SHELL_ENV } from '../../update/updateLayout';
import { pictureFile, selfUpdateOf, type PictureSources } from '../selfUpdate';

const A = 'a'.repeat(40);
const app = path.join('/opt', 'mudengine', 'resources', 'app.asar');
const installedRenderer = path.join(app, 'out', 'renderer');
const buildRenderer = path.join('/home', 'me', 'updates', 'builds', A, 'out', 'renderer');

describe('whether a host updates itself', () => {
  const relaunch = (): number => 0;
  const from = { packaged: true, env: { [SHELL_ENV]: '1' }, appPath: app, relaunch };

  it('does when installed and started through the start file', () => {
    expect(selfUpdateOf({ ...from, rendererDir: installedRenderer })).toEqual({
      shell: 1,
      installedRenderer,
      downloaded: null,
      relaunch
    });
  });

  it('names the downloaded build that is running', () => {
    expect(selfUpdateOf({ ...from, rendererDir: buildRenderer })?.downloaded).toBe(A);
  });

  it('does not from a checkout, or with no start file before it', () => {
    expect(selfUpdateOf({ ...from, packaged: false, rendererDir: installedRenderer })).toBeNull();
    expect(selfUpdateOf({ ...from, env: {}, rendererDir: installedRenderer })).toBeNull();
    expect(
      selfUpdateOf({ ...from, env: { [SHELL_ENV]: 'x' }, rendererDir: installedRenderer })
    ).toBeNull();
  });
});

describe("where a downloaded build's window reads a file from", () => {
  const same = 'f'.repeat(64);
  const sources: PictureSources = {
    rendererDir: buildRenderer,
    installedRenderer,
    fetchedDir: path.join('/home', 'me', 'updates', 'pictures'),
    wanted: {
      'room-art/same.webp': same,
      'room-art/redrawn.webp': '1'.repeat(64),
      'item-art/portraits/added.webp': '2'.repeat(64)
    },
    installed: { 'room-art/same.webp': same, 'room-art/redrawn.webp': '0'.repeat(64) }
  };
  const asked = (at: string): string => path.join(buildRenderer, ...at.split('/'));

  it('is the installed program for a picture both have', () => {
    expect(pictureFile(asked('room-art/same.webp'), sources)).toBe(
      path.join(installedRenderer, 'room-art', 'same.webp')
    );
  });

  it('is the home for a picture the build redrew or added', () => {
    expect(pictureFile(asked('room-art/redrawn.webp'), sources)).toBe(
      path.join(sources.fetchedDir, pictureFileName('room-art/redrawn.webp', '1'.repeat(64)))
    );
    expect(pictureFile(asked('item-art/portraits/added.webp'), sources)).toBe(
      path.join(sources.fetchedDir, `${'2'.repeat(64)}.webp`)
    );
  });

  it('is where it was asked for, for anything that is not a picture', () => {
    // Positive control: a picture under the same renderer is redirected.
    expect(pictureFile(asked('room-art/same.webp'), sources)).not.toBeNull();
    expect(pictureFile(asked('index.html'), sources)).toBeNull();
    expect(pictureFile(asked('assets/index.js'), sources)).toBeNull();
    expect(pictureFile(path.join(installedRenderer, 'room-art', 'same.webp'), sources)).toBeNull();
    expect(
      pictureFile(path.join(buildRenderer, 'room-art', '..', 'index.html'), sources)
    ).toBeNull();
  });
});
