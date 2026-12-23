/* 0258 · Under the AI connector row in Admin › Integrations: the address and
   the steps, for whoever sets it up in the company's Claude or ChatGPT. */

import { useQuery } from '@tanstack/react-query';
import { getMyAiAccess } from '../../api/client';
import { AiSteps } from '../../components/MyAiAccess';

export function AiConnectorPanel() {
  // The server's own address: sign-in only answers under it.
  const q = useQuery({ queryKey: ['ai-access'], queryFn: getMyAiAccess });
  return (
    <div className="cu-panel">
      {q.data ? <AiSteps address={q.data.address} /> : <p className="intg-note">{q.isError ? 'Could not load the address.' : 'Loading…'}</p>}
      <p className="intg-note">Who may connect, and what they can read: Users, the AI access column.</p>
    </div>
  );
}
