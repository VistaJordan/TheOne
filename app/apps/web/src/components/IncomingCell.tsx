// One cell of the Incoming Work Orders tables (Elise, 2026-12-03). Both — the
// queue to accept and Unassigned — have the same columns in the same order
// (INCOMING_COLUMNS in shared), each edited in place by the work order's own
// editor for whoever may edit the field.
import type { ReactNode } from 'react';
import { clickUpLinkValue, nearDayWord, type IncomingColumn, type WoFieldDescriptor } from '@theone/shared';
import { DASH, money, num, numericDate, str } from '../lib/fields';
import { CellEdit } from './wo/list/CellEdit';

export function incomingColumnClass(id: string): string | undefined {
  if (id === 'in_nte') return 'num';
  if (id === 'in_due') return 'col-date';
  return undefined;
}

interface IncomingCellProps {
  column: IncomingColumn;
  woId: string;
  values: Record<string, unknown>;
  catalogue: Map<string, WoFieldDescriptor>;
  /** False = a decided row: plain text, no pencil. */
  editable?: boolean;
  /** In place of the value (Unassigned's Assign button). */
  children?: ReactNode;
  /** Under the value (what is still to fill before assigning). */
  foot?: ReactNode;
}

export function IncomingCell({ column, woId, values, catalogue, editable = true, children, foot }: IncomingCellProps) {
  const raw = values[column.field];
  const text = str(raw);
  let shown: ReactNode;
  if (column.id === 'in_splink') {
    const link = clickUpLinkValue(raw);
    shown = link ? (
      <a className="link" href={link} target="_blank" rel="noopener noreferrer" title={link} onClick={(e) => e.stopPropagation()}>
        Open
      </a>
    ) : (
      DASH
    );
  } else {
    const value = column.id === 'in_due' ? (nearDayWord(text) ?? numericDate(text)) : column.id === 'in_nte' ? (num(raw) == null ? null : money(num(raw))) : text;
    const span = (
      <span className={`in-cell${column.id === 'in_description' || column.id === 'in_address' ? ' is-long' : ''}`} title={text ?? undefined}>
        {value ?? DASH}
      </span>
    );
    shown = editable ? (
      <CellEdit
        woId={woId}
        fieldKey={column.field}
        field={catalogue.get(column.field)}
        raw={raw}
        context={{ client: str(values['fields.Client']), comp: str(values['fields.21. Comp']), trade: str(values['fields.Trade']) }}
      >
        {span}
      </CellEdit>
    ) : (
      span
    );
  }
  return (
    <td className={incomingColumnClass(column.id)}>
      {children ?? shown}
      {foot}
    </td>
  );
}
