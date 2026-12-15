/* A picture that zooms in and out (Elise, 2026-12-15), in both Drive viewers:
 * the − / + buttons, the mouse wheel, a pinch, double-click, and the + − 0
 * keys. Zoomed in, drag to move around. The viewers key it by file, so the
 * next picture opens at its full view. */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ZOOM_FIT, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, clampView, zoomAt, type ZoomView } from '../../lib/photoZoom';
import { Icon } from '../Icon';

export function ZoomImage({ src, alt }: { src: string; alt: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const [view, setView] = useState<ZoomView>(ZOOM_FIT);

  // offsetWidth / offsetHeight ignore the transform: the size at 100%.
  const sizes = () => ({
    box: { w: boxRef.current?.clientWidth ?? 0, h: boxRef.current?.clientHeight ?? 0 },
    img: { w: imgRef.current?.offsetWidth ?? 0, h: imgRef.current?.offsetHeight ?? 0 },
  });
  const fromCentre = (clientX: number, clientY: number) => {
    const r = boxRef.current!.getBoundingClientRect();
    return { px: clientX - r.left - r.width / 2, py: clientY - r.top - r.height / 2 };
  };
  const zoomBy = (factor: number, at = { px: 0, py: 0 }) => {
    const { box, img } = sizes();
    setView((v) => zoomAt(v, factor, at.px, at.py, box, img));
  };

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    // React's onWheel is passive; the page behind must not scroll.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const px = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
      zoomBy(Math.exp(-Math.max(-200, Math.min(200, px)) * 0.002), fromCentre(e.clientX, e.clientY));
    };
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName))) return;
      if (e.key === '+' || e.key === '=') zoomBy(ZOOM_STEP);
      else if (e.key === '-') zoomBy(1 / ZOOM_STEP);
      else if (e.key === '0') setView(ZOOM_FIT);
    };
    const onResize = () => {
      const { box, img } = sizes();
      setView((v) => clampView(v, box, img));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  const onPointerDown = (e: ReactPointerEvent<HTMLImageElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLImageElement>) => {
    const was = pointers.current.get(e.pointerId);
    if (!was) return;
    const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (other) {
      const before = Math.hypot(was.x - other.x, was.y - other.y);
      const now = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      if (before > 0) zoomBy(now / before, fromCentre((e.clientX + other.x) / 2, (e.clientY + other.y) / 2));
      return;
    }
    const { box, img } = sizes();
    const dx = e.clientX - was.x;
    const dy = e.clientY - was.y;
    setView((v) => clampView({ ...v, x: v.x + dx, y: v.y + dy }, box, img));
  };
  const onPointerEnd = (e: ReactPointerEvent<HTMLImageElement>) => {
    pointers.current.delete(e.pointerId);
  };

  return (
    <div className={`prv-zoom${view.scale > 1 ? ' is-zoomed' : ''}`} ref={boxRef}>
      <img
        ref={imgRef}
        className="prv-img"
        src={src}
        alt={alt}
        draggable={false}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onDoubleClick={(e) => (view.scale > 1 ? setView(ZOOM_FIT) : zoomBy(2.5, fromCentre(e.clientX, e.clientY)))}
      />
      <div className="prv-zoombar" role="group" aria-label="Zoom">
        <button type="button" onClick={() => zoomBy(1 / ZOOM_STEP)} disabled={view.scale <= ZOOM_MIN} aria-label="Zoom out" title="Zoom out (−)">
          <Icon name="minus" size={14} />
        </button>
        <button type="button" className="is-pct" onClick={() => setView(ZOOM_FIT)} disabled={view.scale === 1} title="Back to the whole picture (0)">
          {Math.round(view.scale * 100)}%
        </button>
        <button type="button" onClick={() => zoomBy(ZOOM_STEP)} disabled={view.scale >= ZOOM_MAX} aria-label="Zoom in" title="Zoom in (+)">
          <Icon name="plus" size={14} />
        </button>
      </div>
    </div>
  );
}
