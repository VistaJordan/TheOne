// OBI installs as an app: the manifest and every icon it names are in public/ (Elise, 2026-12-04).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const web = join(__dirname, '../apps/web');
const manifest = JSON.parse(readFileSync(join(web, 'public/manifest.webmanifest'), 'utf8')) as {
  display: string;
  icons: { src: string; sizes: string; purpose: string }[];
  shortcuts: { url: string }[];
};

/** A PNG's width and height, read off its header. */
function pngSize(path: string): string {
  const png = readFileSync(join(web, 'public', path));
  expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
  return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
}

describe('installable app', () => {
  it('index.html links the manifest and the phone icon', () => {
    const html = readFileSync(join(web, 'index.html'), 'utf8');
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain('href="/brand/app/apple-touch-icon.png"');
    expect(html).toContain('name="theme-color"');
    expect(pngSize('brand/app/apple-touch-icon.png')).toBe('180x180');
  });

  it('every icon exists at the size the manifest says, in both purposes', () => {
    expect(manifest.display).toBe('standalone');
    for (const icon of manifest.icons) expect(pngSize(icon.src)).toBe(icon.sizes);
    for (const purpose of ['any', 'maskable']) {
      const sizes = manifest.icons.filter((i) => i.purpose === purpose).map((i) => i.sizes);
      expect(sizes).toEqual(['192x192', '512x512']);
    }
  });

  it('every shortcut opens a page that exists', () => {
    const app = readFileSync(join(web, 'src/App.tsx'), 'utf8');
    for (const s of manifest.shortcuts) expect(app).toContain(`path="${s.url}"`);
  });
});
