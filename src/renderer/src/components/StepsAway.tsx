/**
 * How many moves away a found room is, as the pill at the end of its row in a
 * room search (`RoomMatches`, the palette's rooms): coloured by how near, the
 * room stood in and a room with no way to it each with their own glyph.
 * Nothing while the client does not know where the character stands.
 */
import Icon, { type IconName } from './Icon';
import { stepsWords } from '../lib/stepsAway';
import { stepsBand, type StepsAway as Steps, type StepsBand } from '@shared/stepsAway';

const GLYPH: Record<StepsBand, IconName> = {
  here: 'crosshair',
  near: 'footsteps',
  mid: 'footsteps',
  far: 'footsteps',
  none: 'close'
};

export default function StepsAway({ steps }: { steps: Steps }) {
  if (steps === null) return null;
  const band = stepsBand(steps);
  const { text, title } = stepsWords(steps);
  return (
    <span
      aria-label={title}
      className="steps-away"
      data-band={band}
      data-steps={steps}
      title={title}
    >
      <Icon name={GLYPH[band]} />
      {text}
    </span>
  );
}
