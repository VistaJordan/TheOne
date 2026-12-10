/* The drawing half of a dashboard card (0042) — bars and a donut.
 *
 * Loaded lazily (see WidgetCard) so only the Dashboard route pays for
 * Recharts; the rest of the app never downloads it.
 *
 * Rules this file follows, because a chart is read by people:
 *   · Hues come from the theme's eight chart tokens, IN ORDER and never
 *     cycled. A ninth bucket is not a ninth hue — the API already folded the
 *     tail into "other", which wears the neutral.
 *   · Text wears ink tokens, never the series colour. The coloured mark
 *     beside a label is what carries identity.
 *   · Bars run horizontally: a trade, a client or a person's name is long,
 *     and a horizontal bar gives it a whole row to sit on instead of a
 *     rotated stub under a column.
 *   · Every mark has a hover tooltip, and the donut also has a legend with
 *     values — identity is never colour alone.
 *   · The grid is recessive, and marks are separated by a 2px surface gap so
 *     two touching colours never read as one.
 */

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  LabelList,
  Line,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ChartDatum, StackedChart } from './chartPalette';
import { useContext } from 'react';
import { ChartFill } from './chartFill';
import { STACK_OTHER_LABEL } from '@theone/shared';

/** What Recharts hands a custom tooltip — narrowed to the part we read. */
interface TooltipProps {
  active?: boolean;
  payload?: Array<{ payload: ChartDatum }>;
}

/** One hovered mark, in the app's own card styling rather than Recharts'. */
function CardTooltip({ active, payload, fmt }: TooltipProps & { fmt: (n: number) => string }) {
  const d = payload?.[0]?.payload;
  if (!active || !d) return null;
  return (
    <div className="chart-tip">
      <span className="chart-tip-dot" style={{ background: d.color }} aria-hidden="true" />
      <span className="chart-tip-name">{d.name}</span>
      <span className="chart-tip-val">{fmt(d.value)}</span>
    </div>
  );
}
/** Which button and keys a pick was made with: a middle-click or Ctrl / Cmd-click
    opens the drill-down in a new tab (lib/linkNav.ts). */
export type PickEvent = { button?: number; ctrlKey?: boolean; metaKey?: boolean };

function datumOf(d: unknown): ChartDatum {
  return (d as { payload: ChartDatum }).payload ?? (d as ChartDatum);
}


export function WidgetBars({
  data,
  fmt,
  onPick,
}: {
  data: ChartDatum[];
  fmt: (n: number) => string;
  onPick?: (d: ChartDatum, e?: PickEvent) => void;
}) {
  const fill = useContext(ChartFill);
  // Enough height for every bar to keep a readable row, and a floor so a
  // one-bar card does not collapse.
  const height = Math.max(120, data.length * 34 + 16);
  return (
    <ResponsiveContainer width="100%" height={fill ? '100%' : height}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 44, bottom: 4, left: 4 }}>
        <XAxis type="number" hide />
        <YAxis
          type="category"
          dataKey="name"
          width={124}
          tickLine={false}
          axisLine={false}
          tick={{ fill: 'var(--ink-2)', fontSize: 11 }}
        />
        <Tooltip
          cursor={{ fill: 'var(--chart-grid)' }}
          content={(props) => <CardTooltip {...(props as unknown as TooltipProps)} fmt={fmt} />}
        />
        <Bar
          dataKey="value"
          radius={[0, 4, 4, 0]}
          isAnimationActive={false}
          onClick={(d: unknown, _i: number, e?: PickEvent) => onPick?.(datumOf(d), e)}
          // A middle-click opens the drill-down in a new tab (it fires no click).
          onMouseUp={(d: unknown, _i: number, e?: PickEvent) => e?.button === 1 && onPick?.(datumOf(d), e)}
          label={{
            position: 'right',
            fill: 'var(--ink-2)',
            fontSize: 11,
            formatter: (v: unknown) => fmt(Number(v ?? 0)),
          }}
        >
          {data.map((d) => (
            <Cell key={d.name} fill={d.color} fillOpacity={d.dim ? 0.28 : 1} cursor={onPick ? 'pointer' : 'default'} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function WidgetDonut({
  data,
  fmt,
  onPick,
}: {
  data: ChartDatum[];
  fmt: (n: number) => string;
  onPick?: (d: ChartDatum, e?: PickEvent) => void;
}) {
  const fill = useContext(ChartFill);
  const total = data.reduce((n, d) => n + d.value, 0);
  return (
    <div className="donut-wrap">
      <ResponsiveContainer width="100%" height={fill ? '100%' : 180}>
        <PieChart>
          <Tooltip content={(props) => <CardTooltip {...(props as unknown as TooltipProps)} fmt={fmt} />} />
          <Pie
            data={data}
            dataKey="value"
            nameKey="name"
            innerRadius={48}
            outerRadius={76}
            paddingAngle={2}
            stroke="var(--chart-gap)"
            strokeWidth={2}
            isAnimationActive={false}
            onClick={(d: unknown, _i: number, e?: PickEvent) => onPick?.(datumOf(d), e)}
            // A middle-click opens the drill-down in a new tab (it fires no click).
            onMouseUp={(d: unknown, _i: number, e?: PickEvent) => e?.button === 1 && onPick?.(datumOf(d), e)}
          >
            {data.map((d) => (
              <Cell key={d.name} fill={d.color} fillOpacity={d.dim ? 0.28 : 1} cursor={onPick ? 'pointer' : 'default'} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>

      {/* The legend carries the value too, so the donut never has to be read
          by slice size alone. */}
      <ul className="chart-legend">
        {data.map((d) => (
          <li key={d.name}>
            <span className="chart-tip-dot" style={{ background: d.color }} aria-hidden="true" />
            <span className="chart-legend-name">{d.name}</span>
            <span className="chart-legend-val">{fmt(d.value)}</span>
            <span className="chart-legend-pct">
              {total > 0 ? `${Math.round((d.value / total) * 100)}%` : '—'}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Columns split by a second field (Elise, 2026-12-04): what came in each day,
 *  by client. The total sits on top of its column, the parts are named in the
 *  legend and the tooltip, and the dashed line is the columns' average. */
export function WidgetStacked({
  chart,
  fmt,
  onPick,
}: {
  chart: StackedChart;
  fmt: (n: number) => string;
  onPick?: (column: string | null, part: StackedChart['parts'][number], e?: PickEvent) => void;
}) {
  const fill = useContext(ChartFill);
  type Row = StackedChart['columns'][number];
  const columnOf = (d: unknown) => ((d as { payload?: Row }).payload ?? (d as Row)).raw;
  return (
    <>
      {/* 2026-12-08 (Elise): with more than eight named parts the columns are
          drawn taller, so a client with one work order still shows. */}
      <ResponsiveContainer width="100%" height={fill ? '100%' : (chart.flat ? 260 : 300) + (chart.parts.length > 9 ? 120 : 0)}>
        <ComposedChart data={chart.columns} margin={{ top: 22, right: 8, bottom: 4, left: 0 }} barCategoryGap="22%">
          <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
          <XAxis
            dataKey="name"
            tickLine={false}
            axisLine={{ stroke: 'var(--chart-grid)' }}
            tick={{ fill: 'var(--ink-2)', fontSize: 10.5 }}
            {...(chart.flat
              ? { minTickGap: 4 }
              : {
                  interval: 0,
                  angle: -35,
                  textAnchor: 'end' as const,
                  height: 78,
                  tickFormatter: (v: unknown) => (String(v).length > 16 ? `${String(v).slice(0, 15)}…` : String(v)),
                })}
          />
          <YAxis
            width={40}
            allowDecimals={false}
            tickLine={false}
            axisLine={false}
            tick={{ fill: 'var(--ink-3)', fontSize: 10.5 }}
            tickFormatter={(v: unknown) => fmt(Number(v ?? 0))}
          />
          <Tooltip
            cursor={{ fill: 'var(--chart-grid)' }}
            content={(props) => {
              const { active, payload } = props as unknown as { active?: boolean; payload?: { payload: Row }[] };
              const row = payload?.[0]?.payload;
              if (!active || !row) return null;
              return (
                <div className="chart-tip is-stack">
                  <b>{row.name}: {fmt(row.total)}</b>
                  {/* 2026-12-08 (Elise): the most work orders first; Other stays last. */}
                  {chart.parts
                    .map((p, i) => ({ p, v: row.values[i] }))
                    .filter((x) => x.v > 0)
                    .sort((x, y) => Number(x.p.name === STACK_OTHER_LABEL) - Number(y.p.name === STACK_OTHER_LABEL) || y.v - x.v)
                    .map(({ p, v }) => (
                      <span key={p.name} className="chart-tip-row">
                        <span className="chart-tip-dot" style={{ background: p.color }} aria-hidden="true" />
                        <span className="chart-tip-name">{p.name}</span>
                        <span className="chart-tip-val">{fmt(v)}</span>
                      </span>
                    ))}
                </div>
              );
            }}
          />
          {chart.parts.map((p, i) => (
            <Bar
              key={p.name}
              dataKey={(d: Row) => d.values[i]}
              name={p.name}
              stackId={chart.grouped ? undefined : 'all'}
              maxBarSize={chart.grouped ? 18 : 46}
              fill={p.color}
              stroke="var(--chart-gap)"
              strokeWidth={1}
              cursor={onPick ? 'pointer' : 'default'}
              isAnimationActive={false}
              onClick={(d: unknown, _i: number, e?: PickEvent) => onPick?.(columnOf(d), p, e)}
              // A middle-click opens the drill-down in a new tab (it fires no click).
              onMouseUp={(d: unknown, _i: number, e?: PickEvent) => e?.button === 1 && onPick?.(columnOf(d), p, e)}
            >
              {chart.dim &&
                chart.columns.map((c) => <Cell key={c.name} fillOpacity={chart.dim!(c.raw, i) ? 0.28 : 1} />)}
            </Bar>
          ))}
          {/* Drawn as nothing: it only carries each column's total. Side by
              side, each bar shows its own height, so no total sits on top. */}
          {!chart.grouped && (
            <Line dataKey="total" stroke="none" dot={false} activeDot={false} isAnimationActive={false}>
              <LabelList
                dataKey="total"
                position="top"
                fill="var(--ink)"
                fontSize={11}
                fontWeight={600}
                formatter={(v: unknown) => fmt(Number(v ?? 0))}
              />
            </Line>
          )}
          {chart.average !== null && (
            <ReferenceLine y={chart.average} stroke="var(--ink-2)" strokeDasharray="5 4" />
          )}
        </ComposedChart>
      </ResponsiveContainer>
      <ul className="chart-legend is-inline">
        {chart.parts.map((p) => (
          <li key={p.name}>
            <span className="chart-tip-dot" style={{ background: p.color }} aria-hidden="true" />
            <span className="chart-legend-name">{p.name}</span>
          </li>
        ))}
        {chart.average !== null && (
          <li>
            <span className="chart-legend-dash" aria-hidden="true" />
            <span className="chart-legend-name">Average {fmt(chart.average)}</span>
          </li>
        )}
      </ul>
    </>
  );
}

/** A line over time (0044).
 *
 * The only card that reads left-to-right rather than biggest-first, because
 * that is what a trend is. One series, so no legend — the card's title names
 * it — and a dot on every point so a single month still shows something. The
 * area under the line is a faint wash of the same hue: it makes the shape
 * readable at a glance without adding a second colour to decode.
 */
export function WidgetLine({
  data,
  fmt,
  onPick,
}: {
  data: ChartDatum[];
  fmt: (n: number) => string;
  onPick?: (d: ChartDatum, e?: PickEvent) => void;
}) {
  const fill = useContext(ChartFill);
  return (
    <ResponsiveContainer width="100%" height={fill ? '100%' : 200}>
      <AreaChart
        data={data}
        margin={{ top: 8, right: 12, bottom: 4, left: 4 }}
        style={onPick ? { cursor: 'pointer' } : undefined}
        onClick={(state: unknown, e?: unknown) => {
          const d = (state as { activePayload?: { payload: ChartDatum }[] } | null)?.activePayload?.[0]?.payload;
          if (d) onPick?.(d, e as PickEvent | undefined);
        }}
      >
        <defs>
          <linearGradient id="widget-line-wash" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.28} />
            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
        <XAxis
          dataKey="name"
          tickLine={false}
          axisLine={{ stroke: 'var(--chart-grid)' }}
          tick={{ fill: 'var(--ink-3)', fontSize: 10.5 }}
          minTickGap={16}
        />
        <YAxis
          width={44}
          tickLine={false}
          axisLine={false}
          tick={{ fill: 'var(--ink-3)', fontSize: 10.5 }}
          tickFormatter={(v: unknown) => fmt(Number(v ?? 0))}
        />
        <Tooltip content={(props) => <CardTooltip {...(props as unknown as TooltipProps)} fmt={fmt} />} />
        <Area
          type="monotone"
          dataKey="value"
          stroke="var(--chart-1)"
          strokeWidth={2}
          fill="url(#widget-line-wash)"
          isAnimationActive={false}
          activeDot={{ r: 5, cursor: onPick ? 'pointer' : 'default' }}
          dot={{ r: 3, fill: 'var(--chart-1)', strokeWidth: 0 }}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Bars with a line (2026-12-10): one measure as bars on the left axis, a
 *  second as a line on the right axis, over the same buckets — work orders
 *  received each month and their average cost, say. Two series, so a legend. */
export function WidgetCombo({
  data,
  fmt,
  fmt2,
  barLabel,
  lineLabel,
  onPick,
}: {
  data: ChartDatum[];
  fmt: (n: number) => string;
  fmt2: (n: number) => string;
  barLabel: string;
  lineLabel: string;
  onPick?: (d: ChartDatum, e?: PickEvent) => void;
}) {
  const fill = useContext(ChartFill);
  return (
    <>
      <ResponsiveContainer width="100%" height={fill ? '100%' : 240}>
        <ComposedChart data={data} margin={{ top: 10, right: 4, bottom: 4, left: 0 }} barCategoryGap="22%">
          <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
          <XAxis
            dataKey="name"
            tickLine={false}
            axisLine={{ stroke: 'var(--chart-grid)' }}
            tick={{ fill: 'var(--ink-2)', fontSize: 10.5 }}
            minTickGap={6}
            tickFormatter={(v: unknown) => (String(v).length > 14 ? `${String(v).slice(0, 13)}…` : String(v))}
          />
          <YAxis yAxisId="bars" width={44} tickLine={false} axisLine={false} tick={{ fill: 'var(--ink-3)', fontSize: 10.5 }} tickFormatter={(v: unknown) => fmt(Number(v ?? 0))} />
          <YAxis yAxisId="line" orientation="right" width={48} tickLine={false} axisLine={false} tick={{ fill: 'var(--ink-3)', fontSize: 10.5 }} tickFormatter={(v: unknown) => fmt2(Number(v ?? 0))} />
          <Tooltip
            cursor={{ fill: 'var(--chart-grid)' }}
            content={(props) => {
              const { active, payload } = props as unknown as TooltipProps;
              const d = payload?.[0]?.payload;
              if (!active || !d) return null;
              return (
                <div className="chart-tip is-stack">
                  <b>{d.name}</b>
                  <span className="chart-tip-row">
                    <span className="chart-tip-dot" style={{ background: 'var(--chart-1)' }} aria-hidden="true" />
                    <span className="chart-tip-name">{barLabel}</span>
                    <span className="chart-tip-val">{fmt(d.value)}</span>
                  </span>
                  <span className="chart-tip-row">
                    <span className="chart-tip-dot" style={{ background: 'var(--chart-3)' }} aria-hidden="true" />
                    <span className="chart-tip-name">{lineLabel}</span>
                    <span className="chart-tip-val">{d.value2 === undefined ? '—' : fmt2(d.value2)}</span>
                  </span>
                </div>
              );
            }}
          />
          <Bar
            yAxisId="bars"
            dataKey="value"
            maxBarSize={46}
            fill="var(--chart-1)"
            isAnimationActive={false}
            onClick={(d: unknown, _i: number, e?: PickEvent) => onPick?.(datumOf(d), e)}
            onMouseUp={(d: unknown, _i: number, e?: PickEvent) => e?.button === 1 && onPick?.(datumOf(d), e)}
          >
            {data.map((d) => (
              <Cell key={d.name} fillOpacity={d.dim ? 0.28 : 1} cursor={onPick ? 'pointer' : 'default'} />
            ))}
          </Bar>
          <Line
            yAxisId="line"
            type="monotone"
            dataKey="value2"
            stroke="var(--chart-3)"
            strokeWidth={2}
            dot={{ r: 3, fill: 'var(--chart-3)', strokeWidth: 0 }}
            isAnimationActive={false}
            connectNulls
          />
        </ComposedChart>
      </ResponsiveContainer>
      <ul className="chart-legend is-inline">
        <li>
          <span className="chart-tip-dot" style={{ background: 'var(--chart-1)' }} aria-hidden="true" />
          <span className="chart-legend-name">{barLabel}</span>
        </li>
        <li>
          <span className="chart-legend-line" aria-hidden="true" />
          <span className="chart-legend-name">{lineLabel}</span>
        </li>
      </ul>
    </>
  );
}
