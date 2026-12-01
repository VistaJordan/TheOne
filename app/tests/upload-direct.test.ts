// Uploads have no size limit and From client files need no approval (Elise,
// 2026-12-01). The browser puts the file straight into the private Blob store
// with a one-time path + client token the API issued for that work order, then
// registers it; the API checks its own ticket, the work order's folder, that
// the key is not already filed, and what the store holds (head).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { attachmentLandsApproved } from '../packages/shared/src/attachments';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('From client files land approved', () => {
  it('kind client or from_client, nothing else', () => {
    expect(attachmentLandsApproved('client')).toBe(true);
    expect(attachmentLandsApproved(null, true)).toBe(true);
    expect(attachmentLandsApproved(undefined, false)).toBe(false);
    for (const k of ['before', 'after', 'signoff', 'other'] as const) expect(attachmentLandsApproved(k)).toBe(false);
  });

  it('the API reads it for every upload; the creator window is gone', () => {
    const svc = read('apps/api/src/services/attachments.ts');
    expect(svc).toContain('const fromClient = attachmentLandsApproved(input.kind ?? null, input.from_client);');
    expect(svc).not.toContain('FROM_CLIENT_WINDOW_MIN');
  });

  it('the Drive tab has a From client button that uploads as kind client', () => {
    const card = read('apps/web/src/components/wo/PhotosCard.tsx');
    expect(card).toContain("onChange={(e) => void sendFiles(e.target.files, 'client')}");
    expect(card).toMatch(/From client\r?\n/);
  });
});

describe('direct uploads, no size limit', () => {
  const svc = read('apps/api/src/services/attachments.ts');

  it('upload-start issues a path-scoped client token and an HMAC ticket', () => {
    expect(svc).toContain("import { generateClientTokenFromReadWriteToken } from '@vercel/blob/client';");
    expect(svc).toMatch(/generateClientTokenFromReadWriteToken\(\{\s*token: blobToken,\s*pathname,\s*allowedContentTypes: \[contentType\],/);
    expect(svc).toContain("createHmac('sha256', secret)");
    expect(read('apps/api/src/routes/workOrders.ts')).toContain("app.post('/work-orders/:id/attachments/upload-start'");
  });

  it('registering checks the ticket, the folder, a repeat and the stored file', () => {
    expect(svc).toContain('ticketMatches(blobToken, taskId, actor.id, storageKey, input.ticket ??');
    expect(svc).toContain('storageKey.startsWith(`work-orders/${safeName(woNumber)}/`)');
    expect(svc).toContain('SELECT 1 FROM attachment WHERE storage_key = $1 LIMIT 1');
    expect(svc).toContain('stored = await head(storageKey, { token: blobToken });');
  });

  it('the browser puts the file itself, private, full size, and nothing shrinks or caps it', () => {
    const up = read('apps/web/src/lib/upload.ts');
    expect(up).toContain("await import('@vercel/blob/client')");
    expect(up).toContain("access: 'private'");
    expect(up).toContain('multipart: file.size > MULTIPART_FROM_BYTES');
    expect(up).not.toMatch(/ATTACHMENT_MAX_BYTES|canvas|toDataURL/);
    for (const f of [
      'apps/web/src/components/wo/PhotosCard.tsx',
      'apps/web/src/components/wo/messages/MessageComposer.tsx',
      'apps/web/src/components/wo/PopRequestBlock.tsx',
      'apps/web/src/components/wo/list/CreateWorkOrderDialog.tsx',
    ]) {
      const src = read(f);
      expect(src, f).toContain('uploadFile(');
      expect(src, f).not.toMatch(/prepareFile|ATTACHMENT_MAX_BYTES/);
    }
  });
});
