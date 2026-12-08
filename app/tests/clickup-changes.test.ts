// 0211 · changes people make in ClickUp (Elise, 2026-12-04).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clickUpChanges, type ClickUpChangeItem } from '../packages/shared/src/clickupChanges';

const lea = { id: 5, username: 'Lea K', email: 'lea@example.com' };
const item = (x: Partial<ClickUpChangeItem>): ClickUpChangeItem => ({ id: 'h1', date: '1796400000000', field: 'priority', user: lea, source: null, data: {}, ...x });

describe('clickUpChanges', () => {
  it('names the flag colors, the time and the person', () => {
    const [c] = clickUpChanges([item({ before: null, after: { priority: 'high' } })]);
    expect(c).toMatchObject({ kind: 'flag', field: 'Flag', from: 'No flag', to: 'Yellow', user_name: 'Lea K', changed_at: new Date(1796400000000).toISOString() });
  });

  it('leaves out Ion, Jordan Brown, automations, integrations and followers', () => {
    expect(
      clickUpChanges([
        item({ user: { id: 81917863, username: 'Ion' } }),
        item({ user: { id: '82194556', username: 'Jordan Brown' } }),
        item({ user: { id: -1, username: 'ClickBot' } }),
        item({ user: null }),
        item({ source: 'api' }),
        item({ data: { via: 'automation' } }),
        item({ user: { id: 88042564, username: 'IT Admin' } }),
        item({ field: 'status', data: { remapped_status: true } }),
        item({ field: 'follower_add' }),
      ]),
    ).toEqual([]);
  });

  it('words statuses, comments, dropdowns and dates', () => {
    const rows = clickUpChanges(
      [
        item({ id: 1, field: 'status', before: { status: 'open' }, after: { status: 'on site' } }),
        item({ id: 2, field: 'comment', after: '99', comment: { text_content: 'Tech is\n on site' } }),
        item({ id: 3, field: 'custom_field', before: null, after: 'o2', custom_field: { id: 'f', name: 'Trade', type: 'drop_down' } }),
        item({ id: 4, field: 'due_date', before: null, after: '1796400000000' }),
        item({ id: 5, field: 'custom_field', before: null, after: 'true', custom_field: { id: 'g', name: 'Escalated', type: 'checkbox' } }),
      ],
      [{ id: 'f', options: [{ id: 'o2', name: 'Plumbing' }] }],
    );
    expect(rows.map((r) => [r.kind, r.field, r.from, r.to])).toEqual([
      ['status', 'Status', 'open', 'on site'],
      ['comment', 'Comment', null, 'Tech is on site'],
      ['field', 'Trade', null, 'Plumbing'],
      ['other', 'Due date', null, 'Dec 4, 2026'],
      ['field', 'Escalated', 'Not ticked', 'Ticked'],
    ]);
  });
});

it('the service never calls ClickUp', () => {
  const src = readFileSync('apps/api/src/services/clickupChanges.ts', 'utf8');
  expect(src).not.toMatch(/clickupApi/);
});
