import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './theme/fonts.css';
import './theme/tokens.css';
import './styles/app.css';
import './styles/wo-detail.css';
import './styles/messages.css';
import './styles/s4-forms.css';
import './styles/forms.css';
import './styles/quote.css';
import './styles/payment.css';
import './styles/pulse.css';
import './styles/notifications.css';
import './styles/ai-usage.css';
import './styles/receivables.css';
import './styles/approvals.css';
import './styles/intake.css';
import './styles/auth.css';
import './styles/wo-list.css';
import './styles/vendors.css';
import './styles/portfolio.css';
import './styles/wo-record.css';
import './styles/maintenance.css';
import './styles/prices.css';
import './styles/clientAlerts.css';
import './styles/ai-connector.css';
import './styles/assignee.css';
import './styles/client-updates.css';
import './styles/assistant.css';
import './styles/docs.css';
import './styles/parity.css';
import './styles/holo.css';
import { App } from './App';
import { initNoAutofill } from './lib/noAutofill';
import { initCopyReason } from './lib/copyReason';
import { initStaleChunkReload } from './lib/staleChunkReload';

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Root element #root not found');

// The browser's remembered entries are never offered in our boxes.
initNoAutofill();
// Every error, refusal and locked-button reason can be copied (hover → Copy).
initCopyReason();
// A tab older than the deploy reloads instead of failing on a missing chunk.
initStaleChunkReload();

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
