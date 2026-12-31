import type { CSSProperties, ReactNode } from 'react';
import type { AreaRect } from '~/hooks/Artifacts/useDrawArea';
import { cn } from '~/utils';

const LINE_WIDTH = 2;
const FOCUSED_LINE_WIDTH = 4;
/** Below this, what goes under the box would leave the picture. */
const LOW_EDGE = 0.85;

const toPercent = (fraction: number): string => `${fraction * 100}%`;

interface AreaProps {
  rect: AreaRect;
  number?: number;
  /** The box grows with the picture, but its lines, number and button must not. */
  zoom: number;
  isDashed?: boolean;
  isFocused?: boolean;
  /** Controls beside the box. */
  children?: ReactNode;
}

/** A box on the picture. */
export default function Area({ rect, number, zoom, isDashed, isFocused, children }: AreaProps) {
  const [left, top, width, height] = rect;
  const isLow = top + height > LOW_EDGE;
  const scale = `scale(${1 / zoom})`;

  return (
    <div
      data-testid="mark-area"
      className={cn(
        'absolute border-(length:--area-line) border-white outline outline-(length:--area-edge) outline-black/90',
        isDashed ? 'border-dashed' : 'border-solid',
      )}
      style={
        {
          left: toPercent(left),
          top: toPercent(top),
          width: toPercent(width),
          height: toPercent(height),
          '--area-line': `${(isFocused ? FOCUSED_LINE_WIDTH : LINE_WIDTH) / zoom}px`,
          '--area-edge': `${1 / zoom}px`,
        } as CSSProperties
      }
    >
      {number != null && (
        <span
          aria-hidden="true"
          className="absolute top-0 left-0 min-w-5 rounded-br bg-black/90 px-1 text-center text-xs leading-5 font-medium text-white"
          style={{ transform: scale, transformOrigin: 'top left' }}
        >
          {number}
        </span>
      )}
      {children != null && (
        <div
          className={cn('pointer-events-auto absolute right-0', isLow ? 'bottom-0' : 'top-full')}
          style={{ transform: scale, transformOrigin: isLow ? 'bottom right' : 'top right' }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
