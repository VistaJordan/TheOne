import { QueryClientProvider } from '@tanstack/react-query';
import { AppDialogs } from './components/AppDialogs';
import { queryClient } from './lib/queryClient';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { Suspense, lazy, type ReactNode } from 'react';
import { ThemeProvider } from './theme/ThemeProvider';
import { CLIENT_REPORTS, clientReport, INTAKE_PERM_KEY, PAYMENTS_PAGE_PERM_KEY, PULSE_PERM_KEY, QUOTES_PAGE_PERM_KEY } from '@theone/shared';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import { AppShell, type NavKey } from './components/AppShell';
import { Icon } from './components/Icon';
import { SignInPage } from './pages/SignInPage';
import { AdminUsersPage, AdminRolesPage } from './pages/admin/AdminUsersPage';
import { AdminAuditPage } from './pages/admin/AdminAuditPage';
import {
  AdminSettingsPage,
  AdminAutomationsPage,
  AdminFieldsPage,
  AdminThemesPage,
  AdminTrashPage,
} from './pages/admin/AdminSections';
import { DashboardPage } from './pages/DashboardPage';
import { WorkOrdersPage } from './pages/WorkOrdersPage';
import { WorkOrderDetailPage } from './pages/WorkOrderDetailPage';
import { QuoteBuilderPage } from './pages/QuoteBuilderPage';
import { QuotePrintPage } from './pages/QuotePrintPage';
import { AiQuoteReviewPage } from './pages/AiQuoteReviewPage';
import { VendorsPage } from './pages/VendorsPage';
import { VendorDetailPage } from './pages/VendorDetailPage';
import { VendorImportPage } from './pages/VendorImportPage';
import { SitesPage } from './pages/SitesPage';
import { SiteDetailPage } from './pages/SiteDetailPage';
import { AssetsPage } from './pages/AssetsPage';
import { AssetDetailPage } from './pages/AssetDetailPage';
import { ClientDetailPage, ClientsPage } from './pages/ClientsPage';
import { AdminPortfolioPage } from './pages/admin/AdminPortfolioPage';
import { AdminVendorsPage } from './pages/admin/AdminVendorsPage';
import { AdminIntegrationsPage } from './pages/admin/AdminIntegrationsPage';
import { ClickUpMonitorPage } from './pages/admin/ClickUpMonitorPage';
import { ClickUpChangesPage } from './pages/admin/ClickUpChangesPage';
// L5 (UAT Wave D): its own chunk — only someone who opens Documentation downloads it.
const HoloInboxPage = lazy(() => import('./pages/admin/HoloInboxPage').then((m) => ({ default: m.HoloInboxPage })));
const AdminDocsPage = lazy(() => import('./pages/admin/AdminDocsPage').then((m) => ({ default: m.AdminDocsPage })));
// 0256: its own chunk — a page on its own, for the people named on it.
const ClientReportPage = lazy(() => import('./pages/ClientReportPage').then((m) => ({ default: m.ClientReportPage })));
import { RequestPaymentPage } from './pages/RequestPaymentPage';
import { QuotesPage } from './pages/QuotesPage';
import { ContractsPage } from './pages/ContractsPage';
import { PricesPage } from './pages/PricesPage';
import { ClientAlertsPage } from './pages/ClientAlertsPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { SettingsPage } from './pages/SettingsPage';
import { ConnectAiPage } from './pages/ConnectAiPage';
import { PlannedMaintenancePage } from './pages/PlannedMaintenancePage';
import { MaintenancePage } from './pages/MaintenancePage';
import { VendorPortalPage } from './pages/VendorPortalPage';
import { PurchasingPage } from './pages/PurchasingPage';
import { InvoicePrintPage, PurchaseOrderPrintPage } from './pages/DocPrintPages';
import { ClientUpdatesPage } from './pages/ClientUpdatesPage';
import { ClientSharePage } from './pages/ClientSharePage';
import { SignoffFormPage } from './pages/SignoffFormPage';
import { PulsePage } from './pages/PulsePage';
import { ReceivablesPage } from './pages/ReceivablesPage';
import { PaymentsPage } from './pages/PaymentsPage';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { IntakePage } from './pages/IntakePage';
import { INCOMING_ACCEPT_PERM } from './components/IncomingTabs';
import { VERSION_TWO_SECTIONS, isVersionTwo } from './lib/versionTwo';

/**
 * S5 · nothing renders until the session is known.
 *
 * The blank hold while `/auth/me` is in flight is deliberate: rendering the app
 * optimistically and swapping to the sign-in screen a moment later flashes real
 * work-order data at somebody who may not be entitled to it.
 */
function RequireAuth({ children }: { children: ReactNode }) {
  const { loading, authenticated } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="boot" role="status" aria-live="polite">
        <span className="boot-dot" aria-hidden="true" />
        Checking your session…
      </div>
    );
  }

  if (!authenticated) {
    // No destination is carried: every sign-in lands on Work Orders (the
    // home route), whatever page the session ended on (Elise, 2026-11-15).
    // A client dashboard's own link is the exception (0256).
    // So is the page that allows Claude or ChatGPT in (0258): the app is
    // waiting for the answer.
    if (location.pathname === '/connect-ai') return <Navigate to={`/sign-in?connect=${encodeURIComponent(location.search)}`} replace />;
    const report = clientReport(location.pathname.slice(1));
    return <Navigate to={report ? `/sign-in?report=${report.code}` : '/sign-in'} replace />;
  }

  return <>{children}</>;
}

/**
 * 0015 · a page behind a section permission. Locked-with-a-reason rather than
 * a redirect, so a shared link explains itself. The API refuses the data
 * regardless; this only spares the person an empty, erroring screen.
 */
function RequireCan({
  perm,
  nav,
  children,
}: {
  perm: string;
  nav: NavKey;
  children: ReactNode;
}) {
  const { can } = useAuth();
  if (!can(perm, 'view')) return <Locked nav={nav} />;
  return <>{children}</>;
}

/** A section parked for Version 2 (lib/versionTwo.ts): its page is kept
    and answers again the moment its name leaves VERSION_TWO_SECTIONS. */
function VersionTwo({ nav, children }: { nav: NavKey; children: ReactNode }) {
  const { actingAs } = useAuth();
  if (!isVersionTwo(nav, Boolean(actingAs?.is_super_admin))) return <>{children}</>;
  return (
    <AppShell active={nav}>
      <div className="wo-state v2-state">
        <span className="v2-tag">Version 2</span>
        <b>{nav} is coming in Version 2</b>
        <span>{VERSION_TWO_SECTIONS[nav]}</span>
        <span>It is already built and kept safe; it opens with the next version.</span>
      </div>
    </AppShell>
  );
}

function Locked({ nav }: { nav: NavKey }) {
  return (
    <AppShell active={nav}>
      <div className="wo-state">
        <Icon name="lock" size={22} />
        <b>This section is not available to you</b>
        <span>Your role does not include it. Ask a super admin if you need access.</span>
      </div>
    </AppShell>
  );
}

/** /incoming — one page, two doors. A manager (`approvals/intake`) lands on
    the acceptance queue; a person who may only type work orders in
    (`intake`) lands on the Drafts tab; anyone with both gets the tab strip
    (IncomingTabs) and starts on To accept. Neither: the locked screen. */
function IncomingRoute() {
  const { can } = useAuth();
  if (can(INCOMING_ACCEPT_PERM, 'view')) return <ApprovalsPage mode="intake" />;
  if (can(INTAKE_PERM_KEY, 'view')) return <Navigate to="/incoming/drafts" replace />;
  return <Locked nav="Incoming Work Orders" />;
}

/** "/" — the work-order list for anyone who may open it. A role with no work
    orders at all (0072: the sales team, who get one dashboard) lands on their
    dashboard instead of a locked screen that reads as a broken sign-in. */
function HomeRoute() {
  const { can } = useAuth();
  if (can('work_orders', 'view')) return <WorkOrdersPage />;
  if (can('dashboard', 'view')) return <Navigate to="/dashboard" replace />;
  return <Locked nav="Work Orders" />;
}

/** The drafts lived at /intake before they joined Incoming Work Orders;
    bookmarks and audit links from then still land. */
function LegacyIntakeRedirect() {
  const { draftId } = useParams<{ draftId: string }>();
  return <Navigate to={draftId ? `/incoming/drafts/${encodeURIComponent(draftId)}` : '/incoming/drafts'} replace />;
}

export function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <AppDialogs />
            <Routes>
              {/* Outside the guard: sign-in, and a client's read-only tracker
                  link (0055) — its token is the credential, no session. */}
              <Route path="/sign-in" element={<SignInPage />} />
              <Route path="/share/client-updates/:token" element={<ClientSharePage />} />
              {/* 0066 — a vendor's own link: no sign-in, the token is the credential. */}
              <Route path="/vendor-portal/:token" element={<VendorPortalPage />} />
              {/* 0156 — the sign-off form a manager on site signs: no sign-in, the token is the credential. */}
              <Route path="/signoff/:token" element={<SignoffFormPage />} />

              {/* 0256 — /green-thumb: a client's dashboard, no AppShell. The API
                  decides who may read it (client_report_access). */}
              {CLIENT_REPORTS.map((r) => (
                <Route key={r.code} path={`/${r.code}`} element={<RequireAuth><Suspense fallback={null}><ClientReportPage code={r.code} /></Suspense></RequireAuth>} />
              ))}
              <Route
                path="/dashboard"
                element={<RequireAuth><RequireCan perm="dashboard" nav="Dashboard"><VersionTwo nav="Dashboard"><DashboardPage /></VersionTwo></RequireCan></RequireAuth>}
              />
              <Route path="/" element={<RequireAuth><HomeRoute /></RequireAuth>} />
              {/* The list is at "/"; this address used to match nothing and drew a blank page. */}
              <Route path="/work-orders" element={<Navigate to="/" replace />} />
              {/* S2 — WO detail. Addressed by wo_number; the API resolves either
                  a uuid or a WO number on /api/work-orders/:id. */}
              <Route
                path="/work-orders/:woNumber"
                element={<RequireAuth><RequireCan perm="work_orders" nav="Work Orders"><WorkOrderDetailPage /></RequireCan></RequireAuth>}
              />
              {/* S4 — both screens hang off the WO, which is also how the API
                  addresses them (task_id is the key, never a quote id). */}
              <Route
                path="/work-orders/:woNumber/quote"
                element={<RequireAuth><RequireCan perm="quotes" nav="Work Orders"><QuoteBuilderPage /></RequireCan></RequireAuth>}
              />
              {/* 0054 — the quote the AI drafted from a Quo call, reviewed
                  before Submit quote fills the real one. */}
              <Route
                path="/work-orders/:woNumber/calls/:callId/quote"
                element={<RequireAuth><RequireCan perm="quotes" nav="Work Orders"><AiQuoteReviewPage /></RequireCan></RequireAuth>}
              />
              {/* 0048 — the quote as a document, laid out for the print dialog
                  (save as PDF). No AppShell: the page IS the paper. */}
              <Route
                path="/work-orders/:woNumber/quote/print"
                element={<RequireAuth><RequireCan perm="quotes" nav="Work Orders"><QuotePrintPage /></RequireCan></RequireAuth>}
              />
              <Route
                path="/work-orders/:woNumber/request-payment"
                element={<RequireAuth><RequireCan perm="payments" nav="Work Orders"><RequestPaymentPage /></RequireCan></RequireAuth>}
              />
              {/* 0057 — vendors and technicians: the list (and its coverage
                  map), and one record. /vendors/new is the same page, empty. */}
              <Route
                path="/vendors"
                element={<RequireAuth><RequireCan perm="vendors" nav="Vendors"><VendorsPage /></RequireCan></RequireAuth>}
              />
              {/* 0060 — the portfolio: sites and the assets in them. */}
              <Route path="/sites" element={<RequireAuth><RequireCan perm="sites" nav="Sites"><SitesPage /></RequireCan></RequireAuth>} />
              <Route path="/sites/:id" element={<RequireAuth><RequireCan perm="sites" nav="Sites"><SiteDetailPage /></RequireCan></RequireAuth>} />
              <Route path="/assets" element={<RequireAuth><RequireCan perm="assets" nav="Assets"><AssetsPage /></RequireCan></RequireAuth>} />
              <Route path="/assets/:id" element={<RequireAuth><RequireCan perm="assets" nav="Assets"><AssetDetailPage /></RequireCan></RequireAuth>} />
              {/* 0062 — clients as records. */}
              <Route path="/clients" element={<RequireAuth><RequireCan perm="clients" nav="Clients"><ClientsPage /></RequireCan></RequireAuth>} />
              <Route path="/clients/:id" element={<RequireAuth><RequireCan perm="clients" nav="Clients"><ClientDetailPage /></RequireCan></RequireAuth>} />
              <Route
                path="/vendors/import"
                element={<RequireAuth><RequireCan perm="vendors" nav="Vendors"><VendorImportPage /></RequireCan></RequireAuth>}
              />
              <Route
                path="/vendors/:id"
                element={<RequireAuth><RequireCan perm="vendors" nav="Vendors"><VendorDetailPage /></RequireCan></RequireAuth>}
              />
              <Route
                path="/quotes"
                element={<RequireAuth><RequireCan perm={QUOTES_PAGE_PERM_KEY} nav="Quotes"><QuotesPage /></RequireCan></RequireAuth>}
              />
              {/* 0046 — the rate cards quotes and invoices price against. */}
              <Route
                path="/contracts"
                element={<RequireAuth><RequireCan perm="contracts" nav="Contracts"><ContractsPage /></RequireCan></RequireAuth>}
              />
              <Route
                path="/prices"
                element={<RequireAuth><RequireCan perm="prices" nav="Prices"><PricesPage /></RequireCan></RequireAuth>}
              />
              {/* 0276 — clients who stopped sending work orders. */}
              <Route
                path="/client-alerts"
                element={<RequireAuth><RequireCan perm="client_alerts" nav="Client Alerts"><ClientAlertsPage /></RequireCan></RequireAuth>}
              />
              <Route
                path="/client-updates"
                element={<RequireAuth><RequireCan perm="client_updates" nav="Client Updates"><ClientUpdatesPage /></RequireCan></RequireAuth>}
              />
              <Route
                path="/planned-maintenance"
                element={<RequireAuth><RequireCan perm="planned_maintenance" nav="Planned Maintenance"><PlannedMaintenancePage /></RequireCan></RequireAuth>}
              />
              {/* 0067 — purchasing, and the printed purchase order and invoice. */}
              <Route path="/purchasing" element={<RequireAuth><RequireCan perm="purchasing" nav="Purchasing"><PurchasingPage /></RequireCan></RequireAuth>} />
              <Route path="/purchasing/orders/:id/print" element={<RequireAuth><PurchaseOrderPrintPage /></RequireAuth>} />
              <Route path="/invoices/:id/print" element={<RequireAuth><InvoicePrintPage /></RequireAuth>} />
              {/* 0065 — the maintenance modules. */}
              <Route path="/maintenance" element={<RequireAuth><RequireCan perm="maintenance" nav="Maintenance"><MaintenancePage /></RequireCan></RequireAuth>} />
              {/* S5 — the Pulse: every open obligation, by how much clock is left. */}
              {/* 2026-11-04 · everyone's own notifications; no permission of its own. */}
              <Route path="/notifications" element={<RequireAuth><NotificationsPage /></RequireAuth>} />
              {/* 2026-12-20 · the person's own settings (account menu); no permission. */}
              {/* 0258 — Claude or ChatGPT asking to read OBI as this person. */}
              <Route path="/connect-ai" element={<RequireAuth><ConnectAiPage /></RequireAuth>} />
              <Route path="/settings" element={<RequireAuth><SettingsPage /></RequireAuth>} />
              <Route path="/pulse" element={<RequireAuth><RequireCan perm={PULSE_PERM_KEY} nav="Pulse"><VersionTwo nav="Pulse"><PulsePage /></VersionTwo></RequireCan></RequireAuth>} />
              {/* AR — Receivables: the completion audit (a browser-side prototype
                  over the lists) and the invoicing pipeline. :tab is 'invoicing';
                  bare = /audit. Gated on `invoicing`, the same permission the
                  sidebar hides the item behind (NAV_PERM.Receivables). */}
              <Route
                path="/receivables"
                element={<RequireAuth><RequireCan perm="invoicing" nav="Receivables"><ReceivablesPage /></RequireCan></RequireAuth>}
              />
              <Route
                path="/receivables/:tab"
                element={<RequireAuth><RequireCan perm="invoicing" nav="Receivables"><ReceivablesPage /></RequireCan></RequireAuth>}
              />
              {/* Payables queue — approve, reject, hand to Yoda, mark paid. */}
              <Route
                path="/payments"
                element={<RequireAuth><RequireCan perm={PAYMENTS_PAGE_PERM_KEY} nav="Payments"><PaymentsPage /></RequireCan></RequireAuth>}
              />
              {/* Incoming Work Orders — one page for everything on its way in.
                  Rule 7.1.1 (0036): new work orders waiting to be accepted and
                  assigned (the inbox page in its intake mode). Section 14
                  (0040): the Drafts tab — the OP Admin's staging list and the
                  manual entry form for one draft. /intake is where the drafts
                  used to live. */}
              <Route path="/incoming" element={<RequireAuth><IncomingRoute /></RequireAuth>} />
              {/* The Unassigned list was a tab here from 2026-10-22; since 2026-10-27 it is
                  a section of /incoming itself, and old links land there. */}
              <Route path="/incoming/unassigned" element={<Navigate to="/incoming" replace />} />
              <Route
                path="/incoming/drafts"
                element={<RequireAuth><RequireCan perm={INTAKE_PERM_KEY} nav="Incoming Work Orders"><IntakePage /></RequireCan></RequireAuth>}
              />
              <Route
                path="/incoming/drafts/:draftId"
                element={<RequireAuth><RequireCan perm={INTAKE_PERM_KEY} nav="Incoming Work Orders"><IntakePage /></RequireCan></RequireAuth>}
              />
              <Route path="/intake" element={<LegacyIntakeRedirect />} />
              <Route path="/intake/:draftId" element={<LegacyIntakeRedirect />} />
              {/* The manager's inbox — approval tasks raised by automations (0026). */}
              <Route
                path="/approvals"
                element={<RequireAuth><RequireCan perm="approvals" nav="Approvals"><ApprovalsPage /></RequireCan></RequireAuth>}
              />
              {/* S5 — Admin Studio. Each section is its own route so the rail
                  can deep-link and the browser's back button works; AdminShell
                  gates every one of them on super admin. */}
              <Route path="/admin" element={<Navigate to="/admin/users" replace />} />
              <Route path="/admin/users" element={<RequireAuth><AdminUsersPage /></RequireAuth>} />
              <Route path="/admin/roles" element={<RequireAuth><AdminRolesPage /></RequireAuth>} />
              <Route path="/admin/settings" element={<RequireAuth><AdminSettingsPage /></RequireAuth>} />
              <Route path="/admin/automations" element={<RequireAuth><AdminAutomationsPage /></RequireAuth>} />
              {/* The status editor that lived here moved into Custom fields. */}
              <Route path="/admin/workflows" element={<Navigate to="/admin/automations" replace />} />
              <Route path="/admin/fields" element={<RequireAuth><AdminFieldsPage /></RequireAuth>} />
              <Route path="/admin/themes" element={<RequireAuth><AdminThemesPage /></RequireAuth>} />
              <Route path="/admin/audit" element={<RequireAuth><AdminAuditPage /></RequireAuth>} />
              <Route path="/admin/trash" element={<RequireAuth><AdminTrashPage /></RequireAuth>} />
              <Route path="/admin/vendors" element={<RequireAuth><AdminVendorsPage /></RequireAuth>} />
              <Route path="/admin/portfolio" element={<RequireAuth><AdminPortfolioPage /></RequireAuth>} />
              {/* 0074 · every connector with its on / off switch. */}
              <Route path="/admin/integrations" element={<RequireAuth><AdminIntegrationsPage /></RequireAuth>} />
              <Route path="/admin/integrations/clickup-monitor" element={<RequireAuth><ClickUpMonitorPage /></RequireAuth>} />
              <Route path="/admin/integrations/clickup-changes" element={<RequireAuth><ClickUpChangesPage /></RequireAuth>} />
              {/* 0138 · AI usage moved to a Dashboard tab (super admins) the same day. */}
              <Route path="/admin/ai" element={<Navigate to="/dashboard?tab=ai" replace />} />
              {/* 0261 · the requests people send with Komobi. */}
              <Route path="/admin/innovation" element={<RequireAuth><Suspense fallback={null}><HoloInboxPage /></Suspense></RequireAuth>} />
              {/* 0075 — the living BRD, SOP and work-order lifecycle. */}
              <Route path="/admin/docs" element={<RequireAuth><Suspense fallback={null}><AdminDocsPage /></Suspense></RequireAuth>} />
            </Routes>
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
