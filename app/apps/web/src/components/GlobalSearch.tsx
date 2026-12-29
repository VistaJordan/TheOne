/* S5 — the topbar's one search field, centred in the bar and pointed at the
   whole product rather than at whatever list happens to be on screen.

   It is a command palette, not a filter: typing looks in four places at once —
   the app's own destinations (Dashboard, Quotes, every Admin section), work
   orders (server-side, the same ILIKE the list page uses), quotes, and — for a
   super admin — people. Picking a result NAVIGATES. The Work Orders list keeps
   its own filter box in its toolbar, because narrowing a table in place is a
   different job from finding a thing anywhere. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  listAdminUsers,
  listApprovals,
  listPayments,
  listQuotes,
  listQuotesForInbox,
  listWorkOrders,
} from '../api/client';
import { APPROVAL_TASK_LABEL, approvalSectionPermKey, resolveWoReadAll } from '@theone/shared';
import { useAfterHours } from './AfterHoursToggle';
import { usd } from '../lib/quoteTotals';
import { useAuth } from '../auth/AuthProvider';
import { useDebounced } from '../hooks/useDebounced';
import { ADMIN_SECTIONS } from '../lib/adminSections';
import { FIELD } from '../lib/fields';
import { useLinkNav } from '../lib/linkNav';
import type { Clickish } from '../lib/linkNav';
import { Icon } from './Icon';
import type { IconName } from './Icon';
import { EmergencyBadge } from './EmergencyBadge';
import { EscalatedBadge } from './EscalatedBadge';

type Group = 'Pages' | 'Work orders' | 'Approvals' | 'Quotes' | 'People';

interface Hit {
  key: string;
  group: Group;
  icon: IconName;
  label: string;
  /** Right-hand context line — client, status, role. */
  meta?: string;
  /** Rule 2.5.1: the work order behind the hit is flagged Emergency. */
  emergency?: boolean;
  /** Rules 7.3.x: the work order behind the hit is flagged Escalated. */
  escalated?: boolean;
  to: string;
}

interface Destination {
  label: string;
  icon: IconName;
  to: string;
  /** Words that should find this page but do not appear in its label. */
  keywords: string;
  /** Super-admin-only destinations stay out of everyone else's results. */
  admin?: boolean;
}

/** Every place the app can actually take you. Mirrors the sidebar (AppShell's
    NAV) plus the Admin sections, so "dashboard", "trash" or "custom fields"
    are all typeable. Inert nav items are deliberately absent — offering a
    destination that goes nowhere is worse than not offering it. */
const DESTINATIONS: Destination[] = [
  {
    label: 'Dashboard',
    icon: 'grid',
    to: '/dashboard',
    keywords: 'home kpis overview pipeline summary',
  },
  { label: 'Work Orders', icon: 'clipboard', to: '/', keywords: 'wo tasks jobs list' },
  { label: 'Quotes', icon: 'file', to: '/quotes', keywords: 'estimates bids proposals' },
  ...ADMIN_SECTIONS.map((sec) => ({
    label: `Admin · ${sec.label}`,
    icon: sec.icon,
    to: sec.to,
    keywords: `admin ${sec.label} settings console studio`,
    admin: true,
  })),
];

const MAX_PER_GROUP = 5;
const ASSIGNEE_COLUMN = `fields.${FIELD.assignee}`;
const GROUP_ORDER: Group[] = ['Pages', 'Work orders', 'Approvals', 'Quotes', 'People'];

/** Elise, 2026-12-18 · an Approvals hit opens the inbox with its Work order
    box filled; the page matches our WO # and the client's alike. */
const approvalsLink = (wo: string) => `/approvals?q=${encodeURIComponent(wo)}`;

// Cmd/Ctrl+K still opens the search (listener below); the on-screen hint was
// removed from the bar at Elise's request (2026-09-09).

function techFound(t: { name: string | null; phone: string | null } | null | undefined): string | null {
  const who = [t?.name?.trim(), t?.phone?.trim()].filter(Boolean).join(' ');
  return who ? `Tech: ${who}` : null;
}

function matches(q: string, ...fields: (string | null | undefined)[]): boolean {
  return fields.some((f) => !!f && f.toLowerCase().includes(q));
}

export function GlobalSearch() {
  const { go: openLink } = useLinkNav();
  // The acting principal: viewing as a dispatcher hides the admin pages here too.
  const { actingAs, can } = useAuth();
  const isAdmin = !!actingAs?.is_super_admin;
  // 0072 · each network-backed group is asked only of someone who may open
  // it; a role without work orders (sales) otherwise searches into 403s.
  const canWo = can('work_orders', 'view');
  const canQuotes = can('quotes', 'view');
  // Elise, 2026-12-18 · the Approvals group reads what the inbox reads, for
  // whoever has the inbox, and each section only with its own grant.
  const afterHours = useAfterHours();
  const canApprovals = can('approvals', 'view');
  const canApprovalQuotes = canApprovals && canQuotes && can(approvalSectionPermKey('quotes'), 'view');
  const canApprovalPayments =
    canApprovals && can('payments', 'view') && can(approvalSectionPermKey('payments'), 'view');

  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const term = q.trim();
  // The pages list is local, so it answers on the first keystroke; only the
  // three network-backed groups wait for the typing to settle.
  const debounced = useDebounced(term, 200).toLowerCase();
  const remote = debounced.length >= 2;

  const woQuery = useQuery({
    queryKey: ['search', 'work-orders', debounced],
    queryFn: () => listWorkOrders({ search: debounced, limit: MAX_PER_GROUP, columns: [ASSIGNEE_COLUMN] }),
    enabled: open && remote && canWo,
  });
  // 0279 · jobs that are not theirs, for a role with the tick; theirs lead.
  const searchesAll = canWo && !afterHours && resolveWoReadAll(actingAs?.perms, actingAs?.is_super_admin).search;
  const woAllQuery = useQuery({
    queryKey: ['search', 'work-orders-all', debounced],
    queryFn: () => listWorkOrders({ search: debounced, limit: MAX_PER_GROUP * 2, columns: [ASSIGNEE_COLUMN], all: 'search' }),
    enabled: open && remote && searchesAll,
  });
  // Quotes and people are small, bounded lists with no search parameter of
  // their own — fetch once, keep them warm, and match in the browser.
  const quotesQuery = useQuery({
    queryKey: ['quotes'],
    queryFn: listQuotes,
    enabled: open && remote && canQuotes,
    retry: 0,
    staleTime: 60_000,
  });
  // Same query keys as the Approvals page, so each warms the other.
  const approvalsQuery = useQuery({
    queryKey: ['approvals', afterHours ? 'all' : 'mine'],
    queryFn: listApprovals,
    enabled: open && remote && canApprovals,
    retry: 0,
    staleTime: 60_000,
  });
  const inboxQuotesQuery = useQuery({
    queryKey: ['quotes', 'inbox', afterHours ? 'all' : 'mine'],
    queryFn: () => listQuotesForInbox(afterHours),
    enabled: open && remote && canApprovalQuotes,
    retry: 0,
    staleTime: 60_000,
  });
  const inboxPaymentsQuery = useQuery({
    queryKey: ['payments', 'inbox', afterHours ? 'all' : 'mine'],
    queryFn: () => listPayments({ status: 'requested', page_size: 500, ...(afterHours ? {} : { assigned: '1' as const }) }),
    enabled: open && remote && canApprovalPayments,
    retry: 0,
    staleTime: 60_000,
  });
  const usersQuery = useQuery({
    queryKey: ['admin', 'users'],
    queryFn: listAdminUsers,
    enabled: open && remote && isAdmin,
    retry: 0,
    staleTime: 60_000,
  });

  const hits = useMemo<Hit[]>(() => {
    const needle = term.toLowerCase();
    if (!needle) return [];

    const pages: Hit[] = DESTINATIONS.filter(
      (d) => (isAdmin || !d.admin) && matches(needle, d.label, d.keywords),
    )
      .slice(0, MAX_PER_GROUP)
      .map((d) => ({
        key: `page:${d.to}`,
        group: 'Pages' as const,
        icon: d.icon,
        label: d.label,
        to: d.to,
      }));

    const own = woQuery.data?.items ?? [];
    const ownIds = new Set(own.map((w) => w.id));
    // Theirs first, but always room for a match that is not.
    const others = searchesAll && woQuery.data ? (woAllQuery.data?.items ?? []).filter((w) => !ownIds.has(w.id)) : [];
    const ownShown = own.slice(0, Math.max(MAX_PER_GROUP - others.length, others.length ? 3 : MAX_PER_GROUP));
    const workOrders: Hit[] = [...ownShown, ...others].slice(0, MAX_PER_GROUP).map((w) => ({
      key: `wo:${w.id}`,
      group: 'Work orders' as const,
      icon: 'clipboard' as const,
      // 2026-12-03 (Elise) · the WO # the lists show (the client's), then who
      // has it, the client and the status; our reference number only without one.
      label: w.ext_name?.trim() || w.wo_number,
      // 2026-12-27 · found by its technician (any visit): the name and phone lead.
      meta: [techFound(w.tech_match), w.custom?.[ASSIGNEE_COLUMN], w.client, w.status?.name, ownIds.has(w.id) ? null : 'View only'].filter(Boolean).join(' · ') || undefined,
      emergency: w.emergency,
      escalated: w.escalated,
      to: `/work-orders/${encodeURIComponent(w.wo_number)}`,
    }));

    const quotes: Hit[] = (quotesQuery.data?.items ?? [])
      .filter((qt) => matches(needle, qt.wo_number, qt.wo_ext_name, qt.title, qt.client, qt.status))
      .slice(0, MAX_PER_GROUP)
      .map((qt) => ({
        key: `quote:${qt.id}`,
        group: 'Quotes' as const,
        icon: 'file' as const,
        label: `Quote · ${qt.wo_ext_name?.trim() || qt.wo_number}${qt.title ? ` — ${qt.title}` : ''}`,
        meta: [qt.client, qt.status].filter(Boolean).join(' · ') || undefined,
        emergency: qt.wo_emergency,
        escalated: qt.wo_escalated,
        to: `/work-orders/${encodeURIComponent(qt.wo_number)}/quote`,
      }));

    // What waits in Approvals: open tasks (not new work orders, which are
    // Incoming's), quotes waiting for a manager, payment requests.
    const approvals: Hit[] = [
      ...(approvalsQuery.data?.items ?? [])
        .filter((t) => t.status === 'open' && t.type !== 'wo_acceptance')
        .filter((t) => matches(needle, t.wo_number, t.wo_ext_name, t.wo_title, t.client, t.title))
        .map((t) => {
          const wo = t.wo_ext_name?.trim() || t.wo_number;
          return {
            key: `approval:${t.id}`,
            group: 'Approvals' as const,
            icon: 'check' as const,
            label: `${APPROVAL_TASK_LABEL[t.type] ?? 'Approval'} · ${wo}`,
            meta: [t.client, t.title].filter(Boolean).join(' · ') || undefined,
            emergency: t.wo_emergency,
            escalated: t.wo_escalated,
            to: approvalsLink(wo),
          };
        }),
      ...(inboxQuotesQuery.data?.items ?? [])
        .filter((qt) => qt.status === 'pending_approval' || qt.status === 'pending_correction')
        .filter((qt) => matches(needle, qt.wo_number, qt.wo_ext_name, qt.title, qt.client))
        .map((qt) => {
          const wo = qt.wo_ext_name?.trim() || qt.wo_number;
          return {
            key: `approval-quote:${qt.id}`,
            group: 'Approvals' as const,
            icon: 'check' as const,
            label: `Quote · ${wo}`,
            meta: [qt.client, usd(qt.grand_total)].filter(Boolean).join(' · ') || undefined,
            emergency: qt.wo_emergency,
            escalated: qt.wo_escalated,
            to: approvalsLink(wo),
          };
        }),
      ...(inboxPaymentsQuery.data?.items ?? [])
        .filter((p) => matches(needle, p.wo_number, p.title, p.client))
        .map((p) => ({
          key: `approval-payment:${p.id}`,
          group: 'Approvals' as const,
          icon: 'check' as const,
          label: `Payment · ${p.wo_number}`,
          meta: [p.client, usd(p.amount)].filter(Boolean).join(' · ') || undefined,
          emergency: p.wo_emergency,
          escalated: p.wo_escalated,
          to: approvalsLink(p.wo_number),
        })),
    ].slice(0, MAX_PER_GROUP);

    const people: Hit[] = (usersQuery.data?.items ?? [])
      .filter((u) => matches(needle, u.name, u.email, u.role_label))
      .slice(0, MAX_PER_GROUP)
      .map((u) => ({
        key: `user:${u.id}`,
        group: 'People' as const,
        icon: 'user' as const,
        label: u.name,
        meta: [u.role_label, u.email].filter(Boolean).join(' · ') || undefined,
        to: '/admin/users',
      }));

    return [...pages, ...workOrders, ...approvals, ...quotes, ...people];
  }, [
    term,
    isAdmin,
    woQuery.data,
    woAllQuery.data,
    searchesAll,
    quotesQuery.data,
    usersQuery.data,
    approvalsQuery.data,
    inboxQuotesQuery.data,
    inboxPaymentsQuery.data,
  ]);

  // A changed result set invalidates whatever row was highlighted.
  useEffect(() => setActive(0), [hits.length, term]);

  // Cmd/Ctrl+K from anywhere. The listener sits on the document because the
  // point of the field is that you never have to reach for it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setOpen(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  // A middle-click or Ctrl / Cmd-click (or Ctrl / Cmd-Enter) opens the hit
  // in a new tab (lib/linkNav.ts).
  const go = (hit: Hit, e?: Clickish) => {
    setOpen(false);
    setQ('');
    inputRef.current?.blur();
    openLink(hit.to, e);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!hits.length) return;
      e.preventDefault();
      setOpen(true);
      setActive((i) =>
        e.key === 'ArrowDown' ? (i + 1) % hits.length : (i - 1 + hits.length) % hits.length,
      );
      return;
    }
    if (e.key === 'Enter' && hits[active]) {
      e.preventDefault();
      go(hits[active], e);
    }
  };

  const loading =
    remote &&
    (woQuery.isFetching ||
      woAllQuery.isFetching ||
      quotesQuery.isFetching ||
      usersQuery.isFetching ||
      approvalsQuery.isFetching ||
      inboxQuotesQuery.isFetching ||
      inboxPaymentsQuery.isFetching);
  const showPanel = open && term.length > 0;
  // Rows are rendered grouped but numbered flat, so ↑/↓ walks the whole list.
  let rendered = -1;

  return (
    <div className="topbar-search" ref={rootRef}>
      <div className="topbar-search-field">
        <span className="topbar-search-icon" aria-hidden="true">
          <Icon name="search" size={14} />
        </span>
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={showPanel}
          aria-controls="global-search-results"
          aria-autocomplete="list"
          autoComplete="off"
          placeholder="Search work orders, technicians, quotes, pages…"
          aria-label="Search everything"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        {q ? (
          <button
            type="button"
            className="topbar-search-clear"
            aria-label="Clear search"
            onClick={() => {
              setQ('');
              inputRef.current?.focus();
            }}
          >
            <Icon name="x" size={12} />
          </button>
        ) : null}
      </div>

      {showPanel && (
        <div
          className="gs-panel"
          id="global-search-results"
          role="listbox"
          aria-label="Search results"
        >
          {hits.length === 0 ? (
            <p className="gs-empty">{loading ? 'Searching…' : `Nothing matches “${term}”`}</p>
          ) : (
            GROUP_ORDER.map((group) => {
              const rows = hits.filter((h) => h.group === group);
              if (!rows.length) return null;
              return (
                <div className="gs-group" key={group}>
                  <p className="gs-group-head">{group}</p>
                  {rows.map((hit) => {
                    rendered += 1;
                    const i = rendered;
                    return (
                      <button
                        type="button"
                        role="option"
                        aria-selected={i === active}
                        key={hit.key}
                        className={`gs-hit${i === active ? ' is-active' : ''}${hit.group === 'Work orders' ? ' is-wo' : ''}`}
                        onMouseEnter={() => setActive(i)}
                        onClick={(e) => go(hit, e)}
                        onAuxClick={(e) => {
                          if (e.button !== 1) return;
                          e.preventDefault();
                          go(hit, e);
                        }}
                        onMouseDown={(e) => {
                          if (e.button === 1) e.preventDefault();
                        }}
                      >
                        <span className="gs-hit-icon" aria-hidden="true">
                          <Icon name={hit.icon} size={14} />
                        </span>
                        <span className="gs-hit-label">{hit.label}</span>
                        {hit.emergency && <EmergencyBadge compact />}
                        {hit.escalated && <EscalatedBadge compact />}
                        {hit.meta && <span className="gs-hit-meta">{hit.meta}</span>}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
          {hits.length > 0 && loading && <p className="gs-foot">Still searching…</p>}
        </div>
      )}
    </div>
  );
}
