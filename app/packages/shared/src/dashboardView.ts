// A person's own view of a dashboard (Elise, 2026-12-04): the cards they hid,
// changed, added or moved, and the filters and period they left it on.
//
// It is a layer over the shared cards, never a copy of them: a card the team
// adds later still shows up, and "Reset my view" drops the layer. The layer is
// a per-account preference (user_pref `dashboard.view.<ref>`); the API merges it
// to know which cards to answer, the browser merges it to draw them, both here.
// It changes WHAT is asked, never which work orders may be counted.

import {
  DEFAULT_PERIOD,
  PERIOD_PRESETS,
  WIDGET_KINDS,
  WIDGET_WIDTHS,
  type DashboardPeriod,
  type DashboardWidget,
  type PageFilter,
  type WidgetConfig,
  type WidgetKind,
  type WidgetWidth,
} from './dashboards';

export interface PersonalCard {
  kind: WidgetKind;
  label: string;
  config: WidgetConfig;
  width: WidgetWidth;
}

export interface DashboardView {
  /** Shared cards taken off this person's view. */
  hidden: string[];
  /** Shared cards this person reads differently, by the card's id. */
  changed: Record<string, PersonalCard>;
  /** This person's own cards; ids start with PERSONAL_CARD_PREFIX. */
  added: (PersonalCard & { id: string })[];
  /** Card ids, in the order this person put them. */
  order: string[];
  filters: PageFilter[];
  period: DashboardPeriod;
  /** Cancelled work orders counted too (Elise, 2026-12-08). Off by default:
      every card leaves them out until the person removes that filter. */
  show_cancelled: boolean;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const PERSONAL_CARD_PREFIX = 'mine-';
/** Own cards on one board: the whole layer has to fit one preference. */
export const PERSONAL_CARDS_MAX = 40;

export const EMPTY_DASHBOARD_VIEW: DashboardView = {
  hidden: [],
  changed: {},
  added: [],
  order: [],
  filters: [],
  period: DEFAULT_PERIOD,
  show_cancelled: false,
};

export function dashboardViewPref(ref: string): string {
  return `dashboard.view.${ref.toLowerCase()}`;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function cardOf(raw: unknown, configOk: (c: unknown) => boolean): PersonalCard | null {
  if (!isObject(raw) || !isObject(raw.config) || !configOk(raw.config)) return null;
  const kind = raw.kind as WidgetKind;
  if (!WIDGET_KINDS.includes(kind) || typeof raw.label !== 'string') return null;
  const width = WIDGET_WIDTHS.includes(raw.width as WidgetWidth) ? (raw.width as WidgetWidth) : 'half';
  return { kind, label: raw.label, config: raw.config as unknown as WidgetConfig, width };
}

/** A stored view read defensively: a part that does not fit is dropped, so an
    older build's preference never takes a dashboard down. The API passes the
    route's own check of a card's question as `configOk`. */
export function normalizeDashboardView(raw: unknown, configOk: (c: unknown) => boolean = () => true): DashboardView {
  if (!isObject(raw)) return EMPTY_DASHBOARD_VIEW;
  const changed: DashboardView['changed'] = {};
  for (const [id, c] of Object.entries(isObject(raw.changed) ? raw.changed : {})) {
    const card = cardOf(c, configOk);
    if (card) changed[id] = card;
  }
  const added: DashboardView['added'] = [];
  for (const c of Array.isArray(raw.added) ? raw.added : []) {
    const card = cardOf(c, configOk);
    const id = isObject(c) ? c.id : null;
    if (card && typeof id === 'string' && id.startsWith(PERSONAL_CARD_PREFIX) && added.length < PERSONAL_CARDS_MAX) {
      added.push({ id, ...card });
    }
  }
  const period = isObject(raw.period) ? raw.period : {};
  return {
    hidden: strings(raw.hidden),
    changed,
    added,
    order: strings(raw.order),
    filters: (Array.isArray(raw.filters) ? raw.filters : []).filter(
      (f): f is PageFilter =>
        isObject(f) &&
        typeof f.field === 'string' &&
        (typeof f.value === 'string' || (Array.isArray(f.value) && f.value.every((v) => typeof v === 'string'))),
    ),
    period: (PERIOD_PRESETS as readonly unknown[]).includes(period.preset)
      ? {
          preset: period.preset as DashboardPeriod['preset'],
          offset: typeof period.offset === 'number' ? Math.min(0, Math.trunc(period.offset)) : 0,
          ...(period.preset === 'custom' && typeof period.from === 'string' && DAY_RE.test(period.from) ? { from: period.from } : {}),
          ...(period.preset === 'custom' && typeof period.to === 'string' && DAY_RE.test(period.to) ? { to: period.to } : {}),
        }
      : DEFAULT_PERIOD,
    show_cancelled: raw.show_cancelled === true,
  };
}

/** The cards this person sees: the shared ones as they left them, then their
    own. A card their order does not mention comes after the ones it does. */
export function applyDashboardView(dashboardId: string, widgets: DashboardWidget[], view: DashboardView): DashboardWidget[] {
  const hidden = new Set(view.hidden);
  const cards: DashboardWidget[] = widgets
    .filter((w) => !hidden.has(w.id))
    .map((w) => (view.changed[w.id] ? { ...w, ...view.changed[w.id] } : w));
  for (const c of view.added) cards.push({ ...c, dashboard_id: dashboardId, position: cards.length });
  const at = new Map(view.order.map((id, i) => [id, i]));
  const rank = (w: DashboardWidget) => at.get(w.id) ?? Number.MAX_SAFE_INTEGER;
  return cards.map((w, i) => ({ w, i })).sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i).map((x) => x.w);
}

/** Whether anything about the cards (not the filters) differs from the team's. */
export function dashboardViewChanged(view: DashboardView): boolean {
  return view.hidden.length > 0 || view.added.length > 0 || view.order.length > 0 || Object.keys(view.changed).length > 0;
}

/** `ids` with one moved to where another stands. */
export function moveCard(ids: string[], moved: string, to: string): string[] {
  const from = ids.indexOf(moved);
  const target = ids.indexOf(to);
  if (from < 0 || target < 0 || from === target) return ids;
  const out = ids.filter((id) => id !== moved);
  out.splice(target, 0, moved);
  return out;
}
