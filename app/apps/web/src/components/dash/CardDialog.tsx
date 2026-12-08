/* The card editor of a dashboard: what to count, how to cut it, how to draw
 * it. It hands the finished card to the board, which saves it for everyone or
 * on the person's own view (DashboardBoard.tsx). */

import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  DASH_DEFAULT_TAB,
  DURATION_STATS,
  DURATION_STAT_LABELS,
  LINE_DEFAULT_LIMIT,
  LIVE_DEFAULT_SECONDS,
  SOURCE_FIELDS,
  SOURCE_STATUSES,
  SPAN_END_FIELD,
  TIME_BUCKETS,
  TIME_BUCKET_LABELS,
  WIDGET_DEFAULT_LIMIT,
  WIDGET_KINDS,
  WIDGET_KIND_LABELS,
  WIDGET_MAX_LIMIT,
  WIDGET_METRICS,
  WIDGET_METRIC_LABELS,
  WIDGET_SOURCES,
  WIDGET_SOURCE_LABELS,
  WIDGET_WIDTHS,
  dashboardTabs,
  widgetAsksQuestion,
  widgetIsFigure,
  type DashboardWidget,
  type DurationLeg,
  type DurationStat,
  type PersonalCard,
  type TimeBucket,
  type WidgetConfig,
  type WidgetKind,
  type WidgetSource,
  type WidgetWidth,
  type WoFilterSet,
} from '@theone/shared';
import { ApiRequestError, getWoFields, type WoFieldDescriptor } from '../../api/client';
import { sendableFilters } from '../../lib/woView';
import { Icon } from '../Icon';
import { useWoCatalogue } from '../wo/fieldEdit';
import { FilterMenu } from '../wo/list/FilterMenu';

/** 0073 · one end of a span: a moment a field changed (work orders, with an
    optional "to this value"), or a date field's own value. */
function LegRow({
  leg,
  onChange,
  fields,
  source,
  dateOptions,
}: {
  leg: DurationLeg;
  onChange: (l: DurationLeg) => void;
  fields: WoFieldDescriptor[];
  source: WidgetSource;
  dateOptions: { key: string; label: string }[];
}) {
  const wo = source === 'work_orders';
  const chosen = wo ? fields.find((f) => f.key === leg.field) : undefined;
  const listId = `leg-values-${leg.field.replace(/[^a-z0-9]/gi, '-')}`;
  return (
    <div className="dash-leg-row">
      {wo && (
        <select
          className="fld is-kind"
          aria-label="Kind of moment"
          value={leg.kind}
          onChange={(e) => onChange({ kind: e.target.value as DurationLeg['kind'], field: '' })}
        >
          <option value="event">When a field changes</option>
          <option value="date">A date field’s value</option>
        </select>
      )}
      <select
        className="fld"
        aria-label="Field"
        value={leg.field}
        onChange={(e) => onChange({ ...leg, field: e.target.value, value: undefined })}
      >
        <option value="">Pick a field…</option>
        {(leg.kind === 'event' && wo ? fields.map((f) => ({ key: f.key, label: f.label })) : dateOptions).map((f) => (
          <option key={f.key} value={f.key}>{f.label}</option>
        ))}
      </select>
      {wo && leg.kind === 'event' && (
        <>
          <span className="dash-leg-word">becomes</span>
          <input
            className="fld"
            type="text"
            aria-label="Value (empty = any change)"
            placeholder="any change"
            list={chosen?.options && chosen.options.length > 0 ? listId : undefined}
            value={leg.value ?? ''}
            onChange={(e) => onChange({ ...leg, value: e.target.value })}
          />
          {chosen?.options && chosen.options.length > 0 && (
            <datalist id={listId}>
              {chosen.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </datalist>
          )}
        </>
      )}
    </div>
  );
}

/** Build or edit one card. Every choice is a plain control: what to measure,
    how to cut it, and how to draw it. */
export function CardDialog({
  widgets,
  defaultTab,
  widget,
  saveHint,
  onClose,
  save,
}: {
  /** 0068 · the dashboard's cards, for the tab and group names already in use. */
  widgets: DashboardWidget[];
  defaultTab: string | null;
  widget: DashboardWidget | null;
  /** Who the change is for: everyone who opens this board, or just this person. */
  saveHint: string;
  onClose: () => void;
  /** The board decides where the card goes; it closes the dialog once saved. */
  save: (card: PersonalCard) => Promise<unknown>;
}) {
  const fieldsQuery = useQuery({ queryKey: ['wo-fields'], queryFn: getWoFields, staleTime: 5 * 60 * 1000 });
  const catalogue = useWoCatalogue();
  const fields = useMemo(() => [...catalogue.values()], [catalogue]);
  // Only a number can be totalled or averaged; offering a text field here
  // would produce a card that can only ever say $0.
  const numericFields = useMemo(
    () => fields.filter((f) => f.type === 'money' || f.type === 'number'),
    [fields],
  );
  const groupFields = useMemo(
    () => fields.filter((f) => f.type !== 'number' && f.type !== 'money'),
    [fields],
  );
  // Only a date can be a timeline.
  const dateFields = useMemo(
    () => fields.filter((f) => f.type === 'date' || f.type === 'datetime'),
    [fields],
  );

  const [label, setLabel] = useState(widget?.label ?? '');
  const [kind, setKind] = useState<WidgetKind>(widget?.kind ?? 'number');
  const [source, setSource] = useState<WidgetSource>(widget?.config.source ?? 'work_orders');
  const [metric, setMetric] = useState(widget?.config.metric ?? 'count');
  const [valueField, setValueField] = useState(widget?.config.value_field ?? '');
  const [groupField, setGroupField] = useState(widget?.config.group_field ?? '');
  const [timeField, setTimeField] = useState(widget?.config.time_field ?? 'date_received');
  const [bucket, setBucket] = useState<TimeBucket>(widget?.config.bucket ?? 'month');
  const [filters, setFilters] = useState<WoFilterSet>(widget?.config.filters ?? { match: 'all', rules: [] });
  // Stacked columns: along a date (the usual), or one column per value.
  const [along, setAlong] = useState<'date' | 'field'>(widget?.config.time_field || !widget ? 'date' : 'field');
  const [stackField, setStackField] = useState(widget?.config.stack_field ?? '');
  const [average, setAverage] = useState(widget ? Boolean(widget.config.average_line) : true);
  const [stackAll, setStackAll] = useState(Boolean(widget?.config.stack_all));
  const [limit, setLimit] = useState(widget?.config.limit ? String(widget.config.limit) : '');
  const [statuses, setStatuses] = useState<string[]>(widget?.config.source_status ?? []);
  const [overdue, setOverdue] = useState(Boolean(widget?.config.source_overdue));
  const [target, setTarget] = useState(widget?.config.target ? String(widget.config.target) : '');
  const [refresh, setRefresh] = useState(String(widget?.config.refresh_seconds ?? LIVE_DEFAULT_SECONDS));
  const [text, setText] = useState(widget?.config.text ?? '');
  const [url, setUrl] = useState(widget?.config.url ?? '');
  const [buttonLabel, setButtonLabel] = useState(widget?.config.button_label ?? '');
  const [width, setWidth] = useState<WidgetWidth>(widget?.width ?? 'half');
  // 0073 · the two ends of a "time between" span, and how the spans reduce.
  const [fromLeg, setFromLeg] = useState<DurationLeg>(widget?.config.from ?? { kind: 'event', field: '' });
  const [toLeg, setToLeg] = useState<DurationLeg>(widget?.config.to ?? { kind: 'event', field: '' });
  const [stat, setStat] = useState<DurationStat>(widget?.config.stat ?? 'avg');
  // 0068 · where the card sits: a new card starts on the tab being looked at.
  const [tab, setTab] = useState(widget ? (widget.config.tab ?? '') : defaultTab && defaultTab !== DASH_DEFAULT_TAB ? defaultTab : '');
  const [section, setSection] = useState(widget?.config.section ?? '');
  const [error, setError] = useState<string | null>(null);

  const asks = widgetAsksQuestion(kind);
  const figure = widgetIsFigure(kind);
  const otherSource = source !== 'work_orders';
  const sourceFields = otherSource ? SOURCE_FIELDS[source] : [];

  const stacked = kind === 'stacked';
  const overTime = kind === 'line' || (stacked && along === 'date');
  const spanning = metric === 'duration';
  const legReady = (l: DurationLeg) => l.field.trim() !== '';
  const cleanLeg = (l: DurationLeg): DurationLeg =>
    l.kind === 'event' && l.value && l.value.trim() !== '' ? { kind: 'event', field: l.field, value: l.value.trim() } : { kind: l.kind, field: l.field };

  const config: WidgetConfig = asks
    ? {
        metric,
        ...(metric === 'sum' || metric === 'avg' ? { value_field: valueField } : {}),
        ...(spanning ? { from: cleanLeg(fromLeg), to: cleanLeg(toLeg), stat } : {}),
        // A span's line runs along when the span ended; there is no date to pick.
        ...(overTime ? { time_field: spanning ? SPAN_END_FIELD : timeField, bucket } : {}),
        ...(figure || overTime ? {} : { group_field: groupField }),
        ...(stacked ? { stack_field: stackField, average_line: average, ...(stackAll ? { stack_all: true } : {}) } : {}),
        ...(!figure && Number(limit) >= 1 ? { limit: Math.min(WIDGET_MAX_LIMIT, Math.round(Number(limit))) } : {}),
        ...(otherSource
          ? {
              source,
              ...(statuses.length > 0 ? { source_status: statuses } : {}),
              ...(overdue ? { source_overdue: true } : {}),
            }
          : sendableFilters(filters)
            ? { filters: sendableFilters(filters) }
            : {}),
        ...(kind === 'gauge' && Number(target) > 0 ? { target: Number(target) } : {}),
        ...(kind === 'live' ? { refresh_seconds: Math.max(5, Number(refresh) || LIVE_DEFAULT_SECONDS) } : {}),
      }
    : {
        metric: 'count',
        ...(kind === 'narrative' ? { text } : {}),
        ...(kind === 'image' || kind === 'link' ? { url } : {}),
        ...(kind === 'link' ? { button_label: buttonLabel } : {}),
      };

  const placed: WidgetConfig = { ...config, ...(tab.trim() ? { tab: tab.trim() } : {}), ...(section.trim() ? { section: section.trim() } : {}) };

  const missing =
    label.trim() === ''
      ? 'a name'
      : kind === 'narrative' && text.trim() === ''
        ? 'some text'
        : (kind === 'image' || kind === 'link') && url.trim() === ''
          ? 'a URL'
          : asks && (metric === 'sum' || metric === 'avg') && !valueField
            ? 'a field to total'
            : asks && spanning && (!legReady(fromLeg) || !legReady(toLeg))
              ? 'both ends of the span'
            : asks && overTime && !spanning && !timeField
              ? 'a date to run along'
              : asks && !figure && !overTime && !groupField
                ? 'a field to group by'
                : stacked && !stackField
                  ? 'a field to split the columns by'
                  : null;

  const saving = useMutation({
    mutationFn: () => save({ kind, label: label.trim(), config: placed, width }),
    onError: (err: unknown) =>
      setError(err instanceof ApiRequestError ? err.message : 'The card did not save'),
  });

  // Switching source clears field picks that belong to the other vocabulary.
  const pickSource = (next: WidgetSource) => {
    setSource(next);
    setValueField('');
    setGroupField('');
    setTimeField(next === 'work_orders' ? 'date_received' : 'created_at');
    setStatuses([]);
    setOverdue(false);
    // Only work orders keep a change history; another source spans two dates.
    const blank: DurationLeg = { kind: next === 'work_orders' ? 'event' : 'date', field: '' };
    setFromLeg(blank);
    setToLeg(blank);
  };

  const fieldOptions = (type: 'number' | 'text' | 'date') =>
    otherSource
      ? sourceFields.filter((f) => f.type === type).map((f) => ({ key: f.key, label: f.label }))
      : (type === 'number' ? numericFields : type === 'date' ? dateFields : groupFields).map((f) => ({
          key: f.key,
          label: f.label,
        }));

  return (
    <div className="modal-scrim" onClick={onClose} role="presentation">
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={widget ? 'Edit card' : 'Add card'}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>{widget ? 'Edit card' : 'Add card'}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="intake-grid">
            <div className="field intake-wide">
              <label className="lbl" htmlFor="w-label">What is this card called?</label>
              <input id="w-label" className="fld" value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>

            {/* 0068 · the tab and the group. Empty tab on every card = no tabs at all. */}
            <div className="field">
              <label className="lbl" htmlFor="w-tab">Tab (empty = none)</label>
              <input id="w-tab" className="fld" list="w-tabs" value={tab} maxLength={40} onChange={(e) => setTab(e.target.value)} />
              <datalist id="w-tabs">{dashboardTabs(widgets).map((t) => <option key={t} value={t} />)}</datalist>
            </div>
            <div className="field">
              <label className="lbl" htmlFor="w-section">Group heading (empty = none)</label>
              <input id="w-section" className="fld" list="w-sections" value={section} maxLength={60} onChange={(e) => setSection(e.target.value)} />
              <datalist id="w-sections">{[...new Set(widgets.map((w) => w.config.section).filter((s): s is string => Boolean(s)))].map((s) => <option key={s} value={s} />)}</datalist>
            </div>

            <div className="field">
              <label className="lbl" htmlFor="w-kind">How should it look?</label>
              <select id="w-kind" className="fld" value={kind} onChange={(e) => {
                const next = e.target.value as WidgetKind;
                // Stacked columns count or total work orders, nothing else.
                if (next === 'stacked' && otherSource) pickSource('work_orders');
                if (next === 'stacked' && metric !== 'count' && metric !== 'sum') setMetric('count');
                setKind(next);
              }}>
                {WIDGET_KINDS.map((k) => (
                  <option key={k} value={k}>{WIDGET_KIND_LABELS[k]}</option>
                ))}
              </select>
            </div>

            {asks && !stacked && (
              <div className="field">
                <label className="lbl" htmlFor="w-source">Asked of</label>
                <select id="w-source" className="fld" value={source} onChange={(e) => pickSource(e.target.value as WidgetSource)}>
                  {WIDGET_SOURCES.map((s) => (
                    <option key={s} value={s}>{WIDGET_SOURCE_LABELS[s]}</option>
                  ))}
                </select>
              </div>
            )}

            {asks && (
              <div className="field">
                <label className="lbl" htmlFor="w-metric">What does it measure?</label>
                <select
                  id="w-metric"
                  className="fld"
                  value={metric}
                  onChange={(e) => setMetric(e.target.value as typeof metric)}
                >
                  {WIDGET_METRICS.filter((m) => !stacked || m === 'count' || m === 'sum').map((m) => (
                    <option key={m} value={m}>
                      {m === 'count' ? `How many ${WIDGET_SOURCE_LABELS[source].toLowerCase()}` : WIDGET_METRIC_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {asks && spanning && (
              <div className="field intake-wide">
                <span className="lbl">Between which two moments?</span>
                <div className="dash-leg">
                  <span className="dash-leg-name">From</span>
                  <LegRow leg={fromLeg} onChange={setFromLeg} fields={fields} source={source} dateOptions={fieldOptions('date')} />
                  <span className="dash-leg-name">To</span>
                  <LegRow leg={toLeg} onChange={setToLeg} fields={fields} source={source} dateOptions={fieldOptions('date')} />
                </div>
                <p className="dash-leg-note">
                  {otherSource
                    ? 'Each record’s two dates, the later minus the earlier.'
                    : 'Per work order: the first time the “from” moment happens, to the first “to” moment after it. “When a field changes” reads the audit trail, so it works for status, Assignee, Tech Name, check-in and anything else the app writes; leave the value empty to mean any change. Work orders that never reached the “to” moment are left out, not counted as zero.'}
                </p>
              </div>
            )}

            {asks && spanning && (
              <div className="field">
                <label className="lbl" htmlFor="w-stat">Reduced to</label>
                <select id="w-stat" className="fld" value={stat} onChange={(e) => setStat(e.target.value as DurationStat)}>
                  {DURATION_STATS.map((s) => (
                    <option key={s} value={s}>{DURATION_STAT_LABELS[s]}</option>
                  ))}
                </select>
              </div>
            )}

            {asks && (metric === 'sum' || metric === 'avg') && (
              <div className="field">
                <label className="lbl" htmlFor="w-value">Which number?</label>
                <select id="w-value" className="fld" value={valueField} onChange={(e) => setValueField(e.target.value)}>
                  <option value="">Pick a field</option>
                  {fieldOptions('number').map((f) => (
                    <option key={f.key} value={f.key}>{f.label}</option>
                  ))}
                </select>
              </div>
            )}

            {stacked && (
              <div className="field">
                <label className="lbl" htmlFor="w-along">One column for each</label>
                <select id="w-along" className="fld" value={along} onChange={(e) => setAlong(e.target.value as 'date' | 'field')}>
                  <option value="date">Day, week or month</option>
                  <option value="field">Value of a field</option>
                </select>
              </div>
            )}

            {asks && overTime && (
              <>
                {!spanning && (
                  <div className="field">
                    <label className="lbl" htmlFor="w-time">Along which date?</label>
                    <select id="w-time" className="fld" value={timeField} onChange={(e) => setTimeField(e.target.value)}>
                      <option value="">Pick a date field</option>
                      {fieldOptions('date').map((f) => (
                        <option key={f.key} value={f.key}>{f.label}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="field">
                  <label className="lbl" htmlFor="w-bucket">{spanning ? 'By when the span ended, per' : 'Grouped'}</label>
                  <select
                    id="w-bucket"
                    className="fld"
                    value={bucket}
                    onChange={(e) => setBucket(e.target.value as TimeBucket)}
                  >
                    {TIME_BUCKETS.map((b) => (
                      <option key={b} value={b}>{TIME_BUCKET_LABELS[b]}</option>
                    ))}
                  </select>
                </div>
              </>
            )}

            {asks && !figure && !overTime && (
              <div className="field">
                <label className="lbl" htmlFor="w-group">Cut it by</label>
                <select id="w-group" className="fld" value={groupField} onChange={(e) => setGroupField(e.target.value)}>
                  <option value="">Pick a field</option>
                  {fieldOptions('text').map((f) => (
                    <option key={f.key} value={f.key}>{f.label}</option>
                  ))}
                </select>
              </div>
            )}

            {stacked && (
              <div className="field">
                <label className="lbl" htmlFor="w-stack">Split each column by</label>
                <select id="w-stack" className="fld" value={stackField} onChange={(e) => setStackField(e.target.value)}>
                  <option value="">Pick a field</option>
                  {fieldOptions('text').map((f) => (
                    <option key={f.key} value={f.key}>{f.label}</option>
                  ))}
                </select>
              </div>
            )}

            {asks && !figure && (
              <div className="field">
                <label className="lbl" htmlFor="w-limit">How many to show</label>
                <input id="w-limit" className="fld" inputMode="numeric" placeholder={String(overTime ? LINE_DEFAULT_LIMIT : WIDGET_DEFAULT_LIMIT)} value={limit} onChange={(e) => setLimit(e.target.value.replace(/\D/g, ''))} />
              </div>
            )}

            {stacked && (
              <label className="ck">
                <input type="checkbox" checked={average} onChange={(e) => setAverage(e.target.checked)} />
                <span>Show the average</span>
              </label>
            )}

            {stacked && (
              <label className="ck">
                <input type="checkbox" checked={stackAll} onChange={(e) => setStackAll(e.target.checked)} />
                <span>Name every value (up to 24), in a taller chart</span>
              </label>
            )}

            {asks && !otherSource && (
              <div className="field intake-wide">
                <span className="lbl">Which work orders?</span>
                <div className="dash-card-filter">
                  {fieldsQuery.data && (
                    <FilterMenu fields={fieldsQuery.data.fields} opsByType={fieldsQuery.data.ops_by_type} value={filters} onChange={setFilters} />
                  )}
                  <span className="card-meta">
                    {filters.rules.length === 0
                      ? 'Every work order you can see'
                      : `${filters.rules.length} filter${filters.rules.length === 1 ? '' : 's'}`}
                  </span>
                </div>
              </div>
            )}

            {asks && otherSource && (
              <div className="field intake-wide">
                <span className="lbl">Only these statuses (none = all)</span>
                <div className="dash-status-picks">
                  {SOURCE_STATUSES[source].map((s) => (
                    <label key={s} className="ck">
                      <input
                        type="checkbox"
                        checked={statuses.includes(s)}
                        onChange={(e) =>
                          setStatuses(e.target.checked ? [...statuses, s] : statuses.filter((x) => x !== s))
                        }
                      />
                      <span>{s.replace(/_/g, ' ')}</span>
                    </label>
                  ))}
                  {source !== 'payments' && (
                    <label className="ck">
                      <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} />
                      <span>past due only</span>
                    </label>
                  )}
                </div>
              </div>
            )}

            {kind === 'gauge' && (
              <div className="field">
                <label className="lbl" htmlFor="w-target">Read against (target)</label>
                <input
                  id="w-target"
                  className="fld"
                  inputMode="decimal"
                  placeholder="Largest figure on the board"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                />
              </div>
            )}

            {kind === 'live' && (
              <div className="field">
                <label className="lbl" htmlFor="w-refresh">Re-read every (seconds)</label>
                <input
                  id="w-refresh"
                  className="fld"
                  inputMode="numeric"
                  value={refresh}
                  onChange={(e) => setRefresh(e.target.value)}
                />
              </div>
            )}

            {kind === 'narrative' && (
              <div className="field intake-wide">
                <label className="lbl" htmlFor="w-text">The text</label>
                <textarea id="w-text" className="fld" rows={5} value={text} onChange={(e) => setText(e.target.value)} />
              </div>
            )}

            {(kind === 'image' || kind === 'link') && (
              <div className="field intake-wide">
                <label className="lbl" htmlFor="w-url">{kind === 'image' ? 'Picture URL' : 'Where the button goes'}</label>
                <input
                  id="w-url"
                  className="fld"
                  placeholder={kind === 'image' ? 'Link to the image' : 'A page in OBI or a web link'}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>
            )}

            {kind === 'link' && (
              <div className="field">
                <label className="lbl" htmlFor="w-btn">Button reads</label>
                <input id="w-btn" className="fld" placeholder="Open the list" value={buttonLabel} onChange={(e) => setButtonLabel(e.target.value)} />
              </div>
            )}

            <div className="field">
              <label className="lbl" htmlFor="w-width">How wide?</label>
              <select id="w-width" className="fld" value={width} onChange={(e) => setWidth(e.target.value as WidgetWidth)}>
                {WIDGET_WIDTHS.map((w) => (
                  <option key={w} value={w}>{w === 'quarter' ? 'A quarter' : w === 'half' ? 'Half' : 'Full width'}</option>
                ))}
              </select>
            </div>
          </div>

          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          <span className="card-meta">{missing ? `Still needs ${missing}` : saveHint}</span>
          <button type="button" className="btn-sm is-ghost" onClick={onClose}>Cancel</button>
          <button
            type="button"
            className="btn-sm is-primary"
            disabled={Boolean(missing) || saving.isPending}
            onClick={() => saving.mutate()}
          >
            {saving.isPending ? 'Saving…' : widget ? 'Save card' : 'Add card'}
          </button>
        </div>
      </div>
    </div>
  );
}
