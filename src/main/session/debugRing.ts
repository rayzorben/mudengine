/**
 * The debug window's records for one session, kept as bytes (2026-12-14). As
 * objects in a list they were a quarter of everything on the hosted client
 * that outlived V8's young generation: a record lives a few thousand lines and
 * is then dropped, so each is moved to the old generation and collected
 * there, and nine characters' lists were about 77 MB a collection had to mark.
 * Bytes in a buffer are not marked and are overwritten in place. A record is
 * decoded when the debug window or a bug report reads the list. See
 * mudengine-session › `parts/terminal.md` › *The debug trace is another
 * consumer of the sink, and it records unasked*.
 */
import { clip, DEBUG_KINDS, type DebugRecord } from '../../shared/debug';

/**
 * A page of the ring. The oldest page is dropped whole, so the ring holds up
 * to a page of records past its limit, and `all` hands back the limit.
 */
const PAGE_BYTES = 65_536;
/** A record's fixed part: when, its number, its kind, and the three lengths. */
const HEAD_BYTES = 8 + 4 + 1 + 3 * 4;

interface Page {
  readonly bytes: Buffer;
  used: number;
  records: number;
}

export interface DebugRingLimits {
  /** The most records handed back (`session.debugLogLimit`). */
  records: number;
  /** The most bytes held for them (`session.debugLogBytes`). */
  bytes: number;
}

export class DebugRing {
  private readonly pages: Page[] = [];
  /** The last page dropped, written again by the next one opened. */
  private spare: Buffer | null = null;
  private held = 0;
  private added = 0;

  constructor(private readonly limits: () => DebugRingLimits) {}

  add(record: DebugRecord): void {
    const fitted = fit(record);
    const size = sizeOf(fitted);
    let page = this.pages[this.pages.length - 1];
    if (page === undefined || page.used + size > PAGE_BYTES) page = this.open();
    page.used = write(page.bytes, page.used, fitted);
    page.records += 1;
    this.held += 1;
    this.added += 1;
    this.trim();
  }

  /** The records held, oldest first, at most the limit. */
  all(): DebugRecord[] {
    const records: DebugRecord[] = [];
    for (const page of this.pages) read(page, records);
    const most = Math.max(0, this.limits().records);
    return records.length > most ? records.slice(records.length - most) : records;
  }

  /** How many records were added and are no longer handed back. */
  get lost(): number {
    return this.added - Math.min(this.held, Math.max(0, this.limits().records));
  }

  private open(): Page {
    const page: Page = { bytes: this.spare ?? Buffer.allocUnsafe(PAGE_BYTES), used: 0, records: 0 };
    this.spare = null;
    this.pages.push(page);
    return page;
  }

  /** Drops the oldest pages past the bytes allowed, and those the limit no longer reaches into. */
  private trim(): void {
    const { records, bytes } = this.limits();
    const most = Math.max(1, Math.floor(bytes / PAGE_BYTES));
    for (;;) {
      const oldest = this.pages[0];
      if (oldest === undefined || this.pages.length === 1) return;
      if (this.pages.length <= most && this.held - oldest.records < records) return;
      this.pages.shift();
      this.held -= oldest.records;
      this.spare = oldest.bytes;
    }
  }
}

/** `record` with its text and detail cut so it fits a page; nearly every record fits as it is. */
function fit(record: DebugRecord): DebugRecord {
  if (sizeOf(record) <= PAGE_BYTES) return record;
  // UTF-8 is at most three bytes for each UTF-16 unit, and `clip` adds a few words.
  const room = Math.floor((PAGE_BYTES - HEAD_BYTES - 512) / 3);
  const tag = clip(record.tag, 64);
  const text = clip(record.text, Math.floor(room / 2));
  const detail =
    record.detail === undefined ? undefined : clip(record.detail, Math.floor(room / 2));
  return { ...record, tag, text, ...(detail === undefined ? {} : { detail }) };
}

function sizeOf(record: DebugRecord): number {
  return (
    HEAD_BYTES +
    Buffer.byteLength(record.tag) +
    Buffer.byteLength(record.text) +
    Buffer.byteLength(record.detail ?? '')
  );
}

/** Writes `record` at `at`; where the next one goes. */
function write(bytes: Buffer, at: number, record: DebugRecord): number {
  let next = bytes.writeDoubleLE(record.at, at);
  next = bytes.writeUInt32LE(record.seq >>> 0, next);
  next = bytes.writeUInt8(DEBUG_KINDS.indexOf(record.kind), next);
  for (const text of [record.tag, record.text, record.detail ?? '']) {
    const length = bytes.write(text, next + 4);
    bytes.writeUInt32LE(length, next);
    next += 4 + length;
  }
  return next;
}

/** Every record of `page`, oldest first, onto `into`. */
function read(page: Page, into: DebugRecord[]): void {
  const { bytes } = page;
  let at = 0;
  for (let index = 0; index < page.records; index += 1) {
    const when = bytes.readDoubleLE(at);
    const seq = bytes.readUInt32LE(at + 8);
    const kind = DEBUG_KINDS[bytes.readUInt8(at + 12)];
    at += 13;
    const texts: string[] = [];
    for (let part = 0; part < 3; part += 1) {
      const length = bytes.readUInt32LE(at);
      texts.push(bytes.toString('utf8', at + 4, at + 4 + length));
      at += 4 + length;
    }
    // A kind this build has no word for cannot have been written by it.
    if (kind === undefined) throw new Error(`debug ring: no kind at ${at} of a page`);
    const [tag = '', text = '', detail = ''] = texts;
    into.push({ seq, at: when, kind, tag, text, ...(detail.length === 0 ? {} : { detail }) });
  }
}
