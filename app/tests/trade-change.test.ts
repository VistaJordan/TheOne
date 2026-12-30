// Elise, 2026-12-27 · the dispatchers (2026-12-30), OP Admin and above change the Trade, only while the quote
// is not submitted; the quote's rates follow the price list and the dispatcher
// is told; 7-Eleven's food and drink equipment is Appliance.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NOTICE_KINDS_ALWAYS_SHOWN,
  NOTICE_TYPES,
  POPUP_DEFAULT_KINDS,
  POPUP_KIND_NEEDS,
  TRADE_RATE_NOTICE_KIND,
  classifyTrade711,
  mayEditTrade,
  parseSevenEleven,
  sameTrade,
  tradeLockedByQuote,
  tradeRateMoves,
  tradeRateNoticeBody,
  tradeRateNoticeTitle,
} from '@theone/shared';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8').replace(/\r\n/g, '\n');

const card = (tech: number | null, trip: number | null, helper: number | null = null) => ({
  tech_rate: tech, helper_rate: helper, trip_rate: trip, afterhours_rate: null, holiday_rate: null,
});
const line = (id: string, line_type: string, description: string, rate: number) => ({ id, line_type, description, rate });

describe('who, and until when', () => {
  it('is the dispatchers, OP Admin and above', () => {
    for (const r of ['om', 'om_probation', 'senior_om', 'oa', 'atl', 'tl', 'am', 'admin']) expect(mayEditTrade(r, false), r).toBe(true);
    for (const r of ['vr_officer', 'ap', 'ar', 'qc', 'exec_guest', null]) expect(mayEditTrade(r, false), String(r)).toBe(false);
    expect(mayEditTrade('ap', true)).toBe(true);
  });

  it('is open with no quote or a draft, held from the submit on', () => {
    expect(tradeLockedByQuote(null)).toBe(false);
    expect(tradeLockedByQuote('draft')).toBe(false);
    for (const s of ['pending_correction', 'pending_approval', 'approved', 'sent', 'client_approved', 'client_declined']) {
      expect(tradeLockedByQuote(s), s).toBe(true);
    }
  });

  it('reads the same trade whatever its case and spacing', () => {
    expect(sameTrade(' Appliance ', 'appliance')).toBe(true);
    expect(sameTrade(null, '')).toBe(true);
    expect(sameTrade('Plumbing', 'Appliance')).toBe(false);
  });
});

describe('the rates follow the trade', () => {
  it('moves Labor and Trip from the old list rate to the new one', () => {
    const moves = tradeRateMoves(
      [line('1', 'labor', 'Labor tech 1', 89), line('2', 'trip', 'Trip', 89), line('3', 'labor', 'Helper', 60), line('4', 'material', 'Trip switch', 20)],
      card(89, 89, 60),
      card(129, 99, 70),
    );
    expect(moves.map((m) => [m.id, m.from, m.to])).toEqual([['1', 89, 129], ['2', 89, 99], ['3', 60, 70]]);
  });

  it('keeps a rate a manager set, and the line when the new trade has no list rate', () => {
    expect(tradeRateMoves([line('1', 'labor', 'Labor tech 1', 110)], card(89, 89), card(129, 89))).toEqual([]);
    expect(tradeRateMoves([line('1', 'labor', 'Labor tech 1', 89)], card(89, 89), card(null, null))).toEqual([]);
    expect(tradeRateMoves([line('1', 'labor', 'Labor tech 1', 89)], card(89, 89), null)).toEqual([]);
  });

  it('prices a line typed while the old trade had no list rate, and a blank one', () => {
    expect(tradeRateMoves([line('1', 'labor', 'Labor tech 1', 95)], null, card(129, 89))[0]).toMatchObject({ from: 95, to: 129 });
    expect(tradeRateMoves([line('1', 'labor', 'Labor tech 1', 0)], card(89, 89), card(129, 89))[0]).toMatchObject({ from: 0, to: 129 });
  });

  it('is asked by every writer that can change the Trade on file', () => {
    for (const f of ['woFieldValues', 'woBulk', 'clickupFill']) {
      const src = read(`apps/api/src/services/${f}.ts`);
      expect(src, f).toContain('await tradeBefore(tx');
      expect(src, f).toContain('await followTradeChange(tx, tradeWas');
      expect(src, f).toContain('await notifyTradeRates(');
    }
    expect(read('apps/api/src/services/woFieldValues.ts')).toContain('if (tradeChanged && !auto && !opts.system) await assertMayEditTrade(actorId, tx);');
    const bulk = read('apps/api/src/services/woBulk.ts');
    expect(bulk).toContain('await assertMayEditTrade(actorId);');
    expect(bulk).toMatch(/!sameTrade\(String\(cols\.trade\), match\.trade\)[\s\S]{0,300}TRADE_LOCKED_SENTENCE/);
    const svc = read('apps/api/src/services/tradeChange.ts');
    expect(svc).toContain('LIMIT 1 FOR UPDATE');
    expect(svc).toContain('SET rev = rev + 1');
    expect(svc).toContain('s.locked IS NOT TRUE AND s.approved_at IS NULL');
  });
});

describe('the dispatcher is told', () => {
  it('in the bell and as a pop-up, saved settings included', () => {
    expect(NOTICE_TYPES[TRADE_RATE_NOTICE_KIND]).toBeDefined();
    expect(NOTICE_KINDS_ALWAYS_SHOWN).toContain(TRADE_RATE_NOTICE_KIND);
    expect(POPUP_DEFAULT_KINDS).toContain(TRADE_RATE_NOTICE_KIND);
    expect(POPUP_KIND_NEEDS[TRADE_RATE_NOTICE_KIND]).toEqual([{ roles: expect.arrayContaining(['om', 'om_probation', 'senior_om']) }]);
    expect(read('packages/db/migrations/0270_trade_rate_popup.sql')).toContain(`["${TRADE_RATE_NOTICE_KIND}"]`);
  });

  it('says what changed and why', () => {
    expect(tradeRateNoticeTitle('WO-12', 'Appliance')).toBe('The rate changed on WO-12: the trade is now Appliance');
    const moves = [1, 2].map((n) => ({ id: String(n), description: 'Labor tech 1', from: 89, to: 129 }));
    expect(tradeRateNoticeBody('Jordan', 'Handyman', 'Appliance', moves)).toBe(
      'Jordan changed the trade from Handyman to Appliance, so the quote now has: Labor tech 1 $89.00 → $129.00.',
    );
  });
});

describe('7-Eleven equipment is Appliance', () => {
  it('before any other keyword', () => {
    for (const t of [
      'Franke coffee machine cleaning', 'Scharer water leak', 'Schaerer heating error', 'Slurpee machine compressor', 'Slushy barrel door',
      'Fountain Machine ice', 'Bunn/Drip coffee', 'Merrychef oven', 'Merry Chef panel', 'Turbochef circuit', 'turbo chef light',
    ]) expect(classifyTrade711(t), t).toBe('Appliance');
  });

  it('leaves the rest as it was', () => {
    expect(classifyTrade711('Toilet clogged')).toBe('Plumbing');
    expect(classifyTrade711('Walk-in cooler warm')).toBe('Refrigeration');
    expect(classifyTrade711('Bunny in the parking lot')).toBe('General Contracting');
  });

  it('finds the name in the short description or further down the description', () => {
    const mail = (short: string, desc: string) => parseSevenEleven({
      subject: 'Work Order WO0123456 has been dispatched', from: 'x', receivedMs: Date.UTC(2026, 11, 27), text: '',
      html: `<div>Number: WO0123456</div><div>Category: Store</div><div>Short description: ${short}</div><div>Description: ${desc}</div>`,
    }).trade;
    expect(mail('Slurpee down', 'Water leak')).toBe('Appliance');
    expect(mail('Not working', 'Water leak</div><div>from the Fountain machine')).toBe('Appliance');
    expect(mail('Not working', 'Water leak')).toBe('Plumbing');
  });
});
