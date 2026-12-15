import { describe, expect, it } from 'vitest';

import { DEBUG_KINDS, type DebugRecord } from '../../../shared/debug';
import { DebugRing } from '../debugRing';

const PAGE = 65_536;

function record(seq: number, over: Partial<DebugRecord> = {}): DebugRecord {
  return {
    seq,
    at: 1_797_000_000_000 + seq,
    kind: 'line',
    tag: 'newline',
    text: `line ${seq}`,
    ...over
  };
}

function ring(records = 10_000, bytes = 4 * PAGE): DebugRing {
  return new DebugRing(() => ({ records, bytes }));
}

describe('the debug window’s records kept as bytes', () => {
  it('hands back each record as it was added, oldest first', () => {
    const held = ring();
    const added: DebugRecord[] = [
      record(1, { kind: 'in', tag: '12 chars', text: '␛[79D␛[K[HP=98/MA=50]:' }),
      record(2, { detail: 'plain: [HP=98/MA=50]:' }),
      record(3, { kind: 'block', tag: 'status-line', text: 'hp 98, mana 50', detail: '' }),
      record(4, {
        kind: 'state',
        tag: '2 changed',
        text: 'vitals.hp 97 → 98, room.name “Café” → —'
      }),
      record(5, { kind: 'out', tag: 'automation', text: '' })
    ];
    for (const each of added) held.add(each);
    // An empty detail is none, as the log says it.
    const { detail: _none, ...third } = added[2]!;
    expect(held.all()).toEqual([added[0], added[1], third, added[3], added[4]]);
    expect(held.lost).toBe(0);
  });

  it('writes every kind the log has', () => {
    const held = ring();
    DEBUG_KINDS.forEach((kind, index) => held.add(record(index + 1, { kind })));
    expect(held.all().map((each) => each.kind)).toEqual([...DEBUG_KINDS]);
  });

  it('hands back the limit, the newest, and counts the rest as lost', () => {
    const held = ring(100);
    for (let seq = 1; seq <= 5_000; seq += 1) held.add(record(seq));
    const all = held.all();
    expect(all).toHaveLength(100);
    expect(all[0]!.seq).toBe(4_901);
    expect(all[99]!.seq).toBe(5_000);
    expect(held.lost).toBe(4_900);
  });

  it('drops the oldest page where the bytes run out before the limit', () => {
    // Two pages, and records of about a kilobyte: some 60 to a page.
    const held = ring(10_000, 2 * PAGE);
    const text = 'x'.repeat(1_000);
    for (let seq = 1; seq <= 500; seq += 1) held.add(record(seq, { text }));
    const all = held.all();
    // Positive control: the newest is held, in order, and no more than two pages of them.
    expect(all[all.length - 1]!.seq).toBe(500);
    expect(all.map((each) => each.seq)).toEqual(all.map((_, index) => all[0]!.seq + index));
    expect(all.length).toBeGreaterThan(60);
    expect(all.length).toBeLessThanOrEqual(2 * Math.floor(PAGE / 1_000));
    expect(held.lost).toBe(500 - all.length);
  });

  it('cuts a record longer than a page, and says how much was cut', () => {
    const held = ring();
    held.add(record(1));
    held.add(
      record(2, {
        kind: 'state',
        tag: '900 changed',
        text: 'é'.repeat(200_000),
        detail: 'd'.repeat(90_000)
      })
    );
    held.add(record(3));
    const [first, cut, last] = held.all();
    expect(first).toEqual(record(1));
    expect(last).toEqual(record(3));
    expect(cut!.text.startsWith('ééé')).toBe(true);
    expect(cut!.text).toMatch(/… \(\+\d+ more\)$/);
    expect(cut!.detail).toMatch(/… \(\+\d+ more\)$/);
    expect(Buffer.byteLength(cut!.text) + Buffer.byteLength(cut!.detail ?? '')).toBeLessThan(PAGE);
  });
});
