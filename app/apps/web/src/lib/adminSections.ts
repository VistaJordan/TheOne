import type { IconName } from '../components/Icon';

export interface AdminSection {
  to: string;
  label: string;
  icon: IconName;
}

/** Order is the nav's order. Users first — it is what the console is for.
    Lives here rather than in AdminShell so the sidebar can list the sections
    without importing the page that AppShell itself renders. */
export const ADMIN_SECTIONS: AdminSection[] = [
  { to: '/admin/users', label: 'Users', icon: 'user' },
  { to: '/admin/roles', label: 'Roles', icon: 'layers' },
  { to: '/admin/settings', label: 'Settings', icon: 'sliders' },
  { to: '/admin/automations', label: 'Automations', icon: 'zap' },
  { to: '/admin/fields', label: 'Custom fields', icon: 'list' },
  { to: '/admin/themes', label: 'Themes', icon: 'sun' },
  { to: '/admin/audit', label: 'Audit log', icon: 'history' },
  { to: '/admin/trash', label: 'Trash', icon: 'trash' },
  // 0057 — map settings, preferred vendors, the vendor lists, map use.
  { to: '/admin/vendors', label: 'Vendors & map', icon: 'truck' },
  // 0062 — the site-type and asset-category lists; who is restricted to which sites.
  { to: '/admin/portfolio', label: 'Sites & assets', icon: 'store' },
  // 0074 — every connector with its on / off switch.
  { to: '/admin/integrations', label: 'Integrations', icon: 'plug' },
  // 0075 — the living BRD, SOP and work-order lifecycle.
  { to: '/admin/docs', label: 'Documentation', icon: 'file' },
];

/** 0261 — the requests people send with Komobi. Not in ADMIN_SECTIONS: it is
    opened by the Innovation Team tick (or super admin), not by a role. */
export const INNOVATION_INBOX = { to: '/admin/innovation', label: 'Innovation inbox' };
