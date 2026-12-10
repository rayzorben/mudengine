import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildUrl, manifestUrl, pictureFileName, pictureUrl } from '../../../shared/update';
import type { Pictures, UpdateState } from '../../../shared/update';
import type { UpdatesConfig } from '../../../shared/updateConfig';
import { readCommit, readStarting, writeCommit, writeStarting } from '../pointers';
import { Updater, type RunningBuild } from '../Updater';
import { BUILD_FACTS, BUILD_MAIN, updateLayout, type UpdateLayout } from '../../app/updateLayout';
import { turnedAway } from '../updates';
import { ChannelFake, sha256 } from './channelFake';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const RUNNING = '12345678';

describe('the updater', () => {
  let layout: UpdateLayout;
  let channel: ChannelFake;
  let settings: UpdatesConfig;
  let installed: Pictures | null;
  let published: UpdateState[];
  let recorded: string[];
  let restarts: number;
  let clock: number;
  let held: boolean;
  const made: Updater[] = [];

  function updater(
    running: Partial<RunningBuild> = {},
    fetching: typeof fetch = channel.fetch
  ): Updater {
    const one = new Updater({
      layout,
      running: { commit: RUNNING, shell: 1, host: 'electron', downloaded: null, ...running },
      settings: () => settings,
      limits: () => ({
        pollMs: 3_600_000,
        checkNowEveryMs: 60_000,
        requestMs: 5_000,
        downloadMs: 5_000,
        mostManifestBytes: 1_000_000,
        mostBuildBytes: 1_000_000,
        mostUnpackedBytes: 1_000_000,
        picturesAtOnce: 2
      }),
      publicKey: channel.publicKey,
      installedPictures: () => Promise.resolve(installed),
      publish: (state) => published.push(state),
      record: (text) => recorded.push(text),
      restart: () => {
        restarts += 1;
      },
      held: () => held,
      fetch: fetching,
      now: () => clock
    });
    made.push(one);
    return one;
  }

  const onDisk = (commit: string): boolean =>
    fs.existsSync(path.join(layout.build(commit), BUILD_FACTS)) &&
    fs.existsSync(path.join(layout.build(commit), BUILD_MAIN));

  beforeEach(() => {
    layout = updateLayout(fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-update-')));
    channel = new ChannelFake();
    settings = { channel: 'commit', always: false };
    installed = {};
    published = [];
    recorded = [];
    restarts = 0;
    clock = 1_000;
    held = false;
  });
  afterEach(() => {
    for (const one of made.splice(0)) one.dispose();
    fs.rmSync(path.dirname(layout.dir), { recursive: true, force: true });
  });

  it('offers nothing from a channel nothing is published on', async () => {
    const state = await updater().check();
    expect(state).toMatchObject({
      channel: 'commit',
      offered: null,
      problem: null,
      checkedAt: 1_000
    });
  });

  it('downloads a newer build and offers it without using it', async () => {
    channel.publish({ channel: 'commit', commit: A });
    const one = updater();
    const state = await one.check();
    // The build is here and offered, which is when "not used" means something.
    expect(state.offered).toMatchObject({ commit: A, channel: 'commit', needsInstaller: false });
    expect(state.offered?.notes).toHaveLength(1);
    expect(onDisk(A)).toBe(true);
    expect(state.chosen).toBe(false);
    expect(readCommit(layout.current)).toBeNull();
    expect(published.at(-1)).toEqual(state);
    expect(recorded).toEqual([
      expect.stringContaining(`downloading build ${A}`),
      `build ${A} is downloaded and offered`
    ]);
  });

  it('records each choice before it is written', async () => {
    channel.publish({ channel: 'commit', commit: A });
    const seen: Array<{ text: string; current: string | null }> = [];
    const one = updater();
    await one.check();
    const record = recorded.push.bind(recorded);
    recorded.push = (text: string) => {
      seen.push({ text, current: readCommit(layout.current) });
      return record(text);
    };
    one.choose(true);
    one.choose(false);
    expect(seen).toEqual([
      { text: `build ${A} runs at the next start`, current: null },
      { text: 'the installed build runs at the next start', current: A }
    ]);
  });

  it('stops a check under way when the client quits, and writes nothing after', async () => {
    channel.publish({ channel: 'commit', commit: A });
    settings = { channel: 'commit', always: true };
    const one = updater();
    const checking = one.check();
    one.dispose();
    const state = await checking;
    expect(state.offered).toBeNull();
    expect(onDisk(A)).toBe(false);
    expect(readCommit(layout.current)).toBeNull();
    // Positive control: the same channel, asked by a client that is not quitting.
    expect((await updater().check()).offered?.commit).toBe(A);
  });

  it('refuses an older manifest than the channel had before', async () => {
    const one = updater();
    channel.publish({ channel: 'commit', commit: B, builtAt: '2026-12-02T00:00:00.000Z' });
    expect((await one.check()).offered?.commit).toBe(B);
    channel.publish({ channel: 'commit', commit: A, builtAt: '2026-12-01T00:00:00.000Z' });
    const state = await one.check();
    expect(state.offered?.commit).toBe(B);
    expect(state.problem).toContain('older build');
    expect(onDisk(A)).toBe(false);
    expect(recorded.at(-1)).toContain('refused');
  });

  it('offers a build set aside for not starting again when a check is asked for by hand', async () => {
    channel.publish({ channel: 'commit', commit: A });
    writeCommit(layout.failed, A);
    const one = updater();
    // The hourly ask leaves it set aside.
    expect((await one.check()).offered).toBeNull();
    // Pressed inside the minute of that ask, and still asked: only this press brings it back.
    const state = await one.checkNow();
    expect(state.offered?.commit).toBe(A);
    expect(state.problem).toBeNull();
    expect(readCommit(layout.failed)).toBeNull();
  });

  it('asks the channel for Check Now at most once a minute, whoever asked last', async () => {
    const one = updater();
    await one.check();
    channel.publish({ channel: 'commit', commit: A });
    clock += 59_999;
    // A press inside the minute is answered with what is known, and nothing is asked.
    expect((await one.checkNow()).offered).toBeNull();
    expect(channel.count(manifestUrl('commit'))).toBe(1);
    expect(recorded.at(-1)).toBe(
      'refused: the commit channel was asked 60s ago, and is asked by hand once every 60s'
    );

    clock += 1;
    expect((await one.checkNow()).offered?.commit).toBe(A);
    expect(channel.count(manifestUrl('commit'))).toBe(2);
    // And the press after that one waits its own minute.
    await one.checkNow();
    expect(channel.count(manifestUrl('commit'))).toBe(2);
  });

  it('asks a channel just changed to at once', async () => {
    const one = updater();
    await one.check();
    settings = { channel: 'release', always: false };
    await one.checkNow();
    expect(channel.asked).toEqual([manifestUrl('commit'), manifestUrl('release')]);
  });

  it('restarts only onto a build that is chosen, and says so first', async () => {
    channel.publish({ channel: 'commit', commit: A });
    const one = updater();
    await one.check();
    expect(one.restartNow()).toBe(false);
    expect(restarts).toBe(0);
    expect(recorded.at(-1)).toContain('refused');

    one.choose(true);
    const before = recorded.length;
    recorded.push = ((push) => (text: string) => {
      // Said while the client is still up.
      expect(restarts).toBe(0);
      return push(text);
    })(recorded.push.bind(recorded));
    expect(one.restartNow()).toBe(true);
    expect(restarts).toBe(1);
    expect(recorded.slice(before)).toEqual([`restarting now to run build ${A}`]);
  });

  it('runs the offered build at the next start once it is chosen, and not once it is put back', async () => {
    channel.publish({ channel: 'commit', commit: A });
    const one = updater();
    await one.check();
    expect(one.choose(true).chosen).toBe(true);
    expect(readCommit(layout.current)).toBe(A);
    expect(one.choose(false).chosen).toBe(false);
    expect(readCommit(layout.current)).toBeNull();
    expect(recorded).toContain(`build ${A} runs at the next start`);
    expect(recorded).toContain('the installed build runs at the next start');
  });

  it('puts back the downloaded build that is running, not the installed one', async () => {
    channel.publish({ channel: 'commit', commit: B });
    const one = updater({ commit: A.slice(0, 8), downloaded: A });
    writeCommit(layout.current, A);
    await one.check();
    one.choose(true);
    expect(readCommit(layout.current)).toBe(B);
    one.choose(false);
    expect(readCommit(layout.current)).toBe(A);
  });

  it('uses each downloaded build at the next start when told always to', async () => {
    settings = { channel: 'commit', always: true };
    channel.publish({ channel: 'commit', commit: A });
    const state = await updater().check();
    expect(state.offered?.commit).toBe(A);
    expect(state.chosen).toBe(true);
    expect(readCommit(layout.current)).toBe(A);
  });

  it('holds the build for a party leader while a character follows one, and uses it after', async () => {
    settings = { channel: 'commit', always: true };
    held = true;
    channel.publish({ channel: 'commit', commit: A });
    const one = updater();
    const state = await one.check();
    expect(state.offered?.commit).toBe(A);
    expect(state.chosen).toBe(false);
    expect(readCommit(layout.current)).toBeNull();
    one.reconsider();
    const waits = `build ${A} waits for the party leader's @update (updates.always)`;
    expect(recorded.filter((text) => text === waits)).toHaveLength(1);
    held = false;
    one.reconsider();
    expect(readCommit(layout.current)).toBe(A);
    expect(published.at(-1)?.chosen).toBe(true);
  });

  it('takes back the build it chose itself once a character follows, never one the player chose', async () => {
    settings = { channel: 'commit', always: true };
    channel.publish({ channel: 'commit', commit: A });
    const one = updater();
    await one.check();
    expect(readCommit(layout.current)).toBe(A);
    held = true;
    one.reconsider();
    expect(readCommit(layout.current)).toBeNull();

    one.choose(true);
    held = false;
    one.reconsider();
    held = true;
    one.reconsider();
    expect(readCommit(layout.current)).toBe(A);
  });

  it('offers nothing when the channel has the build that is running', async () => {
    channel.publish({ channel: 'commit', commit: `${RUNNING}${'0'.repeat(32)}` });
    const state = await updater().check();
    expect(state.offered).toBeNull();
    expect(channel.asked).toEqual([manifestUrl('commit')]);
  });

  it('asks again with the etag and downloads nothing twice', async () => {
    const manifest = channel.publish({ channel: 'commit', commit: A });
    const one = updater();
    await one.check();
    const state = await one.check();
    expect(state.offered?.commit).toBe(A);
    expect(channel.count(manifestUrl('commit'))).toBe(2);
    expect(channel.count(buildUrl(manifest))).toBe(1);
  });

  it('refuses a manifest signed with another key', async () => {
    channel.publish({ channel: 'commit', commit: A, wrongKey: true });
    const state = await updater().check();
    expect(state.offered).toBeNull();
    expect(state.problem).toContain('not signed');
    expect(channel.asked).toEqual([manifestUrl('commit')]);
    expect(onDisk(A)).toBe(false);
  });

  it("refuses one channel's manifest served as the other's", async () => {
    channel.publish({ channel: 'release', commit: A });
    const signedForRelease = await channel.fetch(manifestUrl('release'));
    channel.serve(manifestUrl('commit'), new Uint8Array(await signedForRelease.arrayBuffer()));
    const state = await updater().check();
    expect(state.offered).toBeNull();
    expect(state.problem).toContain('not signed');
  });

  it('refuses a build that is not the bytes the manifest names, and tries again at the next ask', async () => {
    channel.publish({ channel: 'commit', commit: A, altered: true });
    const one = updater();
    const refused = await one.check();
    expect(refused.offered).toBeNull();
    expect(refused.problem).toContain('not downloaded');
    expect(onDisk(A)).toBe(false);

    channel.publish({ channel: 'commit', commit: A });
    expect((await one.check()).offered?.commit).toBe(A);
    expect(onDisk(A)).toBe(true);
  });

  it('refuses an archive that is not a whole build', async () => {
    // Without its `package.json` a build's first start ends at its first `import`.
    channel.publish({ channel: 'commit', commit: A, noPackage: true });
    const one = updater();
    const state = await one.check();
    expect(state.offered).toBeNull();
    expect(state.problem).toContain('not an archive of a build');
    expect(onDisk(A)).toBe(false);
    // Positive control: the same commit with the file is offered.
    channel.publish({ channel: 'commit', commit: A });
    expect((await one.check()).offered?.commit).toBe(A);
  });

  it('offers a build wanting a newer installed program as an installer, and downloads none of it', async () => {
    const manifest = channel.publish({ channel: 'commit', commit: A, shell: 2 });
    const one = updater();
    const state = await one.check();
    expect(state.offered).toMatchObject({ commit: A, needsInstaller: true });
    expect(channel.count(buildUrl(manifest))).toBe(0);
    expect(one.choose(true).chosen).toBe(false);
    expect(readCommit(layout.current)).toBeNull();
    expect(recorded.at(-1)).toContain('refused');
  });

  it('fetches the pictures a build has that the installed program lacks', async () => {
    const same = Buffer.from('same picture');
    const redrawn = Buffer.from('redrawn picture');
    const added = Buffer.from('new picture');
    installed = {
      'room-art/same.webp': sha256(same),
      'item-art/redrawn.webp': sha256(Buffer.from('old picture'))
    };
    channel.publish({
      channel: 'commit',
      commit: A,
      pictures: {
        'room-art/same.webp': sha256(same),
        'item-art/redrawn.webp': sha256(redrawn),
        'room-art/added.webp': sha256(added)
      }
    });
    channel.picture(A, 'item-art/redrawn.webp', redrawn);
    channel.picture(A, 'room-art/added.webp', added);

    expect((await updater().check()).offered?.commit).toBe(A);
    const kept = (at: string, bytes: Uint8Array): string =>
      path.join(layout.pictures, pictureFileName(at, sha256(bytes)));
    expect(fs.readFileSync(kept('item-art/redrawn.webp', redrawn))).toEqual(redrawn);
    expect(fs.readFileSync(kept('room-art/added.webp', added))).toEqual(added);
    expect(channel.count(pictureUrl(A, 'room-art/same.webp'))).toBe(0);
  });

  it('does not offer a build one of whose pictures is missing or altered', async () => {
    const added = Buffer.from('new picture');
    const pictures = { 'room-art/added.webp': sha256(added) };
    channel.publish({ channel: 'commit', commit: A, pictures });
    const one = updater();
    expect((await one.check()).problem).toContain('room-art/added.webp');
    expect(onDisk(A)).toBe(false);

    channel.picture(A, 'room-art/added.webp', Buffer.from('another picture'));
    expect((await one.check()).problem).toContain('not the picture');
    expect(onDisk(A)).toBe(false);

    channel.picture(A, 'room-art/added.webp', added);
    expect((await one.check()).offered?.commit).toBe(A);
  });

  it('does not offer a build whose last start did not finish, until the channel has another', async () => {
    settings = { channel: 'commit', always: true };
    channel.publish({ channel: 'commit', commit: A });
    writeCommit(layout.failed, A);
    const one = updater();
    const state = await one.check();
    expect(state.offered).toBeNull();
    expect(state.problem).toContain('did not finish starting');
    expect(readCommit(layout.current)).toBeNull();

    channel.publish({ channel: 'commit', commit: B });
    const next = await one.check();
    expect(next.offered?.commit).toBe(B);
    expect(next.problem).toBeNull();
    expect(readCommit(layout.failed)).toBeNull();
  });

  it('offers what the last run downloaded before the channel answers', async () => {
    channel.publish({ channel: 'commit', commit: A });
    await updater().check();
    const before = channel.asked.length;

    const again = updater();
    again.start();
    // `start` publishes what it restored before its first ask has an answer.
    expect(published.at(-2)?.offered?.commit).toBe(A);
    expect(again.state().checking).toBe(true);
    const state = await again.check();
    expect(state.offered?.commit).toBe(A);
    // That ask carried the etag, so the build was not fetched a second time.
    expect(channel.asked.slice(before)).toEqual([manifestUrl('commit')]);
  });

  it('removes a build no start can run, and keeps the one chosen', async () => {
    channel.publish({ channel: 'commit', commit: A });
    const one = updater();
    await one.check();
    one.choose(true);
    channel.publish({ channel: 'commit', commit: B });
    const state = await one.check();
    expect(state.offered?.commit).toBe(B);
    // A is still what the next start runs, so both stay.
    expect(onDisk(A)).toBe(true);
    expect(onDisk(B)).toBe(true);

    one.choose(true);
    await one.check();
    expect(onDisk(B)).toBe(true);
    expect(onDisk(A)).toBe(false);
  });

  it("forgets the other channel's answer when the channel is changed", async () => {
    channel.publish({ channel: 'commit', commit: A });
    const one = updater();
    expect((await one.check()).offered?.commit).toBe(A);
    settings = { channel: 'release', always: false };
    const state = await one.check();
    expect(state.channel).toBe('release');
    expect(state.offered).toBeNull();
    expect(channel.asked.at(-1)).toBe(manifestUrl('release'));
  });

  it('says why when the channel cannot be reached, and keeps what was offered', async () => {
    channel.publish({ channel: 'commit', commit: A });
    const down: typeof fetch = () => Promise.reject(new Error('getaddrinfo ENOTFOUND github.com'));
    let fetching = channel.fetch;
    const one = updater({}, (input, init) => fetching(input, init));
    expect((await one.check()).offered?.commit).toBe(A);
    fetching = down;
    const state = await one.check();
    expect(state.problem).toContain('ENOTFOUND');
    expect(state.offered?.commit).toBe(A);
  });

  it('does not offer the web host a build that cannot run under it, and downloads none of it', async () => {
    const manifest = channel.publish({ channel: 'commit', commit: A, hosts: ['electron'] });
    const web = updater({ host: 'web' });
    const state = await web.check();
    expect(state.offered).toBeNull();
    expect(state.problem).toContain('does not run in the browser client');
    expect(channel.count(buildUrl(manifest))).toBe(0);
    expect(recorded.at(-1)).toContain('runs on electron, not web');
    // Positive control: the desktop is offered the same build.
    expect((await updater().check()).offered?.commit).toBe(A);
  });

  it('says so when a newer build ends another being set aside', async () => {
    channel.publish({ channel: 'commit', commit: B });
    writeCommit(layout.failed, A);
    await updater().check();
    expect(recorded[0]).toBe(`build ${A} is no longer set aside: the channel has ${B}`);
    expect(readCommit(layout.failed)).toBeNull();
  });

  describe('the mark of a build that is starting', () => {
    // A pid no process has: the launch that wrote the mark is gone.
    const GONE = 2 ** 22 + 1;

    it('comes off when a window draws, whichever launch of this build wrote it', () => {
      const running = updater({ commit: A.slice(0, 8), downloaded: A });
      writeStarting(layout.starting, { commit: B, pid: GONE });
      running.started();
      // Another build's mark is not this one's to take off.
      expect(readStarting(layout.starting)).toEqual({ commit: B, pid: GONE });

      writeStarting(layout.starting, { commit: A, pid: GONE });
      running.started();
      expect(readStarting(layout.starting)).toBeNull();
    });

    it('stays through a quit that never drew a window', () => {
      const running = updater({ commit: A.slice(0, 8), downloaded: A });
      writeStarting(layout.starting, { commit: A, pid: process.pid });
      running.dispose();
      expect(readStarting(layout.starting)).toEqual({ commit: A, pid: process.pid });
    });

    it('comes off when this launch is turned away, and only its own', () => {
      const home = path.dirname(layout.dir);
      writeStarting(layout.starting, { commit: A, pid: GONE });
      turnedAway(home);
      expect(readStarting(layout.starting)).toEqual({ commit: A, pid: GONE });

      writeStarting(layout.starting, { commit: A, pid: process.pid });
      turnedAway(home);
      expect(readStarting(layout.starting)).toBeNull();
    });
  });
});
