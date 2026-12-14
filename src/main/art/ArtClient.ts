/**
 * The art server's client (todo 20261019-0931-01), as its README sets out:
 * register once with a proof of work and the build's signature, keep the token
 * and secret, sign every request, ask for a portrait by its facts or a room by
 * its description (todo 20261020-2015-01, `POST /v1/room`, polled at
 * `/v1/room/<job>` like a portrait) and poll a job the server is still
 * drawing. A drawn portrait's living stages (todo 20261209-1200-01) are asked
 * with the same facts at `/v1/portrait/film` and `/v1/portrait/idle`, then its one-shot clips
 * at `/v1/portrait/attack` and `/v1/portrait/cast` (todo 20261212-0111-01), and a
 * drawn room's (todo 20261209-1800-01) with the same request at
 * `/v1/room/still` and `/v1/room/idle`. Every answer is parsed here into a
 * picture, a loop or a typed refusal with the server's reason; a 429 holds
 * that drawing for everyone (`ArtHolds`).
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';

import type {
  LivingResult,
  LivingSource,
  LivingStage,
  PortraitAsker,
  PortraitFacts,
  PortraitResult,
  PortraitSource
} from '../../shared/portrait';
import type {
  RoomArtRequest,
  RoomArtResult,
  RoomArtSource,
  RoomStage,
  RoomStageResult
} from '../../shared/roomArt';
import { errorMessage, isRecord } from '../../shared/values';
import { ArtHolds } from './ArtHolds';
import { asArtToken, type ArtToken, type ArtTokens } from './artToken';

const JOB_ID = /^[0-9a-f]{24}$/;
/** The server's word for a token it no longer has (`server.py` `verify_client`). */
const UNKNOWN_TOKEN = 'unknown token';

export interface ArtClientDeps {
  /** The server's address, read through: the setting is hot-reloaded. */
  server(): string;
  /** The build's registration secret, or null for a build made without one. */
  buildSecret: string | null;
  tokens: ArtTokens;
  /** The proof of work, off the main thread (`solveOnWorker`). */
  solve(challenge: string, bits: number): Promise<string>;
  /** `tuning.art`'s deadlines, the most work a registration is done for, and the poll's waits. */
  limits(): ArtLimits;
  fetch?: typeof fetch;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

export interface ArtLimits {
  requestMs: number;
  drawMs: number;
  /** How long a film still or an idle loop may take, from the ask: the Spark draws one at a time. */
  livingMs: number;
  mostBits: number;
  pollMs: number;
  pollMostMs: number;
  pollLeastMs: number;
  /** How long a 429 holds its drawing where the server names no `retry_after`. */
  limitedMs: number;
  /** The longest hold a server may name. */
  limitedMostMs: number;
}

type Answer =
  { status: number; type: string; bytes: Uint8Array } | { status: 'none'; reason: string };

/** An answer that is not a picture, as the client says it. */
type NotDrawn = Exclude<PortraitResult, { kind: 'picture' }>;

class Declined extends Error {
  constructor(readonly result: NotDrawn) {
    super(result.kind === 'unavailable' ? 'unavailable' : result.reason);
  }
}

/** The drawings the server makes, each at its own path. */
type Drawing =
  '/v1/portrait' | '/v1/room' | `/v1/portrait/${LivingStage}` | `/v1/room/${RoomStage}`;

/** What a 200 at a path is, or null when it is not what that path draws. */
type Drawn<R> = (answer: Received) => R | null;

export class ArtClient implements PortraitSource, RoomArtSource, LivingSource {
  /** One registration at a time, shared by every character asking at once. */
  private registering: Promise<ArtToken> | null = null;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly holds: ArtHolds<Drawing>;

  constructor(private readonly deps: ArtClientDeps) {
    this.fetch = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
    this.wait = deps.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.holds = new ArtHolds(this.now);
  }

  /** Whether new room drawings are held by the server's limit, so a room is not looked at for one. */
  roomsHeld(): boolean {
    return this.holds.of('/v1/room') !== null;
  }

  portraitOf(
    facts: PortraitFacts,
    cancelled: () => boolean,
    asker: PortraitAsker | null
  ): Promise<PortraitResult> {
    const { drawMs } = this.deps.limits();
    return this.drawing('/v1/portrait', facts, cancelled, pictureOf, drawMs, asker);
  }

  roomArtOf(request: RoomArtRequest, cancelled: () => boolean): Promise<RoomArtResult> {
    const { drawMs } = this.deps.limits();
    // A room is nobody's: no name goes with it.
    return this.drawing('/v1/room', request, cancelled, pictureOf, drawMs, null);
  }

  livingOf(
    facts: PortraitFacts,
    stage: LivingStage,
    cancelled: () => boolean,
    asker: PortraitAsker | null
  ): Promise<LivingResult> {
    const { livingMs } = this.deps.limits();
    // The idle loop and the attack and cast clips are each one MP4.
    return stage === 'film'
      ? this.drawing('/v1/portrait/film', facts, cancelled, filmOf, livingMs, asker)
      : this.drawing(`/v1/portrait/${stage}`, facts, cancelled, loopOf, livingMs, asker);
  }

  roomStageOf(
    request: RoomArtRequest,
    stage: RoomStage,
    cancelled: () => boolean
  ): Promise<RoomStageResult> {
    const { livingMs } = this.deps.limits();
    return stage === 'still'
      ? this.drawing('/v1/room/still', request, cancelled, filmOf, livingMs, null)
      : this.drawing('/v1/room/idle', request, cancelled, loopOf, livingMs, null);
  }

  /** One drawing asked for under the kept token, registering once more if the server lost it. */
  private async drawing<R>(
    path: Drawing,
    request: PortraitFacts | RoomArtRequest,
    cancelled: () => boolean,
    drawn: Drawn<R>,
    drawMs: number,
    asker: PortraitAsker | null
  ): Promise<R | NotDrawn> {
    if (this.deps.buildSecret === null) return { kind: 'unavailable' };
    const held = this.holds.of(path);
    if (held !== null) return { kind: 'limited', ...held };
    const body = new TextEncoder().encode(JSON.stringify(request));
    const named = askerHeaders(asker);
    try {
      const token = await this.token();
      const first = await this.ask(token, path, body, cancelled, drawn, drawMs, named);
      if (first !== UNKNOWN_TOKEN) return first;
      // The server lost the token (a revoke, a wiped database): register once more, then say so.
      await this.deps.tokens.forget();
      const again = await this.ask(await this.token(), path, body, cancelled, drawn, drawMs, named);
      return again === UNKNOWN_TOKEN
        ? { kind: 'refused', reason: 'the art server does not know this install after registering' }
        : again;
    } catch (error) {
      if (error instanceof Declined) return error.result;
      return { kind: 'unreachable', reason: errorMessage(error) };
    }
  }

  /** One drawing asked for and polled to its picture, or the server's reason it is not one. */
  private async ask<R>(
    token: ArtToken,
    path: Drawing,
    body: Uint8Array,
    cancelled: () => boolean,
    drawn: Drawn<R>,
    drawMs: number,
    named: Record<string, string>
  ): Promise<R | NotDrawn | typeof UNKNOWN_TOKEN> {
    const deadline = this.now() + drawMs;
    let answer = await this.send('POST', path, body, {
      ...named,
      ...this.signed(token, 'POST', path, body)
    });
    for (;;) {
      if (answer.status === 'none') return { kind: 'unreachable', reason: answer.reason };
      const picture = answer.status === 200 ? drawn(answer) : null;
      if (picture !== null) return picture;
      const reason = reasonOf(answer);
      if (answer.status === 401 && reason.startsWith(UNKNOWN_TOKEN)) return UNKNOWN_TOKEN;
      if (answer.status === 429) {
        const hold = { until: this.now() + limitedFor(answer, this.deps.limits()), reason };
        this.holds.hold(path, hold);
        return { kind: 'limited', ...hold };
      }
      if (answer.status !== 202) {
        return declined(answer.status, reason);
      }
      const job = jobOf(answer, this.deps.limits());
      if (job === null) return { kind: 'unreachable', reason: 'the art server named no job' };
      if (cancelled()) return { kind: 'unreachable', reason: 'no longer wanted' };
      if (this.now() + job.retryMs > deadline) {
        return { kind: 'unreachable', reason: 'the art server took too long to draw it' };
      }
      await this.wait(job.retryMs);
      const poll = `${path}/${job.id}`;
      answer = await this.send(
        'GET',
        poll,
        new Uint8Array(),
        this.signed(token, 'GET', poll, new Uint8Array())
      );
    }
  }

  private async token(): Promise<ArtToken> {
    const kept = await this.deps.tokens.read();
    if (kept !== null) return kept;
    this.registering ??= this.register().finally(() => {
      this.registering = null;
    });
    return this.registering;
  }

  /** Steps 1 to 3: the challenge, the proof of work, and the build's signature over the challenge. */
  private async register(): Promise<ArtToken> {
    const secret = this.deps.buildSecret;
    if (secret === null) throw new Declined({ kind: 'unavailable' });
    const asked = await this.send('GET', '/v1/challenge', new Uint8Array(), {});
    const challenge = challengeOf(asked);
    const { mostBits } = this.deps.limits();
    if (challenge.bits > mostBits) {
      throw new Declined({
        kind: 'refused',
        reason: `the art server asked for ${challenge.bits} bits of work, more than ${mostBits}`
      });
    }
    const nonce = await this.deps.solve(challenge.challenge, challenge.bits);
    const body = new TextEncoder().encode(
      JSON.stringify({ challenge: challenge.challenge, nonce })
    );
    const build = createHmac('sha256', secret).update(challenge.challenge).digest('hex');
    const answer = await this.send('POST', '/v1/register', body, { 'X-Art-Build': build });
    if (answer.status === 'none')
      throw new Declined({ kind: 'unreachable', reason: answer.reason });
    const token = answer.status === 200 ? asArtToken(jsonOf(answer)) : null;
    if (token === null) {
      const reason = reasonOf(answer);
      throw new Declined(declined(answer.status, `registering: ${reason}`));
    }
    await this.deps.tokens.write(token);
    return token;
  }

  /** Step 4: the four headers, the signature over method, path, time, nonce and the body's digest. */
  private signed(
    token: ArtToken,
    method: string,
    path: string,
    body: Uint8Array
  ): Record<string, string> {
    const time = String(Math.floor(this.now() / 1000));
    const nonce = randomBytes(16).toString('hex');
    const digest = createHash('sha256').update(body).digest('hex');
    const signature = createHmac('sha256', token.secret)
      .update(`${method}\n${path}\n${time}\n${nonce}\n${digest}`)
      .digest('hex');
    return {
      'X-Art-Token': token.token,
      'X-Art-Time': time,
      'X-Art-Nonce': nonce,
      'X-Art-Signature': signature
    };
  }

  private async send(
    method: 'GET' | 'POST',
    path: string,
    body: Uint8Array,
    headers: Record<string, string>
  ): Promise<Answer> {
    try {
      const response = await this.fetch(this.deps.server() + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        ...(method === 'POST' ? { body } : {}),
        signal: AbortSignal.timeout(this.deps.limits().requestMs)
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { status: response.status, type: response.headers.get('Content-Type') ?? '', bytes };
    } catch (error) {
      return { status: 'none', reason: `the art server did not answer: ${errorMessage(error)}` };
    }
  }
}

type Received = Extract<Answer, { status: number }>;

/**
 * Whose picture it is, for the gallery: headers beside the signed body, so the facts and their
 * key stay the same, and a gateway that does not keep names ignores them.
 */
function askerHeaders(asker: PortraitAsker | null): Record<string, string> {
  if (asker === null) return {};
  return {
    'X-Art-Character': asker.name,
    ...(asker.realm === null ? {} : { 'X-Art-Realm': asker.realm })
  };
}

/** The answer's media type, without its parameters. */
const typeOf = (answer: Received): string => answer.type.split(';')[0]!.trim();

const pictureOf: Drawn<Extract<PortraitResult, { kind: 'picture' }>> = (answer) => {
  const type = typeOf(answer);
  if (type !== 'image/webp' && type !== 'image/png') return null;
  return answer.bytes.length > 0 ? { kind: 'picture', bytes: answer.bytes, type } : null;
};

/** A film still, or a room's still, is WebP only. */
const filmOf: Drawn<Extract<LivingResult, { kind: 'picture' }>> = (answer) =>
  typeOf(answer) === 'image/webp' && answer.bytes.length > 0
    ? { kind: 'picture', bytes: answer.bytes, type: 'image/webp' }
    : null;

const loopOf: Drawn<Extract<LivingResult, { kind: 'loop' }>> = (answer) =>
  typeOf(answer) === 'video/mp4' && answer.bytes.length > 0
    ? { kind: 'loop', bytes: answer.bytes, type: 'video/mp4' }
    : null;

function jsonOf(answer: Received): unknown {
  if (!answer.type.startsWith('application/json')) return null;
  try {
    return JSON.parse(new TextDecoder().decode(answer.bytes));
  } catch {
    return null;
  }
}

/** The server's own `error`, else what came back. */
function reasonOf(answer: Received): string {
  const json = jsonOf(answer);
  if (isRecord(json) && typeof json['error'] === 'string') return json['error'].slice(0, 200);
  return `the art server answered ${answer.status}${answer.type === '' ? '' : ` with ${answer.type}`}`;
}

function jobOf(answer: Received, limits: ArtLimits): { id: string; retryMs: number } | null {
  const json = jsonOf(answer);
  if (!isRecord(json) || typeof json['job'] !== 'string' || !JOB_ID.test(json['job'])) return null;
  const { pollMs, pollLeastMs, pollMostMs } = limits;
  return {
    id: json['job'],
    retryMs: retryAfterMs(json, { otherwise: pollMs, least: pollLeastMs, most: pollMostMs })
  };
}

/** How long a 429 holds its drawing: the server's `retry_after`, else `limitedMs`. */
function limitedFor(answer: Received, limits: ArtLimits): number {
  const { limitedMs, limitedMostMs } = limits;
  return retryAfterMs(jsonOf(answer), { otherwise: limitedMs, least: 0, most: limitedMostMs });
}

/** The server's `retry_after`, in seconds, as milliseconds within `least` and `most`, else `otherwise`. */
function retryAfterMs(
  json: unknown,
  wait: { otherwise: number; least: number; most: number }
): number {
  const after = isRecord(json) ? json['retry_after'] : null;
  const named = typeof after === 'number' && Number.isFinite(after) ? after * 1000 : wait.otherwise;
  return Math.min(wait.most, Math.max(wait.least, named));
}

function challengeOf(answer: Answer): { challenge: string; bits: number } {
  if (answer.status === 'none') throw new Declined({ kind: 'unreachable', reason: answer.reason });
  const json = answer.status === 200 ? jsonOf(answer) : null;
  if (
    isRecord(json) &&
    typeof json['challenge'] === 'string' &&
    /^[0-9a-f]{16,64}$/.test(json['challenge']) &&
    typeof json['bits'] === 'number' &&
    Number.isInteger(json['bits']) &&
    json['bits'] > 0
  ) {
    return { challenge: json['challenge'], bits: json['bits'] };
  }
  throw new Declined(declined(answer.status, reasonOf(answer)));
}

/**
 * What a refusal means for asking again. A full queue or spent budget (5xx) passes, and so does
 * a limit on registering (429), so they are asked again on the next entry, like a server that
 * could not be reached. Anything else is the server saying no to these facts.
 */
function declined(
  status: number,
  reason: string
): Extract<NotDrawn, { kind: 'refused' | 'unreachable' }> {
  return status === 429 || status >= 500
    ? { kind: 'unreachable', reason }
    : { kind: 'refused', reason };
}
