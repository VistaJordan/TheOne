// What a card's question may be made of. Shared by the routes that save a card
// for everyone and by the reader of a person's own cards, which live in a
// preference and are checked each time they are read (dashboardView.ts).

import { z } from 'zod';
import { DURATION_STATS, TIME_BUCKETS, WIDGET_METRICS, WIDGET_SOURCES } from '@theone/shared';
import { filterSetSchema } from '../routes/views.js';

// 0073 · one end of a "time between" span.
const legSchema = z
  .object({
    kind: z.enum(['event', 'date']),
    field: z.string().min(1).max(200),
    value: z.string().max(200).nullable().optional(),
  })
  .strict();

export const configSchema = z
  .object({
    metric: z.enum(WIDGET_METRICS).default('count'),
    value_field: z.string().min(1).max(200).optional(),
    group_field: z.string().min(1).max(200).optional(),
    time_field: z.string().min(1).max(200).optional(),
    bucket: z.enum(TIME_BUCKETS).optional(),
    stack_field: z.string().min(1).max(200).optional(),
    average_line: z.boolean().optional(),
    // 0073
    from: legSchema.optional(),
    to: legSchema.optional(),
    stat: z.enum(DURATION_STATS).optional(),
    filters: filterSetSchema.optional(),
    limit: z.number().int().min(1).max(50).optional(),
    // 0049
    source: z.enum(WIDGET_SOURCES).optional(),
    source_status: z.array(z.string().min(1).max(40)).max(20).optional(),
    source_overdue: z.boolean().optional(),
    target: z.number().min(0).max(1_000_000_000).optional(),
    refresh_seconds: z.number().int().min(1).max(3600).optional(),
    text: z.string().max(4000).optional(),
    url: z.string().max(2000).optional(),
    button_label: z.string().max(80).optional(),
    // 0068 · the tab and the group a card sits in.
    tab: z.string().trim().max(40).optional(),
    section: z.string().trim().max(60).optional(),
  })
  .strict();
