/**
 * MegaMUD's own database files (`MDB2`: `MONSTERS.md`, `PLAYERS.md`), the one
 * place their layout is stated: `npm run build:megamud` reads its tables with
 * this too, so it imports nothing.
 *
 * From `megamud.exe` 2.1.260808a, checked against every MDB2 file it ships:
 * 1 KB pages, page 0 a header with the root at offset 4. A page reference
 * counts from the page after the header. A page is a header of six u16 (level,
 * records, free bytes, first child, next, previous), then its records, each
 * `[len][type][key\0][u32][part][body]`. Level 0 holds the records, in key
 * order along `next`; `part` is a long record's part number, `0x80` on the last.
 */

const PAGE = 1024;
const PAGE_HEADER = 12;
const ROOT_AT = 4;
/** `next` on the last page of a level. */
const NO_PAGE = 0xffff;
/** The u32 and the part byte before a record's body. */
const BODY_LEAD = 5;
const PART_NUMBER = 0x7f;

/**
 * Every record's body, whole, in key order; null for a file that is not one or
 * whose pages do not hold together. Read from the root, so a page MegaMUD has
 * freed, with the records it held, is never read.
 */
export function readMdb2(bytes: Buffer): Buffer[] | null {
  if (bytes.length < PAGE || bytes.subarray(0, 4).toString('latin1') !== 'MDB2') return null;
  const pages = Math.floor(bytes.length / PAGE);
  const word = (page: number, index: number): number => bytes.readUInt16LE(page * PAGE + 2 * index);
  const exists = (page: number): boolean => page >= 1 && page < pages;

  let page = bytes.readUInt16LE(ROOT_AT) + 1;
  for (let down = 0; ; down += 1) {
    if (!exists(page) || down > pages) return null;
    if (word(page, 0) === 0) break;
    page = word(page, 3) + 1;
  }

  const bodies: Buffer[][] = [];
  for (let read = 1; ; read += 1) {
    if (!exists(page) || word(page, 0) !== 0 || read > pages) return null;
    const end = (page + 1) * PAGE;
    let at = page * PAGE + PAGE_HEADER;
    for (let left = word(page, 1); left > 0; left -= 1) {
      if (at >= end) return null;
      const next = at + bytes[at]! + 1;
      const body = bytes.indexOf(0, at + 2) + 1 + BODY_LEAD;
      if (next > end || body <= BODY_LEAD || body > next) return null;
      const part = bytes.subarray(body, next);
      if ((bytes[body - 1]! & PART_NUMBER) === 0) bodies.push([part]);
      else if (bodies.length === 0) return null;
      else bodies[bodies.length - 1]!.push(part);
      at = next;
    }
    const next = word(page, 4);
    if (next === NO_PAGE) break;
    page = next + 1;
  }
  return bodies.map((parts) => (parts.length === 1 ? parts[0]! : Buffer.concat(parts)));
}

/** A fixed-width text field: up to its first NUL. */
export function mdb2Text(body: Buffer, offset: number, size: number): string {
  const field = body.subarray(offset, offset + size);
  const nul = field.indexOf(0);
  return (nul < 0 ? field : field.subarray(0, nul)).toString('latin1').trim();
}
