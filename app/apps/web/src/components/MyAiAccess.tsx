/* 0258 · Settings › Claude and ChatGPT: the address to give the app, what it
   can read as you, and the apps you connected. */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AiAccessMine } from '@theone/shared';
import { disconnectMyAiApp } from '../api/client';
import { AiApps, AiAreaList } from './AiAreas';
import { CopyButton } from './CopyButton';
import { errText } from './ui/Sheet';

export function AiSteps({ address }: { address: string }) {
  return (
    <>
      <p className="ai-address"><code>{address}</code><CopyButton value={address} label="Copy the address" /></p>
      <ul className="ai-steps">
        <li><b>Claude:</b> Settings, Connectors, Add custom connector. Name it OBI and paste the address. On a company plan an owner adds it once, then each person clicks Connect.</li>
        <li><b>ChatGPT:</b> Settings, Apps, create an app with the address and OAuth sign-in. On a company workspace an admin does this.</li>
        <li>Either way, OBI then opens and asks you to allow it. Then ask, for example: “Use OBI to make slides of this month’s work orders by client.”</li>
      </ul>
    </>
  );
}

export function MyAiAccess({ mine }: { mine: AiAccessMine }) {
  const qc = useQueryClient();
  const drop = useMutation({ mutationFn: disconnectMyAiApp, onSuccess: () => qc.invalidateQueries({ queryKey: ['ai-access'] }) });
  return (
    <>
      <section className="card psets-card">
        <h2 className="psets-h">Connect Claude or ChatGPT to OBI</h2>
        <p className="psets-p">
          Your own Claude or ChatGPT can then answer questions and make charts or slides from OBI. It only reads, it sees what
          you see, and what it reads goes to that app.
        </p>
        {!mine.switched_on && <p className="psets-warn">Connecting AI apps to OBI is switched off for everyone right now.</p>}
        <AiSteps address={mine.address} />
      </section>
      <section className="card psets-card">
        <h2 className="psets-h">Connected apps</h2>
        {mine.connections.length === 0
          ? <p className="psets-p">None yet.</p>
          : <AiApps items={mine.connections} busy={drop.isPending} onDisconnect={(id) => drop.mutate(id)} />}
        {drop.isError && <p className="psets-err" role="alert">{errText(drop.error, 'Could not disconnect it.')}</p>}
      </section>
      <section className="card psets-card">
        <h2 className="psets-h">What it can read</h2>
        <AiAreaList areas={mine.areas} />
        <p className="psets-hint">A super admin decides this. {mine.used_today} of {mine.daily_limit} look-ups used today.</p>
      </section>
    </>
  );
}
