// Copy the reason (Elise, 2026-11-30). When the app refuses something — an
// error after a click, "Missing steps: …" on a status move, a button locked
// with its reason — the person usually has to pass that sentence on to
// someone. Hovering any such message shows a small "Copy" chip at its top
// right; a click puts the text on the clipboard.
//
// One floating chip for the whole app, appended to <body> and positioned over
// the message, so no React tree is touched and every message — today's and
// any added later — gets it without editing its screen. What counts as a
// message (`reasonOf`):
//   - an element with role="alert", or an error paragraph by its class
//     (.modal-error, .composer-err, .err … — MESSAGE_SELECTOR),
//   - a MessageLines block (.msg-lines: refusals with their steps),
//   - anything marked data-copy-reason (the attribute's value, or its text),
//   - a disabled button or field whose title explains why (the locked verbs).

const MESSAGE_SELECTOR = [
  '[role="alert"]',
  '.msg-lines',
  '[data-copy-reason]',
  // The error paragraphs that carry no role: .modal-error, .composer-err,
  // .snooze-err, .err, .ferr … (the app's own spelling of "an error here").
  '.err',
  '.ferr',
  '[class$="-err"]',
  '[class*="-err "]',
  '[class$="-error"]',
  '[class*="-error "]',
  '[class*="-errors"]',
].join(', ');
/** A title shorter than this is a label ("Close"), not a reason. */
const MIN_TITLE_REASON = 20;
const HIDE_DELAY_MS = 350;

interface Target {
  el: Element;
  text: string;
}

/** The message under the pointer and the text to copy, or null. Exported for
    the test. */
export function reasonOf(start: Element | null): Target | null {
  if (!start || start.closest('.copy-reason-chip')) return null;
  const msg = start.closest(MESSAGE_SELECTOR);
  // A wrapper that holds a form (a field flagged in error) is not a message.
  if (msg && !msg.querySelector('input, select, textarea')) {
    const attr = msg.getAttribute('data-copy-reason');
    const text = (attr && attr.trim() !== '' ? attr : textOf(msg)).trim();
    if (text !== '') return { el: msg, text };
  }
  // A locked control explains itself in its title (on it or on the wrapper
  // that carries the tooltip because a disabled button shows none).
  let node: Element | null = start;
  for (let depth = 0; node && depth < 3; depth += 1, node = node.parentElement) {
    const title = node.getAttribute('title')?.trim() ?? '';
    if (title.length < MIN_TITLE_REASON) continue;
    const locked =
      (node as HTMLButtonElement).disabled === true ||
      node.getAttribute('aria-disabled') === 'true' ||
      node.querySelector('button:disabled, input:disabled, select:disabled, [aria-disabled="true"]') !== null;
    if (locked) return { el: node, text: title };
  }
  return null;
}

/** The visible text with MessageLines' bullets kept as "- " lines. */
function textOf(el: Element): string {
  const html = el as HTMLElement;
  const items = el.querySelectorAll('.msg-lines-item');
  if (items.length === 0) return (html.innerText ?? el.textContent ?? '').replace(/\n{3,}/g, '\n\n');
  const out: string[] = [];
  el.querySelectorAll('.msg-lines-text, .msg-lines-item').forEach((n) => {
    const t = (n.textContent ?? '').trim();
    if (t) out.push(n.classList.contains('msg-lines-item') ? `- ${t}` : t);
  });
  return out.join('\n');
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the old way */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

let started = false;

export function initCopyReason(): void {
  if (started || typeof document === 'undefined') return;
  started = true;

  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'copy-reason-chip';
  chip.hidden = true;
  chip.textContent = 'Copy';
  chip.setAttribute('aria-label', 'Copy this message');
  document.body.appendChild(chip);

  let current: Target | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let resetTimer: ReturnType<typeof setTimeout> | null = null;

  const place = () => {
    if (!current) return;
    if (!current.el.isConnected) {
      hide();
      return;
    }
    const r = current.el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) {
      hide();
      return;
    }
    chip.hidden = false;
    const w = chip.offsetWidth || 48;
    const top = Math.max(4, r.top - 10);
    const left = Math.min(window.innerWidth - w - 4, Math.max(4, r.right - w + 6));
    chip.style.top = `${top}px`;
    chip.style.left = `${left}px`;
  };

  const show = (t: Target) => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
    if (current?.el !== t.el) {
      chip.textContent = 'Copy';
      chip.classList.remove('is-copied');
    }
    current = t;
    place();
  };

  const hide = () => {
    current = null;
    chip.hidden = true;
  };

  const scheduleHide = () => {
    if (hideTimer) return;
    hideTimer = setTimeout(() => {
      hideTimer = null;
      hide();
    }, HIDE_DELAY_MS);
  };

  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType === 'touch') return;
      const target = e.target instanceof Element ? e.target : null;
      if (target === chip) {
        if (hideTimer) clearTimeout(hideTimer);
        hideTimer = null;
        return;
      }
      const found = reasonOf(target);
      if (found) show(found);
      else if (current) scheduleHide();
    },
    { passive: true, capture: true },
  );

  // A message a click leaves on screen (the usual case): focus moves away
  // and the pointer is already over it, so the next move shows the chip.
  window.addEventListener('scroll', () => place(), { passive: true, capture: true });
  window.addEventListener('resize', () => place(), { passive: true });

  chip.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!current) return;
    const ok = await writeClipboard(current.text);
    chip.textContent = ok ? 'Copied' : 'Could not copy';
    chip.classList.toggle('is-copied', ok);
    place();
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      chip.textContent = 'Copy';
      chip.classList.remove('is-copied');
      place();
    }, 1400);
  });
  // The chip sits outside every dialog: a press on it must not count as a
  // click outside one and close it.
  chip.addEventListener('pointerdown', (e) => e.stopPropagation());
  chip.addEventListener('mousedown', (e) => e.stopPropagation());
}
