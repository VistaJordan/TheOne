/* Coming back to a list where it was left (Elise, 2026-12-10).

   Open a work order from far down the Work Orders list, press Back, and the
   list used to open on page 1 at the top: the page and the scroll lived in
   the page's state, which goes with it. They are kept here instead, per
   browser tab (sessionStorage), for the list they belong to (`key` = the
   view and the query string), and read back once when the list mounts. */

import { useEffect, useRef, type RefObject } from 'react';

const STORE = 'theone.list.position';

export interface ListPosition {
  key: string;
  offset: number;
  pageSize: number;
  scrollTop: number;
  canvasTop: number;
}

export function readListPosition(key: string): ListPosition | null {
  try {
    const raw = sessionStorage.getItem(STORE);
    if (!raw) return null;
    const p = JSON.parse(raw) as ListPosition;
    return p && p.key === key ? p : null;
  } catch {
    return null;
  }
}

function writeListPosition(p: ListPosition): void {
  try {
    sessionStorage.setItem(STORE, JSON.stringify(p));
  } catch {
    /* private mode / full: the list just opens at the top */
  }
}

function canvasEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>('main.canvas');
}

/** Remembers the page and the scroll of the list under `key`, and puts the
    scroll back once `ready` (its rows drawn) after the list mounts. */
export function useListPosition(
  key: string,
  wrapRef: RefObject<HTMLElement>,
  page: { offset: number; pageSize: number },
  ready: boolean,
): void {
  const pageRef = useRef(page);
  pageRef.current = page;
  const keyRef = useRef(key);
  keyRef.current = key;
  const restored = useRef(false);
  const saved = useRef(readListPosition(key));

  // Save as the person scrolls (one write a frame at most) and as the page
  // or the page size changes.
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasEl();
    let frame = 0;
    const save = () => {
      frame = 0;
      if (!restored.current) return; // never overwrite before the read-back
      writeListPosition({
        key: keyRef.current,
        offset: pageRef.current.offset,
        pageSize: pageRef.current.pageSize,
        scrollTop: wrapRef.current?.scrollTop ?? 0,
        canvasTop: canvas?.scrollTop ?? 0,
      });
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(save);
    };
    wrap?.addEventListener('scroll', onScroll, { passive: true });
    canvas?.addEventListener('scroll', onScroll, { passive: true });
    save();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      wrap?.removeEventListener('scroll', onScroll);
      canvas?.removeEventListener('scroll', onScroll);
    };
  }, [wrapRef, key, page.offset, page.pageSize]);

  // Read back once, when the rows are on screen.
  useEffect(() => {
    if (restored.current || !ready) return;
    const p = saved.current;
    if (p) {
      if (wrapRef.current) wrapRef.current.scrollTop = p.scrollTop;
      const canvas = canvasEl();
      if (canvas) canvas.scrollTop = p.canvasTop;
    }
    restored.current = true;
  }, [ready, wrapRef]);

  // Another view or other filters: a fresh list, from the top.
  const firstKey = useRef(key);
  useEffect(() => {
    if (key !== firstKey.current) restored.current = true;
  }, [key]);
}
