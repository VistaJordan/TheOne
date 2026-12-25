// The last refusal OBI showed in this tab, for a bug report sent with Holo
// (0261). Kept in memory only, and only sent when the person sends a report.

const KEEP_MS = 10 * 60_000;
let last: { text: string; at: number } | null = null;

export function noteLastMessage(text: string): void {
  last = { text, at: Date.now() };
}

/** What is on the screen now, else the last refusal of the past ten minutes. */
export function lastMessageShown(): string | null {
  for (const el of document.querySelectorAll<HTMLElement>('[role="alert"]')) {
    if (el.closest('.holo') || el.offsetParent === null) continue;
    const text = el.innerText.trim();
    if (text) return text.slice(0, 1000);
  }
  return last && Date.now() - last.at < KEEP_MS ? last.text.slice(0, 1000) : null;
}
