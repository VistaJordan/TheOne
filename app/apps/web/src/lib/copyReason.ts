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
//   - anything marked data-copy-reason (the attribute's value, or its text).
// While Komobi is on for the person (0262) the chip also holds "Need help with
// this?", which opens a bug report with the message in it, and it shows by
// itself for a few seconds when OBI has just refused something.
//
// Never a button or a field (Elise, 2026-12-21): a locked button's tooltip
// stays a tooltip, and the pointer over a control inside a message shows no
// chip — the Copy belongs to texts and errors only.

import { onLastMessage } from './lastMessage';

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
/** Controls: no chip over them, and a message that IS one is not a message. */
const CONTROL_SELECTOR = 'button, select, input, textarea, a[href], [role="button"], [role="menuitem"], [role="option"]';
const HIDE_DELAY_MS = 350;
/** How long it stays by a refusal that just appeared. */
const FRESH_MS = 8000;

let help: ((message: string) => void) | null = null;
/** What Need help with this? does; null while Komobi is not on for the person. */
export function setReasonHelp(f: ((message: string) => void) | null): void {
  help = f;
}

interface Target {
  el: Element;
  text: string;
}

/** The message under the pointer and the text to copy, or null. Exported for
    the test. */
export function reasonOf(start: Element | null): Target | null {
  if (!start || start.closest('.copy-reason-chip')) return null;
  if (start.closest(CONTROL_SELECTOR)) return null;
  const msg = start.closest(MESSAGE_SELECTOR);
  // A wrapper that holds a form (a field flagged in error) is not a message.
  if (msg && !msg.matches(CONTROL_SELECTOR) && !msg.querySelector('input, select, textarea')) {
    const attr = msg.getAttribute('data-copy-reason');
    const text = (attr && attr.trim() !== '' ? attr : textOf(msg)).trim();
    if (text !== '') return { el: msg, text };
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

  const chip = document.createElement('div');
  chip.className = 'copy-reason-chip';
  chip.hidden = true;
  const button = (text: string, label?: string) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    if (label) b.setAttribute('aria-label', label);
    chip.appendChild(b);
    return b;
  };
  const ask = button('Need help with this?');
  const copy = button('Copy', 'Copy this message');
  document.body.appendChild(chip);

  let current: Target | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  let freshUntil = 0;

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
    ask.hidden = help === null || current.el.closest('.holo') !== null;
    chip.hidden = false;
    const w = chip.offsetWidth || 48;
    // Above the message, never over its words (Elise, 2026-12-27).
    const top = Math.max(4, r.top - (chip.offsetHeight || 24) - 3);
    const left = Math.min(window.innerWidth - w - 4, Math.max(4, r.right - w + 6));
    chip.style.top = `${top}px`;
    chip.style.left = `${left}px`;
  };

  const show = (t: Target) => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
    if (current?.el !== t.el) {
      copy.textContent = 'Copy';
      copy.classList.remove('is-copied');
    }
    current = t;
    place();
  };

  const hide = () => {
    current = null;
    freshUntil = 0;
    chip.hidden = true;
  };

  const scheduleHide = () => {
    if (hideTimer) return;
    hideTimer = setTimeout(() => {
      hideTimer = null;
      hide();
    }, Math.max(HIDE_DELAY_MS, freshUntil - Date.now()));
  };

  // OBI has just refused something: find where the page wrote it.
  onLastMessage((text) => {
    if (!help) return;
    const first = text.split('\n')[0].trim().toLowerCase();
    setTimeout(() => {
      for (const el of document.querySelectorAll<HTMLElement>(MESSAGE_SELECTOR)) {
        const t = el.closest('.holo') || el.offsetParent === null ? null : reasonOf(el);
        if (!t || !first || !t.text.toLowerCase().includes(first)) continue;
        freshUntil = Date.now() + FRESH_MS;
        show(t);
        scheduleHide();
        return;
      }
    }, 150);
  });

  document.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType === 'touch') return;
      const target = e.target instanceof Element ? e.target : null;
      if (target && chip.contains(target)) {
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

  ask.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const text = current?.text;
    hide();
    if (text) help?.(text);
  });
  copy.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!current) return;
    const ok = await writeClipboard(current.text);
    copy.textContent = ok ? 'Copied' : 'Could not copy';
    copy.classList.toggle('is-copied', ok);
    place();
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copy.textContent = 'Copy';
      copy.classList.remove('is-copied');
      place();
    }, 1400);
  });
  // The chip sits outside every dialog: a press on it must not count as a
  // click outside one and close it.
  chip.addEventListener('pointerdown', (e) => e.stopPropagation());
  chip.addEventListener('mousedown', (e) => e.stopPropagation());
}
