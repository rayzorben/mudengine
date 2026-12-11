/**
 * Follows the chosen channel: asks for its `update.json` once an hour,
 * downloads a newer build, and publishes what is offered. A downloaded build
 * is used only once it is chosen, by the player or by `updates.always`, which
 * writes `current.json` for the next start to read (`startChoice.ts`).
 * Desktop and installed only; `updates.ts` composes it.
 */
import fs from 'node:fs';
import path from 'node:path';

import { writeWhole } from '../app/writeWhole';
import {
  asPictures,
  isCommit,
  manifestUrl,
  notesSince,
  pictureFileName,
  PICTURES_FILE,
  sameCommit,
  type UpdateChannel,
  type UpdateHost,
  type UpdateManifest,
  type UpdateOffer,
  type UpdateState
} from '../../shared/update';
import type { UpdatesConfig } from '../../shared/updateConfig';
import { errorMessage, isRecord } from '../../shared/values';
import { t } from '../app/i18n';
import { fetchBytes } from './fetchBytes';
import {
  installBuild,
  isInstalled,
  listing,
  type InstallDeps,
  type InstallLimits
} from './installBuild';
import { forget, readCommit, readStarting, writeCommit } from './pointers';
import { BUILD_RENDERER, type UpdateLayout } from '../app/updateLayout';
import { readSignedManifest } from './verify';

/** `tuning.update`'s share of this. */
export interface UpdateLimits extends InstallLimits {
  pollMs: number;
  checkNowEveryMs: number;
  mostManifestBytes: number;
}

/** The build this process is. */
export interface RunningBuild {
  /** The short hash it was stamped with, or null where unstamped. */
  commit: string | null;
  /** The installed program's `SHELL`. */
  shell: number;
  /** Which host is running it. */
  host: UpdateHost;
  /** The whole hash, when it was started from `builds/`; null for the installed program's own. */
  downloaded: string | null;
}

export interface UpdaterDeps extends Pick<InstallDeps, 'installedPictures' | 'fetch'> {
  layout: UpdateLayout;
  running: RunningBuild;
  /** Read through: the options file is hot-reloaded. */
  settings(): UpdatesConfig;
  limits(): UpdateLimits;
  publicKey: string;
  publish(state: UpdateState): void;
  /** Into the update log and every open character's activity record. */
  record(text: string): void;
  /** Ends this process so that the program starts again: every character is hung up. */
  restart(): void;
  /** Whether a character follows a party leader, whose `@update` then decides (`PartyUpdates`). */
  held?(): boolean;
  now?: () => number;
}

/** The channel's last answer as kept on disk: the signed text, checked again when read. */
interface Kept {
  channel: UpdateChannel;
  etag: string | null;
  text: string;
  /** When the manifest in `text` was built, so an older one is told from a newer. */
  builtAt: string;
}

export class Updater {
  private offered: UpdateOffer | null = null;
  private kept: Kept | null = null;
  private checkedAt: number | null = null;
  /** The last ask of the channel, answered or not. */
  private asked: { channel: UpdateChannel; at: number } | null = null;
  private problem: string | null = null;
  /** The build `updates.always` chose in this run, so a hold for a leader takes back only that. */
  private choseItself: string | null = null;
  /** The build last said to wait for a leader's `@update`, so it is said once. */
  private heldNoted: string | null = null;
  private inFlight: Promise<UpdateState> | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** Aborted at `dispose`: a check under way stops at its next step. */
  private readonly stop = new AbortController();
  private readonly now: () => number;

  constructor(private readonly deps: UpdaterDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Offers what the last run downloaded, then asks the channel now and every `pollMs` after. */
  start(): void {
    this.restore();
    this.problem = this.failedNote();
    if (this.problem !== null) this.deps.record(this.problem);
    this.deps.publish(this.state());
    void this.poll();
  }

  state(): UpdateState {
    return {
      channel: this.deps.settings().channel,
      offered: this.offered,
      chosen: this.offered !== null && readCommit(this.deps.layout.current) === this.offered.commit,
      checking: this.inFlight !== null,
      checkedAt: this.checkedAt,
      problem: this.problem
    };
  }

  /** Asks the channel. One ask at a time: a second caller is given the first's answer. */
  check(): Promise<UpdateState> {
    if (this.inFlight === null) {
      this.inFlight = this.ask()
        .catch((error: unknown) => {
          // A broken invariant, not the network: said, and the hourly ask goes on.
          this.problem = t('app.update.checkFailed', { reason: errorMessage(error) });
          this.deps.record(`check failed: ${errorMessage(error)}`);
        })
        .then(() => {
          this.inFlight = null;
          const state = this.state();
          if (!this.stopped) this.deps.publish(state);
          return state;
        });
      this.deps.publish(this.state());
    }
    return this.inFlight;
  }

  /**
   * A check the player asked for. It also gives a build set aside for not
   * starting another try: a quit before the first window reads the same as a
   * build that cannot start, and this is the way back from that.
   *
   * The channel is asked at most once every `checkNowEveryMs`, whoever asked
   * last: a press sooner is answered with what is known, and said. A channel
   * changed in between is asked at once, since nothing is known of it, and so
   * is one with a build set aside, which only this press brings back.
   */
  checkNow(): Promise<UpdateState> {
    const { channel } = this.deps.settings();
    const failed = readCommit(this.deps.layout.failed);
    const since = this.asked?.channel === channel ? this.now() - this.asked.at : null;
    const every = this.deps.limits().checkNowEveryMs;
    if (this.inFlight === null && failed === null && since !== null && since < every) {
      this.deps.record(
        `refused: the ${channel} channel was asked ${Math.round(since / 1000)}s ago, and is asked by hand once every ${Math.round(every / 1000)}s`
      );
      return Promise.resolve(this.state());
    }
    if (failed !== null && this.inFlight === null) {
      this.deps.record(`check asked for by hand: build ${failed} may be offered again`);
      forget(this.deps.layout.failed);
      // Without its etag the channel's answer is read whole, and so offered.
      if (this.kept !== null) this.kept = { ...this.kept, etag: null };
    }
    return this.check();
  }

  /** Use the offered build at the next start, or go back to starting the build that is running. */
  choose(use: boolean): UpdateState {
    const { layout } = this.deps;
    if (use) {
      if (this.offered === null || this.offered.needsInstaller) {
        this.deps.record('refused: no downloaded build to use at the next start');
      } else {
        this.deps.record(`build ${this.offered.commit} runs at the next start`);
        writeCommit(layout.current, this.offered.commit);
      }
    } else {
      this.startRunning();
    }
    this.choseItself = null;
    const state = this.state();
    this.deps.publish(state);
    return state;
  }

  /**
   * Whether a character follows a party leader changed: Always Update uses
   * the offered build now, or holds it for the leader's `@update`.
   */
  reconsider(): void {
    if (this.stopped) return;
    this.useIfAlways();
    this.deps.publish(this.state());
  }

  /** The next start runs the build that is running now. */
  private startRunning(): void {
    const { layout, running } = this.deps;
    if (running.downloaded !== null) {
      this.deps.record(`build ${running.downloaded}, the one running, runs at the next start`);
      writeCommit(layout.current, running.downloaded);
    } else {
      this.deps.record('the installed build runs at the next start');
      forget(layout.current);
    }
  }

  /**
   * Starts the client again now, on the build chosen for the next start.
   * Refused unless one is chosen: a restart hangs up every character, and
   * with nothing chosen it would come back as the same build.
   */
  restartNow(): boolean {
    const state = this.state();
    if (!state.chosen || state.offered === null) {
      this.deps.record('refused: a restart was asked for with no update chosen');
      return false;
    }
    this.deps.record(`restarting now to run build ${state.offered.commit}`);
    this.deps.restart();
    return true;
  }

  /**
   * A window drew: the build that is running started, so its mark comes off.
   * By commit as well as by pid: two launches at once both write the mark, and
   * the one turned away may have written last.
   */
  started(): void {
    const { layout, running } = this.deps;
    const mark = readStarting(layout.starting);
    if (mark === null) return;
    if (mark.pid === process.pid || mark.commit === running.downloaded) forget(layout.starting);
  }

  /**
   * Stops the hourly ask and any check under way. The start mark is left as
   * it is: only a drawn window takes it off, so a build that reaches its
   * teardown without drawing one is still read as not having started.
   */
  dispose(): void {
    this.stop.abort();
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private get stopped(): boolean {
    return this.stop.signal.aborted;
  }

  private async poll(): Promise<void> {
    await this.check();
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.poll(), this.deps.limits().pollMs);
    this.timer.unref();
  }

  private async ask(): Promise<void> {
    const { channel } = this.deps.settings();
    const limits = this.deps.limits();
    this.asked = { channel, at: this.now() };
    if (this.kept !== null && this.kept.channel !== channel) {
      // The other channel's answer says nothing about this one.
      this.deps.record(
        `now following the ${channel} channel; what ${this.kept.channel} offered is dropped`
      );
      this.kept = null;
      this.offered = null;
    }
    const got = await fetchBytes(manifestUrl(channel), {
      timeoutMs: limits.requestMs,
      mostBytes: limits.mostManifestBytes,
      ifNoneMatch: this.kept?.etag ?? null,
      signal: this.stop.signal,
      fetch: this.deps.fetch
    });
    if (this.stopped) return;
    switch (got.kind) {
      case 'failed':
        this.problem = t('app.update.checkFailed', { reason: got.reason });
        this.deps.record(`${channel} channel: ${got.reason}`);
        return;
      case 'absent':
      // Nothing is published yet, or the channel's file is being replaced
      // this minute. Either way what was offered before stands.
      case 'unchanged':
        this.answered(this.failedNote());
        break;
      case 'bytes':
        await this.read(channel, Buffer.from(got.bytes).toString('utf8'), got.etag);
        break;
      default: {
        const never: never = got;
        return never;
      }
    }
    if (this.stopped) return;
    this.useIfAlways();
    await this.prune();
  }

  private answered(problem: string | null): void {
    this.checkedAt = this.now();
    this.problem = problem;
  }

  private async read(channel: UpdateChannel, text: string, etag: string | null): Promise<void> {
    const manifest = readSignedManifest(text, this.deps.publicKey);
    if (manifest === null || manifest.channel !== channel) {
      this.answered(t('app.update.notSigned'));
      this.deps.record(
        `refused: the ${channel} channel's update.json is not signed by the project's key`
      );
      return;
    }
    if (this.kept !== null && Date.parse(manifest.builtAt) < Date.parse(this.kept.builtAt)) {
      // A signed manifest never expires, so an old one served again is told by its date.
      this.answered(t('app.update.olderThanSeen'));
      this.deps.record(
        `refused: the ${channel} channel answered with build ${manifest.commit} of ${manifest.builtAt}, older than the one of ${this.kept.builtAt} it had before`
      );
      return;
    }
    const offer = await this.offerOf(manifest);
    if (this.stopped) return;
    if ('problem' in offer) {
      // Not kept: with no etag the next ask reads the manifest again and tries again.
      this.answered(offer.problem);
      return;
    }
    this.offered = offer.offered;
    this.answered(offer.note);
    this.kept = { channel, etag, text, builtAt: manifest.builtAt };
    await writeWhole(this.deps.layout.state, `${JSON.stringify(this.kept)}\n`);
  }

  /** What a signed manifest comes to: an offer, nothing newer, or why its build is not on disk. */
  private async offerOf(
    manifest: UpdateManifest
  ): Promise<{ offered: UpdateOffer | null; note: string | null } | { problem: string }> {
    const { layout, running } = this.deps;
    if (this.isRunning(manifest)) return { offered: null, note: null };
    if (!manifest.hosts.includes(running.host)) {
      // Said once a manifest: the etag is kept, so the same one is not read again.
      this.deps.record(
        `build ${manifest.commit} is not offered: it runs on ${manifest.hosts.join(', ')}, not ${running.host}`
      );
      return { offered: null, note: t('app.update.notForThisHost') };
    }
    const failed = readCommit(layout.failed);
    // Not offered again, or `updates.always` would start it at every launch.
    if (failed === manifest.commit) return { offered: null, note: this.failedNote() };
    if (failed !== null) {
      this.deps.record(
        `build ${failed} is no longer set aside: the channel has ${manifest.commit}`
      );
      forget(layout.failed);
    }
    const offered = this.offerFrom(manifest);
    if (offered.needsInstaller) {
      if (this.offered?.commit !== manifest.commit) {
        this.deps.record(`build ${manifest.commit} needs a new installer, so it is not downloaded`);
      }
    } else if (!isInstalled(layout, manifest.commit)) {
      this.deps.record(`downloading build ${manifest.commit}, ${manifest.size} bytes`);
      const installed = await installBuild(manifest, { ...this.deps, signal: this.stop.signal });
      if (!installed.ok) {
        this.deps.record(`build ${manifest.commit} was not downloaded: ${installed.reason}`);
        return { problem: t('app.update.downloadFailed', { reason: installed.reason }) };
      }
      this.deps.record(`build ${manifest.commit} is downloaded and offered`);
    }
    return { offered, note: null };
  }

  private isRunning(manifest: UpdateManifest): boolean {
    const { running } = this.deps;
    return sameCommit(running.commit, manifest.commit) || running.downloaded === manifest.commit;
  }

  /**
   * Any build the channel has that is not the one running is offered, an
   * older one included: a client that followed commits and is set back to
   * releases is offered the last release, which is what was asked for.
   */
  private offerFrom(manifest: UpdateManifest): UpdateOffer {
    const { running } = this.deps;
    return {
      commit: manifest.commit,
      version: manifest.version,
      builtAt: manifest.builtAt,
      channel: manifest.channel,
      notes: notesSince(manifest.notes, running.commit),
      needsInstaller: manifest.shell > running.shell
    };
  }

  /** The sentence for a build whose last start did not finish, or null when none is recorded. */
  private failedNote(): string | null {
    const failed = readCommit(this.deps.layout.failed);
    return failed === null ? null : t('app.update.didNotStart', { commit: failed.slice(0, 8) });
  }

  private useIfAlways(): void {
    if (!this.deps.settings().always) return;
    if (this.offered === null || this.offered.needsInstaller) return;
    const { commit } = this.offered;
    const current = this.deps.layout.current;
    if (this.deps.held?.() === true) {
      if (this.heldNoted === commit) return;
      this.heldNoted = commit;
      this.deps.record(`build ${commit} waits for the party leader's @update (updates.always)`);
      // Taken back only where this rule chose it: a build the player chose stays chosen.
      if (this.choseItself === commit && readCommit(current) === commit) this.startRunning();
      this.choseItself = null;
      return;
    }
    this.heldNoted = null;
    if (readCommit(current) === commit) return;
    this.deps.record(`build ${commit} runs at the next start (updates.always)`);
    writeCommit(current, commit);
    this.choseItself = commit;
  }

  /** The last run's offer, when its channel is still the one followed and its build is still there. */
  private restore(): void {
    const { layout } = this.deps;
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(layout.state, 'utf8'));
    } catch {
      // Nothing kept, or cut short: the first ask reads the channel whole.
      return;
    }
    if (!isRecord(raw) || typeof raw['text'] !== 'string') return;
    const manifest = readSignedManifest(raw['text'], this.deps.publicKey);
    if (manifest === null || manifest.channel !== this.deps.settings().channel) return;
    if (this.isRunning(manifest) || readCommit(layout.failed) === manifest.commit) return;
    if (!manifest.hosts.includes(this.deps.running.host)) return;
    const offered = this.offerFrom(manifest);
    if (!offered.needsInstaller && !isInstalled(layout, manifest.commit)) return;
    const etag = typeof raw['etag'] === 'string' ? raw['etag'] : null;
    this.kept = { channel: manifest.channel, etag, text: raw['text'], builtAt: manifest.builtAt };
    this.offered = offered;
  }

  /** Removes the builds no start can run, and the fetched pictures none of the rest names. */
  private async prune(): Promise<void> {
    const { layout, running } = this.deps;
    const keep = new Set(
      [running.downloaded, readCommit(layout.current), this.offered?.commit ?? null]
        .filter(isCommit)
        // A build wanting a new installer is offered without being on disk.
        .filter((commit) => isInstalled(layout, commit))
    );
    for (const name of await listing(layout.builds)) {
      if (keep.has(name)) continue;
      this.deps.record(`removing ${name} from builds: no start runs it`);
      await fs.promises.rm(path.join(layout.builds, name), { recursive: true, force: true });
    }
    const named = new Set<string>();
    for (const commit of keep) {
      const list = path.join(layout.build(commit), BUILD_RENDERER, PICTURES_FILE);
      const pictures = await fs.promises.readFile(list, 'utf8').then(
        (text) => asPictures(JSON.parse(text) as unknown),
        () => null
      );
      // A kept build whose list cannot be read: nothing is removed on a guess.
      if (pictures === null) return;
      for (const [at, hash] of Object.entries(pictures)) named.add(pictureFileName(at, hash));
    }
    const unnamed = [...(await listing(layout.pictures))].filter((name) => !named.has(name));
    if (unnamed.length === 0) return;
    this.deps.record(`removing ${unnamed.length} fetched pictures no build on disk names`);
    for (const name of unnamed) {
      await fs.promises.rm(path.join(layout.pictures, name), { force: true });
    }
  }
}
