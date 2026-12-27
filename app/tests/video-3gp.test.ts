/* 2026-12-27 (Elise) — a phone clip (.3gp) plays: converted in the browser when
 * opened, the stored file untouched; an approved video opens in the viewer. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VIDEO_TYPE_BY_EXTENSION, isConvertedVideoType, isPlayableVideoType, isViewableType } from '../packages/shared/src';

const src = (p: string) => readFileSync(new URL(`../apps/web/src/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('which videos', () => {
  it('a .3gp is converted, the ones browsers play are not', () => {
    expect(isConvertedVideoType(VIDEO_TYPE_BY_EXTENSION['3gp'])).toBe(true);
    for (const t of ['video/mp4', 'video/quicktime', 'video/webm']) {
      expect(isConvertedVideoType(t)).toBe(false);
      expect(isPlayableVideoType(t)).toBe(true);
    }
  });
  it('the viewer shows pictures and videos that play, not documents', () => {
    for (const t of ['image/jpeg', 'video/mp4', 'video/3gpp']) expect(isViewableType(t)).toBe(true);
    for (const t of ['application/pdf', 'video/x-dav', null]) expect(isViewableType(t)).toBe(false);
  });
});

describe('where', () => {
  it('both viewers and a message', () => {
    expect(src('components/wo/PhotoReviewViewer.tsx').match(/<ConvertedVideo /g)).toHaveLength(2);
    expect(src('components/wo/messages/WoMessageBubble.tsx')).toMatch(/<ConvertedVideo [^>]*onDemand/);
  });
  it('an approved video on the Drive tab opens in the viewer', () => {
    const card = src('components/wo/PhotosCard.tsx');
    expect(card).toContain('...fromClient, ...files].filter((a) => isViewableType(a.content_type))');
    expect(card.match(/<FileList [^>]*onOpen=/g)).toHaveLength(2);
  });
  it('the converter is loaded only when a clip is opened', () => {
    const lib = src('lib/videoConvert.ts');
    expect(lib).not.toMatch(/^import (?!type)/m);
    expect(lib).toContain("import('@ffmpeg/core/wasm?url')");
  });
});
