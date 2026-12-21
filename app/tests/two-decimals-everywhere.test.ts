// Two decimals in every figure a person types (Elise, 2026-12-21: "in all
// fields, limit decimals to 2"). The 2026-12-10 pass covered the work-order
// fields; this one covers every other box and the API routes behind them.
// Tax-rate percentages are left out on purpose (8.875% is a real rate).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { numericInputValue, twoDecimals } from '../packages/shared/src/numericInput';
import { round2 } from '../apps/api/src/validation';

const APP = resolve(__dirname, '..');
const read = (...p: string[]) => readFileSync(join(APP, ...p), 'utf8');

describe('two decimals everywhere', () => {
  it('a box keeps two decimals and the API rounds to two', () => {
    expect(numericInputValue('12.3456')).toBe('12.34');
    expect(numericInputValue('-3.999', { allowNegative: true })).toBe('-3.99');
    expect(round2(1.005)).toBe(1.01);
    expect(round2(2.4449)).toBe(2.44);
    expect(round2(7)).toBe(twoDecimals(7));
  });

  it('the routes round what they are sent', () => {
    const routes: Record<string, number> = {
      'prices.ts': 1, 'contracts.ts': 1, 'purchasing.ts': 3, 'maintenance.ts': 5, 'vendors.ts': 1,
      'vendorExtras.ts': 3, 'plannedMaintenance.ts': 1, 'quotes.ts': 2, 'woRecord.ts': 2, 'admin.ts': 3, 'portfolio.ts': 1,
    };
    for (const [f, n] of Object.entries(routes)) {
      const src = read('apps', 'api', 'src', 'routes', f);
      expect((src.match(/\.transform\(round2\)/g) ?? []).length, f).toBeGreaterThanOrEqual(n);
    }
    expect(read('apps', 'api', 'src', 'services', 'vendorPortal.ts')).toContain('input[k] = twoDecimals(p[k])');
  });

  it('the boxes filter as they are typed', () => {
    const files = [
      'components/quote/MoneyRail.tsx', 'components/quote/NteIncreaseButton.tsx', 'components/quote/RateChangeButton.tsx',
      'pages/ContractsPage.tsx', 'pages/PlannedMaintenancePage.tsx', 'pages/PricesPage.tsx', 'pages/SiteDetailPage.tsx',
      'pages/VendorDetailPage.tsx', 'pages/admin/AdminSections.tsx', 'components/dash/CardDialog.tsx',
      'components/dash/AiUsagePanel.tsx', 'components/payments/BillExtras.tsx', 'components/purchasing/PurchasingParts.tsx',
      'components/vendors/VendorExtras.tsx', 'components/wo/maint/WoMaintCards.tsx', 'components/wo/maint/WoVendorCards.tsx',
      'pages/MaintenancePage.tsx', 'pages/PurchasingPage.tsx', 'pages/VendorPortalPage.tsx',
      'pages/admin/FinanceSetupCards.tsx', 'pages/admin/AdminUsersPage.tsx',
    ];
    for (const f of files) expect(read('apps', 'web', 'src', ...f.split('/')), f).toContain('numericInputValue(e.target.value');
  });
});
