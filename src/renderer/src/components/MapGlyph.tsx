/** A glyph from `GLYPHS`, centred on a point at `size` map units: the exit compass's marks. */
import { GLYPHS, type GlyphName } from '../lib/mapGlyphs';

export default function MapGlyph({
  name,
  size,
  x,
  y
}: {
  name: GlyphName;
  size: number;
  x: number;
  y: number;
}) {
  return (
    <path
      className="map-glyph"
      d={GLYPHS[name]}
      strokeWidth={2.2}
      transform={`translate(${x - size / 2} ${y - size / 2}) scale(${size / 24})`}
    />
  );
}
