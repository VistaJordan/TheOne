// A dashboard as an email (migration 0230, Elise 2026-12-10). Pure: the board's
// name, the period, its cards and their answers in, a subject, an HTML body and
// a plain-text body out. Inline styles only (mail clients drop <style>), tables
// for layout, every value escaped.

import {
  changeTone,
  changeVsPrevious,
  formatBucket,
  metricIsAdditive,
  widgetAsksQuestion,
  widgetIsFigure,
  widgetSubtitle,
  type DashboardWidget,
  type WidgetConfig,
  type WidgetResult,
} from '@theone/shared';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Money reads as money, a percent as a percent, an average keeps a decimal. */
export function emailFormatter(config: WidgetConfig): (n: number) => string {
  if (config.metric === 'duration') {
    return (n) => {
      const h = n / 3600;
      return h >= 48 ? `${(h / 24).toFixed(1)} days` : h >= 1 ? `${h.toFixed(1)} h` : `${Math.round(n / 60)} min`;
    };
  }
  if (config.metric === 'percent' || (config.metric === 'ratio' && config.as_percent)) {
    return (n) => `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
  }
  const money = config.metric !== 'count' && /nte|cost|invoiced|profit|amount|price|total|subtotal|tax/i.test(config.value_field ?? '');
  return (n) => {
    if (!Number.isFinite(n)) return '—';
    if (money) return `$${Math.round(n).toLocaleString('en-US')}`;
    if (config.metric === 'avg' || config.metric === 'ratio') return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
    return Math.round(n).toLocaleString('en-US');
  };
}

const TD = 'padding:4px 8px;border-bottom:1px solid #e5e7eb;font-size:13px;';
const TDN = `${TD}text-align:right;font-variant-numeric:tabular-nums;`;

function rows(pairs: [string, string, string?][]): string {
  return pairs
    .map(([a, b, c]) => `<tr><td style="${TD}">${esc(a)}</td><td style="${TDN}">${esc(b)}</td>${c !== undefined ? `<td style="${TDN}">${esc(c)}</td>` : ''}</tr>`)
    .join('');
}

/** One card's answer as HTML and as text lines. */
function cardBody(w: DashboardWidget, r: WidgetResult | undefined): { html: string; text: string[] } {
  if (!r) return { html: '<p style="color:#6b7280;font-size:13px">No answer.</p>', text: ['No answer.'] };
  if (r.error) return { html: `<p style="color:#6b7280;font-size:13px">${esc(r.error)}</p>`, text: [r.error] };
  const fmt = emailFormatter(w.config);
  const time = Boolean(w.config.time_field);
  const label = (v: string | null, isTime = time) => (v === null ? 'Not set' : isTime ? formatBucket(v, w.config.bucket) : v);

  if (widgetIsFigure(w.kind)) {
    const change = w.config.compare ? changeVsPrevious(r.total, r.previous) : null;
    const tone = change ? changeTone(w.config, change.diff) : null;
    const word = change
      ? `${change.diff >= 0 ? '+' : '−'}${fmt(Math.abs(change.diff))}${change.pct !== null ? ` (${change.pct >= 0 ? '+' : '−'}${Math.abs(change.pct).toFixed(0)}%)` : ''} vs the period before`
      : '';
    const colour = tone === 'good' ? '#15803d' : tone === 'bad' ? '#b91c1c' : '#6b7280';
    return {
      html: `<p style="margin:0;font-size:28px;font-weight:700;color:#111827">${esc(fmt(r.total))}</p>
             <p style="margin:2px 0 0;font-size:12px;color:#6b7280">${esc(widgetSubtitle(w.config))}</p>
             ${word ? `<p style="margin:4px 0 0;font-size:12px;color:${colour}">${esc(word)}</p>` : ''}`,
      text: [`${fmt(r.total)}${word ? ` · ${word}` : ''}`],
    };
  }

  if (r.matrix) {
    const m = r.matrix;
    const head = `<tr><th style="${TD}"></th>${m.cols.map((c) => `<th style="${TDN}">${esc(label(c, false))}</th>`).join('')}<th style="${TDN}">Total</th></tr>`;
    const body = m.rows
      .map((row, i) => `<tr><td style="${TD}">${esc(label(row, m.row_time))}</td>${m.cells[i].map((v) => `<td style="${TDN}">${v === null ? '' : esc(fmt(v))}</td>`).join('')}<td style="${TDN}font-weight:600">${esc(fmt(m.row_totals[i]))}</td></tr>`)
      .join('');
    const foot = `<tr><td style="${TD}font-weight:600">Total</td>${m.col_totals.map((v) => `<td style="${TDN}font-weight:600">${esc(fmt(v))}</td>`).join('')}<td style="${TDN}font-weight:700">${esc(fmt(r.total))}</td></tr>`;
    const more = m.more_rows || m.more_cols ? `<p style="font-size:12px;color:#6b7280">${m.more_rows ? `${m.more_rows} more rows` : ''}${m.more_rows && m.more_cols ? ' and ' : ''}${m.more_cols ? `${m.more_cols} more columns` : ''} not shown.</p>` : '';
    return {
      html: `<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%">${head}${body}${foot}</table>${more}`,
      text: m.rows.map((row, i) => `${label(row, m.row_time)}: ${fmt(m.row_totals[i])}`).concat(`Total: ${fmt(r.total)}`),
    };
  }

  if (r.stack) {
    const pairs: [string, string][] = r.stack.columns.map((c) => [label(c.value), fmt(c.n)]);
    pairs.push(['Total', fmt(r.total)]);
    return {
      html: `<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%">${rows(pairs)}</table>`,
      text: pairs.map(([a, b]) => `${a}: ${b}`),
    };
  }

  const two = r.buckets2 && r.buckets2.length === r.buckets.length ? r.buckets2 : null;
  const fmt2 = w.config.second ? emailFormatter({ ...w.config, ...w.config.second }) : fmt;
  const pairs: [string, string, string?][] = r.buckets.map((b, i) => [label(b.value), fmt(b.n), ...(two ? [fmt2(two[i].n)] : [])] as [string, string, string?]);
  if (r.other > 0 && metricIsAdditive(w.config.metric)) pairs.push(['Everything else', fmt(r.other)]);
  pairs.push(['Total', fmt(r.total), ...(two && r.total2 !== undefined ? [fmt2(r.total2)] : [])] as [string, string, string?]);
  return {
    html: `<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%">${rows(pairs)}</table>`,
    text: pairs.map(([a, b, c]) => `${a}: ${b}${c ? ` · ${c}` : ''}`),
  };
}

export function renderDashboardEmail(args: {
  board: string;
  period: string;
  narrowed: boolean;
  cards: DashboardWidget[];
  results: Map<string, WidgetResult>;
  link: string;
  subject?: string | null;
  today: string;
}): { subject: string; html: string; text: string } {
  const subject = args.subject?.trim() || `${args.board} · ${args.today}`;
  const asked = args.cards.filter((w) => widgetAsksQuestion(w.kind));
  const blocks = asked.map((w) => ({ w, body: cardBody(w, args.results.get(w.id)) }));
  const scope = `${args.period}${args.narrowed ? ', narrowed by the board’s filters' : ''}`;
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f3f4f6;font-family:Segoe UI,Arial,sans-serif;color:#111827">
<table cellspacing="0" cellpadding="0" style="max-width:720px;width:100%;margin:0 auto;background:#ffffff;border-radius:8px">
<tr><td style="padding:20px 24px 8px"><h1 style="margin:0;font-size:20px">${esc(args.board)}</h1>
<p style="margin:4px 0 0;font-size:13px;color:#6b7280">${esc(scope)} · ${esc(args.today)}</p></td></tr>
${blocks
  .map(
    ({ w, body }) => `<tr><td style="padding:14px 24px;border-top:1px solid #f3f4f6">
<h2 style="margin:0 0 8px;font-size:14px;color:#374151">${esc(w.label)}</h2>${body.html}</td></tr>`,
  )
  .join('\n')}
<tr><td style="padding:16px 24px 22px"><a href="${esc(args.link)}" style="display:inline-block;padding:8px 14px;background:#2563eb;color:#ffffff;border-radius:6px;text-decoration:none;font-size:13px">Open the dashboard</a></td></tr>
</table></body></html>`;
  const text = [
    `${args.board} — ${scope} · ${args.today}`,
    '',
    ...blocks.flatMap(({ w, body }) => [w.label, ...body.text.map((t) => `  ${t}`), '']),
    `Open the dashboard: ${args.link}`,
  ].join('\n');
  return { subject, html, text };
}
