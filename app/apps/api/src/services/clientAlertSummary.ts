// 0276 · The AI summary on Client Alerts (Elise, 2026-12-29: "make sure it
// gives accurate data even the ai summary").
//
// Claude never writes a figure. OBI hands it a list of finished facts
// (shared summaryFacts); it picks the ones that matter and joins them, writing
// each as {{id}}; OBI writes the facts in. A draft with a figure, a month, a
// direction, a cause or advice of its own is refused (summaryDraftProblem),
// asked once more, and after that the facts are shown on their own.

import Anthropic from '@anthropic-ai/sdk';
import { aiModelInfo, fillSummary, plainSummary, summaryDraftProblem } from '@theone/shared';
import type { ClientAlertMath, ClientAlertSummary, SummaryFact } from '@theone/shared';
import { config } from '../config.js';
import { aiGate, recordAiUse } from './aiUsage.js';

const SYSTEM_PROMPT = `You write a very short summary of how a client has been sending work orders to Seamless Facilities Management. Account managers read it to understand one client in a few seconds.

You are given a list of facts, each with an id. Every fact is already worded and correct. You choose the 2 to 5 that best explain what is going on with this client and join them into 2 or 3 plain sentences.

How to write a fact: put its id in double braces, {{id}}. OBI replaces it with the fact's wording, so the sentence must read correctly once it is replaced. Example, with the facts quiet_now = "5 working days without a work order" and longest_gap = "7 working days was their longest gap before this one":
"They have now gone {{quiet_now}}. For comparison, {{longest_gap}}."

Rules:
- Never write a number, a date, a month or a number word yourself, not even "one" or "half". They only come from facts.
- Use each fact at most once, and only ids from the list.
- Do not say why something happened, do not guess, and give no advice or next step.
- Do not describe a direction (falling, dropping, growing, steady…) unless you use the fact "falling" or "down_from_peak".
- Do not repeat the same thing with two facts, and do not contradict a fact.
- Lead with what is different now. When nothing is, say plainly that they are sending as usual.
- Plain, simple English. No client name, no greeting, no headings, no bullet points.`;

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string', description: 'The summary, with every fact written as {{id}}.' } },
  required: ['text'],
  additionalProperties: false,
} as const;

const STATE: Record<ClientAlertMath['kind'], string> = {
  none: 'red: they have stopped sending for longer than is normal for them',
  slow: 'amber: they still send, but far fewer than usual',
  ok: 'normal: no alert',
};

/** `keep` false = the AI could not be used now, so ask again next time. */
export async function writeClientSummary(client: string, facts: SummaryFact[], kind: ClientAlertMath['kind'], userId: string): Promise<ClientAlertSummary & { keep: boolean }> {
  const plain = { text: plainSummary(facts), source: 'facts' as const };
  let model: string;
  try {
    model = (await aiGate('client_alert', userId)).model;
  } catch {
    return { ...plain, keep: false }; // switched off, or a limit reached
  }
  const ask = `State: ${STATE[kind]}\n\nFacts:\n${facts.map((f) => `${f.id} = "${f.text}"`).join('\n')}`;
  const api = new Anthropic({ apiKey: config.anthropicApiKey!, timeout: 45_000, maxRetries: 1 });
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: ask }];
  const responses: { model: string; usage: Anthropic.Beta.BetaUsage }[] = [];
  try {
    for (let turn = 0; turn < 2; turn++) {
      const res = await api.beta.messages.create({
        model,
        max_tokens: 4000,
        output_config: { ...(aiModelInfo(model)?.effort ? { effort: 'low' as const } : {}), format: { type: 'json_schema', schema: OUTPUT_SCHEMA } },
        system: SYSTEM_PROMPT,
        messages,
      });
      responses.push({ model: res.model, usage: res.usage });
      const block = res.content.find((b) => b.type === 'text');
      let draft = '';
      try {
        const parsed = JSON.parse(block?.type === 'text' ? block.text : '') as { text?: unknown };
        if (typeof parsed.text === 'string') draft = parsed.text.trim();
      } catch {
        draft = '';
      }
      const problem = draft ? summaryDraftProblem(draft, facts) : 'it was empty';
      if (!problem) {
        await recordAiUse({ feature: 'client_alert', principalId: userId, clientName: client, responses, status: 'ok' });
        return { text: fillSummary(draft, facts), source: 'ai', keep: true };
      }
      console.warn(`[client alerts] summary of ${client} refused: ${problem}`);
      messages.push({ role: 'assistant', content: draft || '(empty)' }, { role: 'user', content: `This cannot be shown: ${problem}. Write it again, following every rule.` });
    }
  } catch (err) {
    console.error('[client alerts] the summary could not be written', err instanceof Error ? err.message : err);
    await recordAiUse({ feature: 'client_alert', principalId: userId, clientName: client, responses, status: 'error', model });
    return { ...plain, keep: false };
  }
  await recordAiUse({ feature: 'client_alert', principalId: userId, clientName: client, responses, status: 'error' });
  return { ...plain, keep: true };
}
