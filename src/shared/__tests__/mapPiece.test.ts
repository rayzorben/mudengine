import { describe, expect, it } from 'vitest';

import { MapCellStore } from '../mapCells';
import { asMapPiece, NO_PIECE, type MapPiece } from '../mapPiece';

const piece: MapPiece = {
  frame: 7,
  centre: '1/2693',
  at: { gx: 0, gy: 0 },
  window: { minX: -2, maxX: 2, minY: -2, maxY: 2 },
  cells: [
    {
      id: '1/2693',
      name: 'Camp Site',
      gx: 0,
      gy: 0,
      exits: ['e', 'w'],
      to: { e: '1/2694', w: '1/2692' }
    } as never
  ],
  odds: {},
  kills: {},
  dropped: 0,
  placed: 3990,
  extent: { minX: -40, maxX: 40, minY: -40, maxY: 40 }
};

describe('a map answer off the wire', () => {
  it('reads a whole answer as it is', () => {
    expect(asMapPiece(piece)).toEqual(piece);
  });

  /*
   * A shared character's answer is built by its sharer's install (2026-12-09):
   * one from before `kills` (2026-12-06) threw in the cell store and the card
   * drew "0 rooms".
   */
  it('reads odds and kills a build does not send as none known, and draws the cells', () => {
    const { kills: _kills, odds: _odds, ...older } = piece;
    const read = asMapPiece(older);
    expect(read).toEqual({ ...piece, odds: {}, kills: {} });
    const store = new MapCellStore(() => ({ frames: 4, windows: 4 }));
    const ask = { window: piece.window, held: null };
    expect(store.take(read!, ask)?.cells.map((cell) => cell.id)).toEqual(['1/2693']);
  });

  /* A build from before `to` (2026-12-11) says where no exit leads, so no corridor is drawn. */
  it('reads a cell that does not say where its exits lead as leading nowhere known', () => {
    const { to: _to, ...older } = piece.cells[0]!;
    const read = asMapPiece({ ...piece, cells: [older] });
    expect(read?.cells).toEqual([{ ...older, to: {} }]);
  });

  it('reads no placement as no piece', () => {
    expect(asMapPiece({ ...NO_PIECE })).toBe(NO_PIECE);
  });

  it('refuses an answer it cannot place', () => {
    expect(asMapPiece(null)).toBeNull();
    expect(asMapPiece({ ...piece, cells: [{ id: '1/2693' }] })).toBeNull();
    expect(asMapPiece({ ...piece, window: { minX: 1, maxX: 0, minY: 0, maxY: 0 } })).toBeNull();
  });
});
