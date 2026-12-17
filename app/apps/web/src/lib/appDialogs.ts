/** OBI's own pop-ups, in place of the browser's confirm / prompt / alert
 *  ("obi-sandy.vercel.app says…"). Callable from anywhere; each answers with a
 *  promise. Drawn by components/AppDialogs.tsx, mounted once in App.tsx. A
 *  second one asked while one is open waits its turn. */

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** The verb on the confirming button, e.g. "Unlock quote". */
  confirmLabel: string;
  danger?: boolean;
}

export interface AskTextOptions extends ConfirmOptions {
  label: string;
  initial?: string;
  /** Blank is an answer too; otherwise the button waits for some text. */
  optional?: boolean;
}

export interface TellOptions {
  title: string;
  message: string;
}

export type DialogRequest =
  | { id: number; kind: 'confirm'; options: ConfirmOptions; resolve: (ok: boolean) => void }
  | { id: number; kind: 'text'; options: AskTextOptions; resolve: (text: string | null) => void }
  | { id: number; kind: 'tell'; options: TellOptions; resolve: () => void };

let queue: DialogRequest[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function setQueue(next: DialogRequest[]): void {
  queue = next;
  listeners.forEach((l) => l());
}

export function subscribeDialogs(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const currentDialog = (): DialogRequest | null => queue[0] ?? null;
export const closeDialog = (id: number): void => setQueue(queue.filter((d) => d.id !== id));

/** True when confirmed, false when cancelled. */
export function askConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => setQueue([...queue, { id: nextId++, kind: 'confirm', options, resolve }]));
}

/** The trimmed text, or null when cancelled. */
export function askText(options: AskTextOptions): Promise<string | null> {
  return new Promise((resolve) => setQueue([...queue, { id: nextId++, kind: 'text', options, resolve }]));
}

/** Something to read, with one OK button. */
export function tell(options: TellOptions): Promise<void> {
  return new Promise((resolve) => setQueue([...queue, { id: nextId++, kind: 'tell', options, resolve }]));
}
