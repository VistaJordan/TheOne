/* 0258 · Claude or ChatGPT sent this person here to ask: may it read OBI as
   you? Nothing is granted until Allow. The answer goes back to the app's own
   address, which the API checks. */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { answerAiConnect, checkAiConnect, signOut } from '../api/client';
import { AiAreaList } from '../components/AiAreas';
import { Icon, IconSprite } from '../components/Icon';
import { ObiLogo } from '../components/ObiLogo';
import { errText } from '../components/ui/Sheet';

const ASKED = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'resource'];

export function ConnectAiPage() {
  const [params] = useSearchParams();
  const req = useMemo(
    () => Object.fromEntries(ASKED.flatMap((k) => { const v = params.get(k); return v === null ? [] : [[k, v]]; })) as Record<string, string>,
    [params],
  );
  const q = useQuery({ queryKey: ['ai-connect', req], queryFn: () => checkAiConnect(req), retry: false, refetchOnWindowFocus: false });
  const [left, setLeft] = useState(false);
  const answer = useMutation({
    mutationFn: (allow: boolean) => answerAiConnect(req, allow),
    onSuccess: (r) => { setLeft(true); window.location.assign(r.go_to); },
  });
  const d = q.data;
  const busy = answer.isPending || left;
  useEffect(() => { document.title = 'Connect to OBI'; }, []);

  return (
    <div className="signin">
      <IconSprite />
      <div className="signin-card ai-connect">
        <ObiLogo className="signin-logo" />
        {q.isLoading && <p className="psets-hint">One moment…</p>}
        {q.isError && (
          <>
            <h1>This app cannot connect to OBI</h1>
            <p className="psets-err" role="alert">{errText(q.error, 'The link is not complete. Start again from the app.')}</p>
          </>
        )}
        {d && (
          <>
            <h1>{d.refused ? `${d.platform_name} cannot connect` : `Let ${d.platform_name} read OBI as you?`}</h1>
            {d.refused ? (
              <p className="psets-warn" role="alert">{d.refused}</p>
            ) : (
              <>
                <p className="psets-p">It will be able to look up what you can see in OBI, only from these:</p>
                <AiAreaList areas={d.areas} />
                <p className="psets-p"><Icon name="lock" size={14} /> It only reads. It cannot change, approve or send anything. What it reads goes to {d.platform_name}.</p>
                <p className="psets-p">Allow it only if you just started this in {d.platform_name} yourself. If someone sent you this link, click Cancel.</p>
              </>
            )}
            {answer.isError && <p className="psets-err" role="alert">{errText(answer.error, 'That did not work. Start again from the app.')}</p>}
            <div className="ai-connect-f">
              <button type="button" className="btn" disabled={busy} onClick={() => answer.mutate(false)}>{d.refused ? `Back to ${d.platform_name}` : 'Cancel'}</button>
              {!d.refused && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => answer.mutate(true)}>{busy ? 'Connecting…' : 'Allow'}</button>}
            </div>
            <p className="psets-hint">
              Signed in as {d.person}.{' '}
              <button type="button" className="linkbtn" disabled={busy} onClick={() => void signOut().then(() => window.location.assign(`/sign-in?connect=${encodeURIComponent(window.location.search)}`))}>Not you?</button>
              {' '}You return to {d.return_host}.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
