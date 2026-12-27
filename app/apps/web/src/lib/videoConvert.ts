/* A .3gp clip as an MP4 the browser plays (Elise, 2026-12-27).
 *
 * Phones text video as .3gp: H.263 picture and AMR sound, which Chrome and
 * Edge cannot play. The clip is converted here, in the reader's own browser,
 * with ffmpeg compiled to WebAssembly: the stored file stays as it was sent
 * and nothing leaves the page. The converter (32 MB) is loaded on the first
 * clip only, and the browser keeps it.
 */

import type { FFmpeg } from '@ffmpeg/ffmpeg';

const CONVERT_TIMEOUT_MS = 120_000;

let engine: Promise<FFmpeg> | null = null;
/** One clip at a time: the converter is single-threaded. */
let queue: Promise<unknown> = Promise.resolve();
/** Clips already converted in this tab, by their address. */
const done = new Map<string, Promise<string>>();
let seq = 0;

async function loadEngine(): Promise<FFmpeg> {
  const [{ FFmpeg }, core, wasm] = await Promise.all([
    import('@ffmpeg/ffmpeg'),
    import('@ffmpeg/core?url'),
    import('@ffmpeg/core/wasm?url'),
  ]);
  const ff = new FFmpeg();
  // Whole addresses: the converter's worker reads them from its own place.
  const abs = (u: string) => new URL(u, window.location.href).href;
  await ff.load({ coreURL: abs(core.default), wasmURL: abs(wasm.default) });
  return ff;
}

async function convert(url: string): Promise<string> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error('The video could not be read');
  const input = new Uint8Array(await res.arrayBuffer());
  engine ??= loadEngine();
  let ff: FFmpeg | null = null;
  const n = ++seq;
  const from = `in${n}.3gp`;
  const to = `out${n}.mp4`;
  try {
    ff = await engine;
    await ff.writeFile(from, input);
    const code = await ff.exec(
      [
        '-i', from,
        // H.264 wants even sides.
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-movflags', '+faststart',
        to,
      ],
      CONVERT_TIMEOUT_MS,
    );
    if (code !== 0) throw new Error('The video could not be converted');
    const out = await ff.readFile(to);
    await ff.deleteFile(from);
    await ff.deleteFile(to);
    return URL.createObjectURL(new Blob([out as Uint8Array<ArrayBuffer>], { type: 'video/mp4' }));
  } catch (e) {
    // Start clean next time: a failed run can leave the converter unusable.
    engine = null;
    ff?.terminate();
    throw e;
  }
}

/** The address of the clip as an MP4. A failed one may be asked again. */
export function playableVideoUrl(url: string): Promise<string> {
  const known = done.get(url);
  if (known) return known;
  const job = queue.then(() => convert(url));
  queue = job.catch(() => undefined);
  done.set(url, job);
  job.catch(() => done.delete(url));
  return job;
}
