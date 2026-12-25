/* Who a payment goes to, phone number first (Elise, 2026-12-25; it was one
   "Name or phone" search with a manual form behind it). A whole number that is
   on file picks that technician, whoever's they are, which brings the
   compliance flags (W9, blacklist) along; the API pays the record behind a
   number anyway, so the form shows the same person. A name, or part of a
   number, lists the person's own technicians. A number nobody has takes a name,
   and the API saves the technician when the request is submitted. */

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { usPhoneInputValue, usPhoneProblem } from '@theone/shared';
import { searchVendors } from '../../api/client';
import type { Vendor } from '../../api/client';
import { Icon } from '../Icon';

interface Props {
  trade: string | null;
  phone: string;
  name: string;
  onPhone: (v: string) => void;
  onName: (v: string) => void;
  onPick: (v: Vendor) => void;
}

export function PayeeFields({ trade, phone, name, onPhone, onName, onPick }: Props) {
  // The box typed in last is the one searched.
  const [by, setBy] = useState<'phone' | 'name'>('phone');
  const [left, setLeft] = useState(false);
  const text = (by === 'phone' ? phone : name).trim();
  const [term, setTerm] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTerm(text), 250);
    return () => clearTimeout(t);
  }, [text]);

  const problem = usPhoneProblem(phone);
  const whole = problem === null;
  const enough = by === 'phone' ? term.replace(/\D/g, '').length >= 3 : term.length >= 2;
  const query = useQuery({
    queryKey: ['vendors', 'search', term, trade],
    queryFn: () => searchVendors(term, null),
    enabled: enough && term === text,
    staleTime: 30_000,
  });
  const current = enough && term === text ? query.data : undefined;

  const items = useMemo(() => {
    const list = current?.items ?? [];
    // Same-trade techs first — the picker is almost always for this WO's trade.
    return [...list].sort((a, b) => Number(b.trades.includes(trade ?? '')) - Number(a.trades.includes(trade ?? '')));
  }, [current, trade]);

  // The whole number belongs to one technician: that is who gets paid.
  const byNumber = by === 'phone' && whole && current?.items.length === 1 ? current.items[0] : null;
  useEffect(() => {
    if (byNumber) onPick(byNumber);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byNumber]);

  const phoneError = left && phone.trim() !== '' ? problem : null;
  const isNew = by === 'phone' ? whole && current?.items.length === 0 : whole && name.trim() !== '' && items.length === 0;

  return (
    <div role="group" aria-label="Technician">
      <div className="frow payee-row">
        <div className={`field${phoneError ? ' is-error' : ''}`}>
          <label className="flabel" htmlFor="payee-phone">
            Phone <span className="req" aria-hidden="true">*</span>
            <span className="sr">(required)</span>
          </label>
          <input
            className="finput"
            id="payee-phone"
            type="tel"
            inputMode="numeric"
            placeholder="Number first"
            autoComplete="off"
            value={phone}
            aria-invalid={phoneError ? true : undefined}
            aria-describedby={phoneError ? 'payee-phone-err' : undefined}
            onChange={(e) => {
              setBy('phone');
              onPhone(usPhoneInputValue(e.target.value));
            }}
            onBlur={() => setLeft(true)}
          />
          {phoneError && (
            <p className="ferr" id="payee-phone-err">
              <Icon name="alert-circle" size={12} />
              {phoneError}
            </p>
          )}
        </div>
        <div className="field">
          <label className="flabel" htmlFor="payee-name">
            Technician name <span className="req" aria-hidden="true">*</span>
            <span className="sr">(required)</span>
          </label>
          <input
            className="finput"
            id="payee-name"
            type="text"
            placeholder="Fills in from the number"
            autoComplete="off"
            value={name}
            onChange={(e) => {
              setBy('name');
              onName(e.target.value);
            }}
          />
        </div>
      </div>
      {items.length > 0 && !byNumber && (
        <ul className="vpick-results" aria-label="Matching technicians">
          {items.map((v) => (
            <li key={v.id}>
              <button type="button" className="vpick-row" onClick={() => onPick(v)}>
                <span className="vpick-row-name">
                  {v.name}
                  {v.is_blacklisted && <span className="chip chip-sm chip-danger">Blacklisted</span>}
                  {!v.is_w9_present && <span className="chip chip-sm chip-outline">No W9</span>}
                </span>
                <span className="vpick-row-sub">
                  {[v.phone, v.trades.join(', '), [v.city, v.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="fhelp" style={{ marginTop: 6 }} aria-live="polite">
        <Icon name={isNew ? 'user-plus' : 'info'} size={12} />
        {isNew
          ? 'New technician: type their name, and they are saved with this number when you submit.'
          : 'Type the full number: the name fills in when the technician is on file. You can also search your technicians by name.'}
      </p>
    </div>
  );
}
