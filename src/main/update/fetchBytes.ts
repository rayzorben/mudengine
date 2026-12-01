/**
 * One GET with a deadline and a size limit, read into memory. The updater's
 * three downloads (`update.json`, a build, a picture) are each a few megabytes
 * at most, and each is hashed whole before it is used.
 */
import { errorMessage } from '../../shared/values';

export type Fetched =
  | { kind: 'bytes'; bytes: Uint8Array; etag: string | null }
  /** 304: what `ifNoneMatch` named is still what is there. */
  | { kind: 'unchanged' }
  /** 404: nothing is published at the address. */
  | { kind: 'absent' }
  | { kind: 'failed'; reason: string };

export interface FetchOptions {
  timeoutMs: number;
  mostBytes: number;
  ifNoneMatch?: string | null;
  /** Ends the download early: the client is quitting. */
  signal?: AbortSignal | undefined;
  fetch?: typeof fetch | undefined;
}

export async function fetchBytes(url: string, options: FetchOptions): Promise<Fetched> {
  const ask = options.fetch ?? fetch;
  const deadline = AbortSignal.timeout(options.timeoutMs);
  try {
    const response = await ask(url, {
      redirect: 'follow',
      signal: options.signal ? AbortSignal.any([deadline, options.signal]) : deadline,
      headers: options.ifNoneMatch ? { 'if-none-match': options.ifNoneMatch } : {}
    });
    if (response.status === 304) return { kind: 'unchanged' };
    if (response.status === 404) return { kind: 'absent' };
    if (!response.ok || response.body === null) {
      return { kind: 'failed', reason: `HTTP ${response.status}` };
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.length;
      // Stopped at the limit, so a wrong address cannot fill memory.
      if (size > options.mostBytes) {
        return { kind: 'failed', reason: `more than ${options.mostBytes} bytes` };
      }
      parts.push(part);
    }
    return { kind: 'bytes', bytes: Buffer.concat(parts), etag: response.headers.get('etag') };
  } catch (error) {
    return { kind: 'failed', reason: errorMessage(error) };
  }
}
