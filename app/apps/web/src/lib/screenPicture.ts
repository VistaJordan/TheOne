// A picture for a report sent with Komobi (0261): of the page as it is on the
// screen, or a picture the person chooses. Always a JPEG small enough to send,
// always shown to the person before it goes.

const MAX_SIDE = 1600;
const TAKE_MS = 20_000;

const toJpeg = (c: HTMLCanvasElement): string => c.toDataURL('image/jpeg', 0.82);

export async function pictureOfScreen(): Promise<string> {
  const shell = document.querySelector<HTMLElement>('.shell');
  if (!shell) throw new Error('no page');
  const { toCanvas } = await import('html-to-image');
  // The copy it draws starts every list at its top, so what is scrolled is
  // moved up instead for the moment of the picture, and put back after.
  const undo: (() => void)[] = [];
  for (const el of shell.querySelectorAll<HTMLElement>('*')) {
    const { scrollTop: top, scrollLeft: left } = el;
    if (!top && !left) continue;
    const kids = [...el.children].filter((k): k is HTMLElement => k instanceof HTMLElement);
    const was = kids.map((k) => k.style.translate);
    kids.forEach((k) => { k.style.translate = `${-left}px ${-top}px`; });
    undo.push(() => {
      kids.forEach((k, i) => { k.style.translate = was[i]; });
      el.scrollTop = top;
      el.scrollLeft = left;
    });
  }
  try {
    const { offsetWidth: width, offsetHeight: height } = shell;
    const drawn = toCanvas(shell, {
      width,
      height,
      pixelRatio: Math.min(1, MAX_SIDE / Math.max(width, height)),
      backgroundColor: getComputedStyle(document.body).backgroundColor,
      skipFonts: true,
      filter: (n) => !(n instanceof Element && n.classList.contains('holo')),
    });
    const late = new Promise<never>((_, no) => { setTimeout(() => no(new Error('too slow')), TAKE_MS); });
    return toJpeg(await Promise.race([drawn, late]));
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
