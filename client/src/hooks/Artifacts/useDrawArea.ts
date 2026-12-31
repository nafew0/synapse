import { useEffect, useRef, useState } from 'react';
import { MARK_LIMITS } from 'librechat-data-provider';
import type { FileMarkOf } from 'librechat-data-provider';
import type { RefObject } from 'react';

/** Left, top, width and height as fractions of the picture. */
export type AreaRect = FileMarkOf<'area'>['rect'];
type Point = { x: number; y: number };

const PRECISION = 10_000;
const LEFT_BUTTON = 0;
const TOUCH = 'touch';

const toFraction = (position: number, start: number, size: number): number =>
  Math.round(Math.min(Math.max((position - start) / size, 0), 1) * PRECISION) / PRECISION;

/** Read from the picture as it is on screen, so zoom and pan are accounted for. */
function getPoint(event: PointerEvent, image: HTMLImageElement): Point {
  const { left, top, width, height } = image.getBoundingClientRect();
  return { x: toFraction(event.clientX, left, width), y: toFraction(event.clientY, top, height) };
}

const getSide = (from: number, to: number): number =>
  Math.round(Math.abs(to - from) * PRECISION) / PRECISION;

const getRect = (from: Point, to: Point): AreaRect => [
  Math.min(from.x, to.x),
  Math.min(from.y, to.y),
  getSide(from.x, to.x),
  getSide(from.y, to.y),
];

const isLargeEnough = ([, , width, height]: AreaRect): boolean =>
  width >= MARK_LIMITS.areaSide && height >= MARK_LIMITS.areaSide;

interface DrawAreaOptions {
  containerRef: RefObject<HTMLElement | null>;
  imageRef: RefObject<HTMLImageElement | null>;
  isOn: boolean;
  /** A plain drag then pans the picture, and drawing takes Shift. */
  isZoomed: boolean;
  /** Given the box when the mouse is let go, or null when it is too small to be meant as one. */
  onDraw: (rect: AreaRect | null) => void;
}

/**
 * Lets the user draw a box on a picture with a mouse or pen, and returns the box while it is
 * drawn. A finger pans and zooms the picture instead.
 * The listeners are native so that a press that starts a box never reaches the container's own
 * React handlers, which pan the picture.
 */
export default function useDrawArea({
  containerRef,
  imageRef,
  isOn,
  isZoomed,
  onDraw,
}: DrawAreaOptions): AreaRect | null {
  const [drawing, setDrawing] = useState<AreaRect | null>(null);
  const latestRef = useRef({ isZoomed, onDraw });
  latestRef.current = { isZoomed, onDraw };

  useEffect(() => {
    const container = containerRef.current;
    if (!isOn || !container) {
      return;
    }
    let stop: (() => void) | null = null;

    const start = (event: PointerEvent) => {
      const image = imageRef.current;
      const isPan = latestRef.current.isZoomed && !event.shiftKey;
      const isControl = event.target instanceof Element && event.target.closest('button') != null;
      const isDraw = event.button === LEFT_BUTTON && event.pointerType !== TOUCH;
      if (!isDraw || isPan || isControl || !image) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      stop?.();

      const from = getPoint(event, image);
      const move = (next: PointerEvent) => setDrawing(getRect(from, getPoint(next, image)));
      const end = (last: PointerEvent) => {
        stop?.();
        const rect = getRect(from, getPoint(last, image));
        latestRef.current.onDraw(isLargeEnough(rect) ? rect : null);
      };
      const cancel = () => stop?.();
      stop = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', cancel);
        stop = null;
        setDrawing(null);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', cancel);
    };

    container.addEventListener('pointerdown', start);
    return () => {
      container.removeEventListener('pointerdown', start);
      stop?.();
    };
  }, [containerRef, imageRef, isOn]);

  return drawing;
}
