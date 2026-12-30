// 0171 · Email intake: the five parsers (ports of the n8n "Entramos" code
// nodes), the client lookup, the bag a parsed email gives, the sources'
// rules, and the wiring (cron, allowlist, switch defaults). Pure: no Gmail,
// no database. The sample emails are built from the shapes the n8n code
// documents; replace them with real .eml extracts when we have them.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EMAIL_INTAKE,
  EMAIL_INTAKE_LABELS,
  EMAIL_INTAKE_SOURCES,
  INTEGRATION_BY_KEY,
  corrigoIsWorkOrderSubject,
  corrigoTrade,
  intakeAddressLine,
  intakeMatchProblem,
  pickIntakeClient,
  intakeSourceForPortal,
  type IntakeClientRule,
  parseCorrigo,
  parseOpenWrench,
  parseSeamGo,
  parseServiceChannel,
  parseSevenEleven,
  parseTrulieve,
  serviceChannelDue,
  wallTimeToMs,
  type IntakeEmail,
} from '@theone/shared';
import { allowedOrigin, intakeBag, intakeFilledChanges, resolveIntakeClient } from '../apps/api/src/services/emailIntake.js';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// Monday 2026-11-30 09:00 in Chicago.
const RECEIVED = Date.UTC(2026, 10, 30, 15, 0);

/** 2026-12-08 · the client records decide the client: these are the names in
    the email migration 0218 gives the clients the code listed before. */
const RULES: IntakeClientRule[] = (
  [
    ['AMC', 'corrigo', 'AMC Theatres'], ['OXXO', 'corrigo', 'Southwest Convenience Stores'], ['Pollo Campero', 'corrigo', 'Pollo Campero'],
    ["Basha's", 'corrigo', 'Bashas'], ['WKS', 'corrigo', 'WKS Restaurant Group'], ['Vuori', 'corrigo', 'Vuori'],
    ['Learning Experience', 'corrigo', 'The Learning Experience'], ['Biscuit Ville', 'corrigo', 'Biscuitville'], ['RMH', 'corrigo', 'RMH'],
    ["Wendy's Corp", 'corrigo', "Wendy's"],
    ['DoorDash', 'servicechannel', 'ServiceChannel.com, Inc.'], ["Mobettah's", 'servicechannel', 'Savory MB'], ['Qdoba', 'servicechannel', 'Qdoba'],
    ['Menards', 'servicechannel', 'Menards'], ['Cheesecake Factory', 'servicechannel', 'Cheesecake Factory'], ["Love's Travel", 'servicechannel', 'Loves'],
    ['CAVA', 'servicechannel', 'CAVA'], ["Macy's", 'servicechannel', "Macy's"], ['JRSK', 'servicechannel', 'JRSK'],
    ['Rural King', 'servicechannel', 'Rural King'], ['First Watch', 'servicechannel', 'First Watch'], ['Habit Burger', 'servicechannel', 'Habit Burger'],
    ['Sun Holdings', 'seamgo', 'SUN'], ['Riser Fitness', 'seamgo', 'RFT'], ['Portland Leather', 'seamgo', 'PLG'],
  ] as const
).map(([client, source, match]) => ({ client, source, match }));

function email(over: Partial<IntakeEmail>): IntakeEmail {
  return { subject: '', from: '', receivedMs: RECEIVED, html: '', text: '', ...over };
}

describe('7-Eleven (ServiceNow)', () => {
  const html = [
    '<p>Work Order WO0123456 has been dispatched to your company.</p>',
    '<div>Number: WO0123456</div>',
    '<div>Incident: INC0987654</div>',
    '<div>Store Location: STORE - 35123 DALLAS</div>',
    '<div>Store Address: 123 Main St, Dallas, TX, 75201-1234, US</div>',
    '<div>AFM: John Smith</div>',
    '<div>Email: john.smith@7-11.com</div>',
    '<div>Priority: P3 - Moderate</div>',
    '<div>State: Assigned</div>',
    '<div>Category: Plumbing</div>',
    '<div>Sub Category: Toilet</div>',
    '<div>Short description: Toilet clogged</div>',
    '<div>Description: Toilet clogged in the men&#39;s room</div>',
    '<div>and water on the floor</div>',
    '<div>Ref: MSG0001</div>',
  ].join('');
  const base = email({ subject: 'Work Order WO0123456 has been dispatched', from: '7-Eleven <7elevenna@service-now.com>', html });

  it('reads the work order the way v11 did', () => {
    const p = parseSevenEleven(base);
    expect(p.ok).toBe(true);
    expect(p.woNumber).toBe('WO0123456');
    expect(p.portalId).toBe('INC0987654');
    expect(p.store).toBe('35123');
    expect([p.street, p.city, p.state, p.zip]).toEqual(['123 Main St', 'Dallas', 'TX', '75201-1234']);
    expect(p.address).toBe('123 Main St, Dallas, TX 75201-1234, USA');
    expect(p.afm).toBe('John Smith');
    expect(p.nte).toBe(0);
    expect(p.trade).toBe('Plumbing');
    expect(p.priority).toBe('P3 - Moderate');
    expect(p.description).toBe("Plumbing - Toilet\n\nShort description: Toilet clogged\n\nDescription: Toilet clogged in the men's room\nand water on the floor");
    expect(p.clients[0]).toBe('7-11');
  });

  it('skips what is not a new dispatch (reopened, updated, cancelled…), without calling it an error', () => {
    for (const subject of ['Work Order WO0123456 has been reopened and dispatched', 'Work Order WO0123456 has been updated']) {
      const p = parseSevenEleven({ ...base, subject, html: html.replace('has been dispatched', 'was changed') });
      expect(p.ok).toBe(false);
      expect(p.skip).toBeTruthy();
      expect(p.problems).toEqual([]);
    }
    const closed = parseSevenEleven({ ...base, html: html.replace('State: Assigned', 'State: Closed') });
    expect(closed.skip).toMatch(/Not a new work order/);
  });

  it('classifies the trade by keyword, Handyman when nothing matches', () => {
    const p = parseSevenEleven({ ...base, html: html.replace('Category: Plumbing', 'Category: Store').replace('Sub Category: Toilet', 'Sub Category: Walk-in cooler').replace('Toilet clogged', 'Warm') });
    expect(p.trade).toBe('Refrigeration');
  });
});

describe('ServiceChannel (the TN….htm file)', () => {
  const htm = [
    '<div><b>The Cheesecake Factory</b></div>',
    '<div>Tracking Number - 87654321</div>',
    '<div>Location ID: 1234</div>',
    '<div>Cheesecake Factory #12</div>',
    '<div>100 Elm St</div>',
    '<div>-</div>',
    '<div>Dallas, TX 75201 – 1234</div>',
    '<div>Location Notes Facility Manager Name: Jane Doe Phone: 555-1212 Regional Facilities Manager: Bob Roe</div>',
    '<table><tr><td>Caller</td></tr>',
    '<tr><td>PLUMBING</td></tr><tr><td>Toilet</td></tr><tr><td>P2 - 24 Hours</td></tr><tr><td>$1,500.00</td></tr><tr><td>Dec 02, 2026 12:00 PM</td></tr><tr><td>John Caller - Phone # 555</td></tr></table>',
    '<div>Problem Description: Toilet leaking</div><div>at the base</div>',
    '<div>Request Created By John</div>',
  ].join('\n');
  const base = email({
    subject: 'New Service Request | Location ID: 1234 | P2 - 24 Hours | 87654321 | The Cheesecake Factory | Dallas | TX',
    from: 'ServiceRequest@scalert.com',
    htm,
    attachmentNames: ['TN87654321.htm'],
    clientRules: RULES,
  });

  it('reads the subject, the address block, the Caller table and the notes', () => {
    const p = parseServiceChannel(base);
    expect(p.problems).toEqual([]);
    expect(p.ok).toBe(true);
    expect(p.woNumber).toBe('87654321');
    expect(p.clients).toContain('Cheesecake Factory');
    expect(p.store).toBe('Cheesecake Factory');
    expect([p.street, p.city, p.state, p.zip]).toEqual(['100 Elm St', 'Dallas', 'TX', '75201']);
    expect(p.trade).toBe('Plumbing');
    expect(p.nte).toBe(1500);
    expect(p.afm).toBe('Jane Doe');
    expect(p.description).toBe('Toilet leaking\nat the base');
    // 24 hours = next day, at noon in Texas (Chicago).
    expect(p.dueMs).toBe(wallTimeToMs(2026, 11, 1, 12, 0, 'America/Chicago'));
  });

  it('falls back to the caller when the notes name no facility manager, and never for Mobettahs', () => {
    const noFm = parseServiceChannel({ ...base, htm: htm.replace('Facility Manager Name: Jane Doe ', '') });
    expect(noFm.afm).toBe('Bob Roe');
    const none = parseServiceChannel({
      ...base,
      subject: base.subject.replace('The Cheesecake Factory', 'Savory MB Stores, LLC'),
      htm: htm.replace(/Facility Manager Name: Jane Doe Phone: 555-1212 Regional Facilities Manager: Bob Roe/, ''),
    });
    expect(none.clients[0]).toBe("Mobettah's");
    expect(none.afm).toBe('');
  });

  it('refuses an unknown customer, a missing .htm and a foreign sender, saying why', () => {
    const p = parseServiceChannel({ ...base, subject: base.subject.replace('The Cheesecake Factory', 'Nobody Inc'), htm: '', from: 'someone@else.com', attachmentNames: ['x.pdf'] });
    expect(p.ok).toBe(false);
    expect(p.problems.join(' ')).toMatch(/scalert\.com/);
    expect(p.problems.join(' ')).toMatch(/TN….htm.*x\.pdf/);
    expect(p.problems.join(' ')).toMatch(/No client has "Nobody Inc" for ServiceChannel/);
  });

  it('turns the priority into a due date at noon, store time', () => {
    const tx = (y: number, m: number, d: number) => wallTimeToMs(y, m, d, 12, 0, 'America/Chicago');
    expect(serviceChannelDue('Same Day', '', RECEIVED, 'TX').dueMs).toBe(tx(2026, 10, 30));
    expect(serviceChannelDue('Next Day', '', RECEIVED, 'TX').dueMs).toBe(tx(2026, 11, 1));
    expect(serviceChannelDue('P3 - 72 Hours', '', RECEIVED, 'TX').dueMs).toBe(tx(2026, 11, 4));
    expect(serviceChannelDue('P5 - 4 Hours', '', RECEIVED, 'TX').dueMs).toBe(tx(2026, 10, 30));
    // Friday + 2 business days = Tuesday.
    expect(serviceChannelDue('2 Business Days', '', Date.UTC(2026, 11, 4, 15), 'TX').dueMs).toBe(tx(2026, 11, 8));
    expect(serviceChannelDue('Emergency', '', RECEIVED, 'TX').dueMs).toBe(tx(2026, 10, 30));
    expect(serviceChannelDue('Whenever', 'Dec 09, 2026 08:00 AM', RECEIVED, 'TX').dueMs).toBe(tx(2026, 11, 9));
    expect(serviceChannelDue('Whenever', '', RECEIVED, 'TX').dueMs).toBeNull();
  });

  it('0217 · a new customer named on a client record files under that client', () => {
    const subject = base.subject.replace('The Cheesecake Factory', 'Brand New Burgers LLC');
    const rules: IntakeClientRule[] = [{ source: 'servicechannel', match: 'Brand New Burgers', client: 'Brand New Burgers' }];
    const p = parseServiceChannel({ ...base, subject, clientRules: rules });
    expect(p.problems).toEqual([]);
    expect(p.clients).toEqual(['Brand New Burgers']);
    expect(p.store).toBe('Brand New Burgers');
    // Without the record, no client.
    expect(parseServiceChannel({ ...base, subject, clientRules: [] }).problems.join(' ')).toMatch(/No client has "Brand New Burgers LLC" for ServiceChannel/);
    // Nothing in code decides: a record holding the name wins.
    expect(parseServiceChannel({ ...base, clientRules: [{ source: 'servicechannel', match: 'Cheesecake Factory', client: 'Other' }] }).clients[0]).toBe('Other');
    // A client of the portal whose name the subject already carries needs nothing typed.
    expect(parseServiceChannel({ ...base, subject: base.subject.replace('The Cheesecake Factory', 'CAVA'), clientRules: [{ source: 'servicechannel', match: null, client: 'CAVA' }] }).clients).toEqual(['CAVA']);
  });
});

describe('OpenWrench', () => {
  const html = [
    '<div style="font-size: 22px">Dwayne Richardson from Hawkers has requested service - St. Pete</div>',
    '<table>',
    '<tr><td>Work order number</td><td>2897915</td></tr>',
    '<tr><td>Work order title</td><td>Leaking sink in the kitchen</td></tr>',
    '<tr><td>Not-to-exceed amount</td><td>$500.00</td></tr>',
    '<tr><td>Priority<br> level</td><td>High</td></tr>',
    '<tr><td>Due At</td><td>01 Dec, 2026 02:57PM</td></tr>',
    '<tr><td>Problem type</td><td>Building - Plumbing</td></tr>',
    '<tr><td>Store Id</td><td>STP</td></tr>',
    '<tr><td>Location</td><td>1235 Central Avenue<br>St. Petersburg, Florida 33705</td></tr>',
    '</table>',
  ].join('\n');
  const base = email({ subject: '[Awaiting Confirmation] Work Request # 2897915 from Hawkers at St. Pete', from: 'notification@openwrench.co', html });

  it('reads the headline and the details table', () => {
    const p = parseOpenWrench(base);
    expect(p.problems).toEqual([]);
    expect(p.woNumber).toBe('2897915');
    expect(p.afm).toBe('Dwayne Richardson');
    expect(p.clients).toEqual(['Hawkers']);
    expect(p.description).toBe('Leaking sink in the kitchen');
    expect(p.nte).toBe(500);
    expect(p.store).toBe('STP');
    expect([p.street, p.city, p.state, p.zip]).toEqual(['1235 Central Avenue', 'St. Petersburg', 'FL', '33705']);
    expect(p.trade).toBe('Plumbing');
    // Florida is Eastern: 2:57 PM there.
    expect(p.dueMs).toBe(wallTimeToMs(2026, 11, 1, 14, 57, 'America/New_York'));
  });

  it('refuses a client it does not know', () => {
    const p = parseOpenWrench({ ...base, html: html.replace('from Hawkers', 'from Elsewhere') });
    expect(p.ok).toBe(false);
    expect(p.problems.join(' ')).toMatch(/Unknown OpenWrench client "Elsewhere"/);
  });
});

describe('SeamGo', () => {
  const card = (rows: Array<[string, string]>, description: string) =>
    [
      '<html><body><table>',
      ...rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`),
      '</table>',
      '<h3>Description</h3>',
      `<p>${description}</p>`,
      '<a href="https://app.seamgofm.com/wo/1">View Work Order</a>',
      '<table><tr><td style="border-top:1px solid #eee">This is an automated notification</td></tr></table>',
      '</body></html>',
    ].join('\n');
  const html = card(
    [
      ['Work Order', 'SUN-UJ-UJ-51-161'],
      ['Client', 'Urban Juicer #51'],
      ['Location', '1200 Main St, Dallas, TX, 75201'],
      ['Contact', 'Maria Lopez &middot; (214) 555-0100'],
      ['Priority', 'P3 - Standard'],
      ['Category', 'Electrical'],
      ['NTE', '$750.00'],
    ],
    'Two lights are out in the dining room.<br>Please replace the ballasts.',
  );
  const base = email({ subject: 'New Work Order Assigned: SUN-UJ-UJ-51-161', from: 'SeamGo <alerts@seamgofm.com>', html, clientRules: RULES });

  it('reads the card the way the n8n workflow did', () => {
    const p = parseSeamGo(base);
    expect(p.problems).toEqual([]);
    expect(p.ok).toBe(true);
    expect(p.woNumber).toBe('SUN-UJ-UJ-51-161');
    expect(p.clients).toEqual(['Sun Holdings']);
    expect(p.store).toBe('Urban Juicer #51');
    expect([p.street, p.city, p.state, p.zip]).toEqual(['1200 Main St', 'Dallas', 'TX', '75201']);
    expect(p.address).toBe('1200 Main St, Dallas, TX 75201, USA');
    expect(p.afm).toBe('Maria Lopez');
    expect(p.nte).toBe(750);
    expect(p.trade).toBe('Electric');
    expect(p.description).toBe('Two lights are out in the dining room.\nPlease replace the ballasts.');
    // P3 = three days after it arrived (Mon Nov 30), at noon in Texas.
    expect(p.dueMs).toBe(wallTimeToMs(2026, 11, 3, 12, 0, 'America/Chicago'));
  });

  it('tells the client by the number\'s prefix, with a fixed Store for Riser Fitness and Portland Leather', () => {
    const rft = parseSeamGo({ ...base, subject: 'New Work Order Assigned: RFT-CAFR-107', html: html.replace('SUN-UJ-UJ-51-161', 'RFT-CAFR-107') });
    expect(rft.clients).toEqual(['Riser Fitness']);
    expect(rft.store).toBe('Club Pilates');
    const plg = parseSeamGo({ ...base, subject: 'New Work Order Assigned: PLG-12-3', html: html.replace('SUN-UJ-UJ-51-161', 'PLG-12-3') });
    expect(plg.clients).toEqual(['Portland Leather']);
    expect(plg.store).toBe('Portland Leather');
  });

  it('reads Portland Leather\'s tab-separated and glued Location rows', () => {
    const tabbed = parseSeamGo({ ...base, html: '', text: 'Work Order\nPLG-12-3\nLocation\n123 NW 23rd Ave\tPortland\tOR\t97210-1234\nPriority\nP1' , subject: 'New Work Order Assigned: PLG-12-3' });
    expect([tabbed.street, tabbed.city, tabbed.state, tabbed.zip]).toEqual(['123 NW 23rd Ave', 'Portland', 'OR', '97210']);
    // P1 = the day it arrived, noon Pacific.
    expect(tabbed.dueMs).toBe(wallTimeToMs(2026, 10, 30, 12, 0, 'America/Los_Angeles'));
    const glued = parseSeamGo({ ...base, html: html.replace('1200 Main St, Dallas, TX, 75201', '123 NW 23rd Ave Portland OR 97210') });
    expect([glued.street, glued.city, glued.state, glued.zip]).toEqual(['123 NW 23rd Ave', 'Portland', 'OR', '97210']);
  });

  it('falls back to Handyman, and leaves the due date out without a priority', () => {
    const p = parseSeamGo({ ...base, html: html.replace('Electrical', 'Other').replace('P3 - Standard', 'Routine') });
    expect(p.trade).toBe('Handyman');
    expect(p.dueMs).toBeNull();
  });

  it('refuses another sender, a missing number and a prefix it does not know', () => {
    expect(parseSeamGo({ ...base, from: 'someone@example.com' }).problems.join(' ')).toMatch(/sender is not seamgofm\.com/);
    const unknown = parseSeamGo({ ...base, subject: 'New Work Order Assigned: ABC-1-2', html: html.replace('SUN-UJ-UJ-51-161', 'ABC-1-2') });
    expect(unknown.ok).toBe(false);
    expect(unknown.problems.join(' ')).toMatch(/No client has "ABC" for SeamGo/);
    const none = parseSeamGo({ ...base, subject: 'Hello', html: '<p>nothing here</p>' });
    expect(none.problems.join(' ')).toMatch(/No work order number/);
  });

  it('0217 · a new prefix named on a client record files under that client', () => {
    const subject = 'New Work Order Assigned: ABC-1-2';
    const h = html.replace('SUN-UJ-UJ-51-161', 'ABC-1-2');
    const p = parseSeamGo({ ...base, subject, html: h, clientRules: [{ source: 'seamgo', match: 'abc', client: 'Abc Fitness' }] });
    expect(p.problems).toEqual([]);
    expect(p.clients).toEqual(['Abc Fitness']);
    expect(p.store).toBe('Urban Juicer #51');
  });
});

describe('Trulieve (Accelix)', () => {
  const html = [
    '<table>',
    '<tr><td>Assigned By</td><td>Maria Lopez</td></tr>',
    '<tr><td>Assignment Priority</td><td>🔴 High</td></tr>',
    '<tr><td>Comments</td><td>Please call first</td></tr>',
    '<tr><td>Brief Description</td><td>Door will not close</td></tr>',
    '<tr><td>Additional Details</td><td></td></tr>',
    '<tr><td>Site</td><td>FL - TAMARAC (5900 ROCK ISLAND RD)</td></tr>',
    '</table>',
  ].join('\n');
  const base = email({
    subject: '📗 New Assignment for WO: 1091-210 at 5900 ROCK ISLAND RD, TAMARAC, FL 33319, USA',
    from: 'Accelix <noreply@us.accelix.com>',
    html,
    hasPdf: true,
  });

  it('reads the WO # and address from the subject, the rest from the tables', () => {
    const p = parseTrulieve(base);
    expect(p.ok).toBe(true);
    expect(p.woNumber).toBe('1091-210');
    expect([p.street, p.city, p.state, p.zip]).toEqual(['5900 ROCK ISLAND RD', 'TAMARAC', 'FL', '33319']);
    expect(p.description).toBe('Brief Description: Door will not close\nComments: Please call first');
    expect(p.afm).toBe('Maria Lopez');
    expect(p.trade).toBe('Handyman');
    expect(p.nte).toBeNull();
    expect(p.priority).toBe('High');
    expect(p.pdfName).toBe('1091-210.pdf');
  });

  it('never files a reply or a forward', () => {
    const p = parseTrulieve({ ...base, subject: 'RE: ' + base.subject });
    expect(p.ok).toBe(false);
    expect(p.problems.join(' ')).toMatch(/reply or a forward/);
  });

  it('falls back to the Site row when the subject has no address', () => {
    const p = parseTrulieve({ ...base, subject: 'New Assignment for WO: 1091-210' });
    expect([p.street, p.city, p.state, p.zip]).toEqual(['5900 ROCK ISLAND RD', 'TAMARAC', 'FL', '']);
  });
});

describe('Corrigo (CorrigoPro)', () => {
  const text = [
    'WORK ORDER #WKS123-456',
    'Customer Name: WKS Restaurant Group',
    'Requested By: DEN 1234 Austin',
    'Site Address: 1 Main St, Austin, TX 78701, US',
    'Please DO NOT EXCEED labor and materials of $750.00 without approval.',
    'On-Site By: 12/01/26 2:00 PM',
  ].join('\n');
  const html = '<div>Problem</div><hr><div>No power to the walk-in</div><div>----</div><div>Breaker keeps tripping</div><div>Details</div><div>more</div>';
  const base = email({ subject: 'New work order #WKS123-456 received from WKS Restaurant Group', from: 'alerts@am.corrigopro.com', text, html, clientRules: RULES });

  it('reads the number, the client, the NTE, the address, the problem and the On-Site By', () => {
    const p = parseCorrigo(base);
    expect(p.ok).toBe(true);
    expect(p.woNumber).toBe('WKS123-456');
    expect(p.clients).toEqual(['WKS']);
    expect(p.store).toBe("Denny's");
    expect(p.nte).toBe(750);
    expect([p.street, p.city, p.state, p.zip]).toEqual(['1 Main St', 'Austin', 'TX', '78701']);
    expect(p.description).toBe('No power to the walk-in\nBreaker keeps tripping');
    expect(p.trade).toBe('Electric');
    expect(p.dueIsSla).toBe(true);
    expect(p.dueMs).toBe(wallTimeToMs(2026, 11, 1, 14, 0, 'America/Chicago'));
  });

  it('names the store by the client rules', () => {
    const amc = parseCorrigo({ ...base, subject: 'work order #A1 AMC Theatres', text: text.replace('WKS Restaurant Group', 'AMC Theatres').replace('DEN 1234 Austin', 'Barton Creek 14') });
    expect(amc.clients).toEqual(['AMC']);
    expect(amc.store).toBe('AMC Theatres Barton Creek 14');
    const rmh = parseCorrigo({ ...base, subject: 'work order #R1', text: text.replace('WKS Restaurant Group', "RMH Holdings Applebee's") });
    expect(rmh.store).toBe("Applebee's");
  });

  it('refuses an email that names no known client', () => {
    const p = parseCorrigo({ ...base, subject: 'work order #X1', text: text.replace('WKS Restaurant Group', 'Someone Else') });
    expect(p.ok).toBe(false);
    expect(p.problems.join(' ')).toMatch(/No client has "Someone Else" for Corrigo/);
  });

  it('files only a work order email: a message about a work order is skipped (Elise, 2026-12-02)', () => {
    expect(corrigoIsWorkOrderSubject('The new Regular - 48 Hours work order #R009-000267 received from Pollo Campero')).toBe(true);
    expect(corrigoIsWorkOrderSubject(' The new Regular - 48 Hours work order #R009-000267 received from\n Pollo Campero')).toBe(true);
    expect(corrigoIsWorkOrderSubject('The Regular work order #062910429 received from WKS Restaurant Group')).toBe(true);
    expect(corrigoIsWorkOrderSubject('DO NOT REPLY - A new message from Pollo Campero concerning the work order #R009-000267')).toBe(false);
    const msg = parseCorrigo({ ...base, subject: 'DO NOT REPLY - A new message from WKS Restaurant Group concerning the work order #WKS123-456' });
    expect(msg.ok).toBe(false);
    expect(msg.skip).toMatch(/Not a new work order/);
  });

  it('a space beside the dash of the number is still one number (Vuori, 2026-12-30)', () => {
    for (const n of ['6107 -0075', '6107- 0075', '6107 - 0075', '6107-0075']) {
      const p = parseCorrigo({ ...base, subject: `The new 7 Days work order #${n} received from WKS Restaurant Group` });
      expect(p.skip).toBeNull();
      expect(p.ok).toBe(true);
      expect(p.woNumber).toBe('6107-0075');
      // The Client WO # keeps the email's own writing, so either spelling is found.
      expect(p.clientWoNumber || p.woNumber).toBe(n);
    }
    expect(corrigoIsWorkOrderSubject('The new 7 Days work order #6107 -0075 received from Vuori')).toBe(true);
    expect(corrigoIsWorkOrderSubject('DO NOT REPLY - A new message from Amy Mullins@Vuori concerning the work order #6107 -0075')).toBe(false);
    expect(corrigoIsWorkOrderSubject('work order #6107 - update received from Vuori')).toBe(false);
  });

  it('picks the trade: named, then power, then plumbing words, else Handyman', () => {
    expect(corrigoTrade('HVAC unit down')).toBe('HVAC');
    expect(corrigoTrade('HVAC PM visit')).toBe('HVAC PM');
    expect(corrigoTrade('water on the floor')).toBe('Plumbing');
    expect(corrigoTrade('broken shelf')).toBe('Handyman');
  });

  it('0217 · a new client named after "received from" on a client record files under it', () => {
    const t = text.replace('WKS Restaurant Group', 'Taco Town Inc');
    const subject = 'New work order #TT-1 received from Taco Town Inc';
    const rules: IntakeClientRule[] = [
      { source: 'corrigo', match: 'Taco Town', client: 'Taco Town' },
      { source: 'servicechannel', match: 'Taco Town Inc', client: 'Wrong source' },
    ];
    const p = parseCorrigo({ ...base, subject, text: t, clientRules: rules });
    expect(p.clients).toEqual(['Taco Town']);
    expect(p.store).toBe('Taco Town');
  });
});

describe('0217 · a client named on its own record', () => {
  it('matches whole words, case and punctuation ignored; SeamGo by the exact prefix', () => {
    const r: IntakeClientRule[] = [
      { source: 'corrigo', match: 'Pollo', client: 'A' },
      { source: 'corrigo', match: 'Pollo Campero Express', client: 'B' },
      { source: 'seamgo', match: 'SUN', client: 'C' },
    ];
    expect(pickIntakeClient(r, 'corrigo', 'POLLO-CAMPERO express!').client).toBe('B');
    expect(pickIntakeClient(r, 'corrigo', 'Pollos Hermanos').client).toBeNull();
    expect(pickIntakeClient(r, 'seamgo', 'sun').client).toBe('C');
    expect(pickIntakeClient(r, 'seamgo', 'SUNX').client).toBeNull();
    // An apostrophe joins: "Macy's" = "MACYS".
    expect(pickIntakeClient(RULES, 'servicechannel', 'MACYS INC').client).toBe("Macy's");
    // The field first, then the client's own name.
    expect(pickIntakeClient([{ source: 'corrigo', match: null, client: 'Taco Town' }], 'corrigo', 'Taco Town LLC').client).toBe('Taco Town');
    // Two clients tied: nothing picked, both named.
    const tie = pickIntakeClient([{ source: 'corrigo', match: 'Acme', client: 'A' }, { source: 'corrigo', match: 'acme', client: 'B' }], 'corrigo', 'Acme');
    expect(tie).toEqual({ client: null, ambiguous: ['A', 'B'] });
  });
  it('refuses a name too short to be safe, and a SeamGo prefix that is not one', () => {
    expect(intakeMatchProblem('servicechannel', 'AB')).toMatch(/at least 3/);
    expect(intakeMatchProblem('servicechannel', 'Menards')).toBeNull();
    expect(intakeMatchProblem('seamgo', 'SUN-UJ')).toMatch(/letters before the first dash/);
    expect(intakeMatchProblem('seamgo', 'RFT')).toBeNull();
  });
  it('the service reads the rules, the record stores them, the form asks for them', () => {
    expect(read('apps/api/src/services/emailIntake.ts')).toMatch(/email\.clientRules = await intakeClientRules\(source\)/);
    expect(read('packages/db/migrations/0217_client_email_intake.sql')).toMatch(/ADD COLUMN IF NOT EXISTS email_intake_match text/);
    expect(readFileSync(join(ROOT, 'apps/api/src/services/portfolioExtras.ts'), 'latin1')).toMatch(/emailIntakeInput\(input, id, before\)/);
    const page = read('apps/web/src/pages/ClientsPage.tsx');
    expect(page).toMatch(/const intakeSource = intakeSourceForPortal\(d\.portal_type\)/);
    expect(page).toMatch(/EMAIL_INTAKE_MATCH_LABEL\[intakeSource\]/);
  });
  it('the source is the client portal, no second question', () => {
    expect(intakeSourceForPortal('ServiceChannel')).toBe('servicechannel');
    expect(intakeSourceForPortal('Service Channel')).toBe('servicechannel');
    expect(intakeSourceForPortal('Corrigo')).toBe('corrigo');
    expect(intakeSourceForPortal('SeamGo')).toBe('seamgo');
    expect(intakeSourceForPortal('Ecotrak')).toBeNull();
    expect(intakeSourceForPortal(null)).toBeNull();
    expect(readFileSync(join(ROOT, 'apps/api/src/services/portfolioExtras.ts'), 'latin1')).toMatch(/intakeSourceForPortal\(input\.portal_type/);
  });
});

describe('our client records', () => {
  const records = [
    { name: '7-Eleven', is_active: true },
    { name: "Basha's", is_active: true },
    { name: 'Biscuit Ville', is_active: true },
    { name: 'Learning Experience', is_active: true },
    { name: "Wendy's Corp", is_active: true },
    { name: "Macy's", is_active: true },
    { name: 'Cheesecake Factory', is_active: true },
    { name: 'Hawkers', is_active: false },
  ];
  it('finds the record an email names, by spelling, punctuation or the ClickUp alias', () => {
    expect(resolveIntakeClient(['7-Eleven', '7-11'], records)).toBe('7-Eleven');
    expect(resolveIntakeClient(["Basha's", 'Bashas'], records)).toBe("Basha's");
    expect(resolveIntakeClient(['Biscuitville', 'Biscuit Ville'], records)).toBe('Biscuit Ville');
    expect(resolveIntakeClient(['Learning'], records)).toBe('Learning Experience');
    expect(resolveIntakeClient(["Wendy's"], records)).toBe("Wendy's Corp");
    expect(resolveIntakeClient(['MACYS'], records)).toBe("Macy's");
    expect(resolveIntakeClient(['CHEESECAKE FACTORY'], records)).toBe('Cheesecake Factory');
  });
  it('never an inactive or missing one', () => {
    expect(resolveIntakeClient(['Hawkers'], records)).toBeNull();
    expect(resolveIntakeClient(['Trulieve'], records)).toBeNull();
  });
});

describe('the work order a parsed email gives', () => {
  it('fills the fields as Eastern wall times, Comp SFM, nothing blank', () => {
    const p = parseCorrigo(
      email({
        subject: 'The new work order #W1 received from WKS Restaurant Group',
        text: 'Site Address: 1 Main St, Austin, TX 78701, US\nOn-Site By: 12/01/26 2:00 PM',
        html: '<div>Problem</div><div>Leak</div><div>Details</div>',
      }),
    );
    const bag = intakeBag(p, 'WKS');
    expect(bag).toMatchObject({
      Client: 'WKS',
      '21. Comp': 'SFM',
      '17. Address': '1 Main St, Austin, TX 78701, USA',
      City: 'Austin',
      State: 'TX',
      'Zip Code': '78701',
      Trade: 'Plumbing',
      '35. WO Description': 'Leak',
      'Date-Time Received': '2026-11-30T10:00',
      'Due Date': '2026-12-01T15:00',
      'SLA Due Date': '2026-12-01T15:00',
    });
    expect('16. Client NTE 🔴' in bag).toBe(false);
    expect('✅ Client AFM' in bag).toBe(false);
  });
  it('writes the address the way the team does', () => {
    expect(intakeAddressLine('1 Main St', 'Austin', 'TX', '78701')).toBe('1 Main St, Austin, TX 78701, USA');
    expect(intakeAddressLine('', '', '', '')).toBe('');
  });
});

describe('the sources and the wiring', () => {
  it('has one switch per source, off until turned on, in its own group', () => {
    for (const s of EMAIL_INTAKE_SOURCES) {
      const def = INTEGRATION_BY_KEY[EMAIL_INTAKE[s].integration];
      expect(def.default_on).toBe(false);
      expect(def.group).toBe('email_intake');
      expect(def.built).toBe(true);
    }
  });
  it('keeps n8n\'s rules: 7-Eleven needs no label, the five others need Entramos', () => {
    expect(EMAIL_INTAKE.seven_eleven.queueLabel).toBeNull();
    expect(EMAIL_INTAKE.seven_eleven.mailbox).toBe('7-eleven@seamlessfm.com');
    expect(EMAIL_INTAKE.seven_eleven.doneLabels).toEqual(['wo_created']);
    for (const s of ['servicechannel', 'openwrench', 'trulieve', 'corrigo', 'seamgo'] as const) {
      expect(EMAIL_INTAKE[s].queueLabel).toBe('entramos');
      expect(EMAIL_INTAKE[s].mailbox).toBe('contact@seamlessfm.com');
      expect(EMAIL_INTAKE[s].doneLabels).toEqual(['done']);
      expect(EMAIL_INTAKE[s].errorLabels).toEqual(['error']);
    }
  });
  it('reads only emails labelled Entramos: the Test label brings nothing in (Elise, 2026-12-02)', () => {
    expect(Object.keys(EMAIL_INTAKE_LABELS)).not.toContain('test');
    const svc = read('apps/api/src/services/emailIntake.ts');
    expect(svc).not.toContain("labelId('test')");
    expect(svc).toContain('const queueIds = queueId ? [queueId] : [];');
    expect(svc).toContain('listGmailMessageIds(token, q, queueId ? [queueId] : [], LIST_MAX)');
    for (const s of ['servicechannel', 'openwrench', 'trulieve', 'corrigo', 'seamgo'] as const) expect(EMAIL_INTAKE[s].rule).not.toMatch(/Test/);
  });
  it('is read by a minute cron the auth guard lets through, behind CRON_SECRET', () => {
    expect(read('vercel.json')).toContain('"/api/webhooks/email-intake-run"');
    expect(read('apps/api/src/plugins/authGuard.ts')).toContain("'/api/webhooks/email-intake-run'");
    const hooks = read('apps/api/src/routes/webhooks.ts');
    expect(hooks).toMatch(/emailIntakeRun[\s\S]*checkWebhookSecret\(presentedSecret\(req\.headers\), config\.cronSecret\)/);
  });
  it('never sends mail: the Gmail connector has no send call', () => {
    const lib = read('apps/api/src/lib/gmailApi.ts');
    expect(lib).not.toMatch(/messages\/send|\/drafts|\/trash|method: 'DELETE'/);
    expect(lib).toContain('GMAIL_INTAKE_SCOPE');
  });
  it('sends the person back only to OBI\'s own address', () => {
    expect(allowedOrigin('http://127.0.0.1:5173', null)).toBe(true);
    expect(allowedOrigin('https://obi-one-vista.vercel.app', 'obi-one-vista.vercel.app')).toBe(true);
    expect(allowedOrigin('https://evil.example', 'obi-one-vista.vercel.app')).toBe(false);
    expect(allowedOrigin('https://obi-one-vista.vercel.app/x', 'obi-one-vista.vercel.app')).toBe(false);
    expect(allowedOrigin('not a url', null)).toBe(false);
  });
});

describe('what the email intake filled is logged field by field (2026-12-02)', () => {
  it('one change per filled field, the system stamps and blanks left out', () => {
    expect(
      intakeFilledChanges({ Client: 'WKS', '16. Client NTE 🔴': 0, Store: '  ', TL: null, 'Date Created': '2026-12-02T08:00', Profit: 0 }),
    ).toEqual([
      { field: 'fields.Client', before: null, after: 'WKS' },
      { field: 'fields.16. Client NTE 🔴', before: null, after: 0 },
    ]);
  });
  it('the create writes them in its own transaction, stamped via email', () => {
    const src = readFileSync(new URL('../apps/api/src/services/emailIntake.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/logTaskChanges\(tx, actorId, taskId, intakeFilledChanges\(bag\), 'email'\)/);
  });
});

// 2026-12-09: a retried email stopped the whole run ("could not determine data
// type of parameter $1"): the UPDATE was given twelve values and named nine.
describe('a retried email is recorded without stopping the run', () => {
  it('the UPDATE names every value it is given', () => {
    const src = read('apps/api/src/services/emailIntake.ts').replace(/\r\n/g, '\n');
    const at = src.indexOf('UPDATE email_intake_message SET thread_id');
    const stmt = src.slice(at, src.indexOf(');', at));
    expect(stmt).toContain('WHERE id = $9::uuid');
    expect(stmt).toContain('[...values.slice(3), existingRowId]');
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) expect(stmt).toContain('$' + String(n));
    expect(stmt).not.toContain('$10');
  });
});
