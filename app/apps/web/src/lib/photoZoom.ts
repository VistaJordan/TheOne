/* Zooming a picture in the Drive viewers (Elise, 2026-12-15) · the arithmetic,
 * kept apart from the component so it can be tested. `x` / `y` move the
 * picture's centre from the centre of its box, in pixels. */

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 8;
export const ZOOM_STEP = 1.5;

export interface ZoomView {
  scale: number;
  x: number;
  y: number;
}
export interface Size {
  w: number;
  h: number;
}

export const ZOOM_FIT: ZoomView = { scale: 1, x: 0, y: 0 };

/** Keep the picture covering its box: it never slides out of sight. */
export function clampView(v: ZoomView, box: Size, img: Size): ZoomView {
  const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.scale));
  const limit = (value: number, pic: number, room: number) => {
    const max = Math.max(0, (pic * scale - room) / 2);
    return max === 0 ? 0 : Math.min(max, Math.max(-max, value));
  };
  return { scale, x: limit(v.x, img.w, box.w), y: limit(v.y, img.h, box.h) };
}

/** Zoom by `factor`, keeping the spot at (px, py) — measured from the box's
    centre — under the pointer. */
export function zoomAt(v: ZoomView, factor: number, px: number, py: number, box: Size, img: Size): ZoomView {
  const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.scale * factor));
  const k = scale / v.scale;
  return clampView({ scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k }, box, img);
}
