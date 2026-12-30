// A picture for a report sent with Komobi (0261): of the page as it is on the
// screen, or a picture the person chooses. Always a JPEG small enough to send,
// always shown to the person before it goes.

const MAX_SIDE = 1600;
const TAKE_MS = 20_000;

const toJpeg = (c: HTMLCanvasElement): string => c.toDataURL('image/jpeg', 0.82);

/** The parts of the page above or below the screen (`cut`), and what is pinned
    while its list scrolls (`pinned`: column titles). The copy keeps the box of
    a cut part, so nothing moves, and leaves out what is inside: a long list
    costs no more than the rows in view. */
function inView(shell: HTMLElement): { cut: Set<Node>; pinned: HTMLElement[] } {
  const cut = new Set<Node>();
  const pinned: HTMLElement[] = [];
  const look = (el: Element) => {
    for (const k of el.children) {
      const r = k.getBoundingClientRect();
      const off = r.bottom <= 0 || r.top >= innerHeight;
      // A title row scrolls away while its own cells stay pinned: always looked into.
      if (off && r.width > 0 && r.height > 0 && !k.closest('thead')) {
        cut.add(k);
        // A row keeps its height only through a cell: its first stays, empty.
        if (k instanceof HTMLTableRowElement && k.cells[0]) cut.add(k.cells[0]);
      } else {
        if (k instanceof HTMLElement && getComputedStyle(k).position === 'sticky') pinned.push(k);
        look(k);
      }
    }
  };
  look(shell);
  return { cut, pinned };
}

/** A control character in somebody's text (a pasted email) is not allowed in an
    SVG and would lose the whole picture. */
export const svgSafe = (svg: string): string => svg.replace(/%(?:0[0-8BCEF]|1[0-9A-F])|%EF%BF%B[EF]/g, '');

async function drawnImage(svg: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = svgSafe(svg);
  await new Promise<void>((ok, no) => {
    img.onload = () => ok();
    img.onerror = () => no(new Error('the copy of the page could not be drawn'));
  });
  return img;
}

export async function pictureOfScreen(): Promise<string> {
  const shell = document.querySelector<HTMLElement>('.shell');
  if (!shell) throw new Error('no page');
  const { toSvg } = await import('html-to-image');
  const { cut, pinned } = inView(shell);
  // The copy it draws starts every list at its top, so what is scrolled is
  // moved up instead for the moment of the picture, what is pinned is moved
  // back to where it shows, and both are put back after.
  const undo: (() => void)[] = [];
  const by = new Map<HTMLElement, { x: number; y: number }>();
  const move = (el: HTMLElement, x: number, y: number) => {
    const at = by.get(el);
    if (!at) {
      const was = el.style.translate;
      undo.push(() => { el.style.translate = was; });
    }
    const to = { x: (at?.x ?? 0) + x, y: (at?.y ?? 0) + y };
    by.set(el, to);
    el.style.translate = `${to.x}px ${to.y}px`;
  };
  const spots = pinned.map((el) => el.getBoundingClientRect());
  const scrolled = [...shell.querySelectorAll<HTMLElement>('*')].filter((el) => el.scrollTop || el.scrollLeft);
  try {
    pinned.forEach((el, i) => {
      const { position, inset } = el.style;
      undo.push(() => { el.style.position = position; el.style.inset = inset; });
      el.style.position = 'relative';
      el.style.inset = 'auto';
      const now = el.getBoundingClientRect();
      if (now.left !== spots[i]!.left || now.top !== spots[i]!.top) move(el, spots[i]!.left - now.left, spots[i]!.top - now.top);
    });
    for (const el of scrolled) {
      const { scrollTop: top, scrollLeft: left } = el;
      undo.push(() => { el.scrollTop = top; el.scrollLeft = left; });
      for (const k of el.children) if (k instanceof HTMLElement) move(k, -left, -top);
    }
    const { offsetWidth: width, offsetHeight: height } = shell;
    const drawn = toSvg(shell, {
      width,
      height,
      skipFonts: true,
      filter: (n) => !(n.parentNode && cut.has(n.parentNode) && !cut.has(n)) && !(n instanceof Element && n.classList.contains('holo')),
      // One image that does not load is left blank, not the end of the picture.
      onImageErrorHandler: () => undefined,
    }).then(drawnImage);
    const late = new Promise<never>((_, no) => { setTimeout(() => no(new Error('too slow')), TAKE_MS); });
    const img = await Promise.race([drawn, late]);
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const c = document.createElement('canvas');
    c.width = Math.round(width * scale);
    c.height = Math.round(height * scale);
    const g = c.getContext('2d')!;
    g.fillStyle = getComputedStyle(document.body).backgroundColor;
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return toJpeg(c);
  } finally {
    undo.forEach((f) => f());
  }
}

export async function pictureFromFile(file: File): Promise<string> {
  const img = await createImageBitmap(file);
  const by = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * by);
  c.height = Math.round(img.height * by);
  const g = c.getContext('2d')!;
  // A see-through picture is drawn on white: a JPEG has no transparency.
  g.fillStyle = 'white';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return toJpeg(c);
}
