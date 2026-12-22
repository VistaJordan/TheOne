/* Reset ONE part of a quote section (Elise, 2026-12-22): its scope lines, or its
   line items, back to what a new quote opens with. "Reset quote" in the header
   still starts the whole quote again. Asks first when there is something to
   lose; nothing is sent here, the autosave saves it like any other edit. */

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ConfirmDialog } from '../ConfirmDialog';
import { Icon } from '../Icon';

const TEXT = {
  scope: {
    label: 'Reset scope lines',
    ask: 'Reset the scope lines?',
    message: 'The scope lines of this section are cleared and the default ones come back. Its items, specs and notes stay.',
  },
  items: {
    label: 'Reset items',
    ask: 'Reset the items?',
    message: 'The items of this section are cleared, as on a new quote. Its scope lines, specs and note to the customer stay.',
  },
} as const;

export function SectionResetButton({ part, onReset }: { part: keyof typeof TEXT; onReset: () => void }) {
  const [asking, setAsking] = useState(false);
  const t = TEXT[part];
  return (
    <>
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAsking(true)}>
        <Icon name="refresh" size={12} />
        {t.label}
      </button>
      {asking && createPortal(
        <ConfirmDialog
          title={t.ask}
          message={t.message}
          icon="refresh"
          confirmLabel={t.label}
          danger
          onConfirm={() => { setAsking(false); onReset(); }}
          onCancel={() => setAsking(false)}
        />,
        document.body,
      )}
    </>
  );
}
