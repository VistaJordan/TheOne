// 0262 · Komobi checks one request (Elise, 2026-12-25).
//
// The model is given what the person wrote, OBI's guide, what their role
// allows, the assistant's look-ups (the app's own GET routes fetched with the
// asker's session cookie, so nothing they cannot open ever reaches it) and the
// code of the running version. It answers with one of eight answers; this file
// decides what of it may be shown.
//
//   - Whatever goes wrong (time, Claude, a shape we cannot read, an answer
//     that is not sure or would show something it must not) ends as "unsure",
//     so the request reaches the team instead of a person reading a guess.
//   - Other people's requests are never in front of the model that writes the
//     answer. Whether the same thing is already reported is a second, separate
//     question whose only answer is a number.
//
// Nothing here writes: services/holo.ts files the outcome.

import Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance } from 'fastify';
import { HOLO_SAID, aiModelInfo, assistantLinkOk, holoLeak } from '@theone/shared';
import type { HoloSaid, HoloSure } from '@theone/shared';
import { config } from '../config.js';
import { APP_GUIDE } from '../lib/assistantGuide.js';
import { buildQuestion, describeAbilities, easternToday } from '../lib/assistantPrompt.js';
import { ASSISTANT_TOOLS } from '../lib/assistantTools.js';
import { hiddenLabel, mayOpenPage } from '../lib/guideAccess.js';
import { HOLO_CODE_TOOLS, HOLO_OUTPUT, HOLO_SAME_INSTRUCTIONS, HOLO_SAME_OUTPUT, holoInstructions } from '../lib/holoPrompt.js';
import { codeReady, isCodeFile, isObiPage, readCode, searchCode } from '../lib/obiCode.js';
import type { AiResponseUsage } from './aiUsage.js';
import { echoable, guideReader, loadReference, runLookup, type Asker } from './assistant.js';
import { outOfScope } from './woScope.js';

export interface HoloCheckInput {
  kind: 'bug' | 'feature';
  /** Each question with what they answered. */
  lines: { label: string; text: string }[];
  page: string | null;
  wo: string | null;
  last_message: string | null;
  browser: string | null;
  picture: { data: string; type: 'image/jpeg' | 'image/png' } | null;
}

export interface HoloVerdict {
  said: Exclude<HoloSaid, 'known'>;
  message: string;
  steps: string[];
  page: string | null;
  found: string;
  where: string[];
  sure: HoloSure | null;
  problem: string | null;
}

/** An open request of the same type, as the comparison reads it. */
export interface HoloOpen {
  id: string;
  title: string;
  lines: { label: string; text: string }[];
}

export interface HoloCheckResult {
  verdict: HoloVerdict;
  same_as: string | null;
  /** What was read, for the team. */
  looked: string[];
  model: string;
  responses: AiResponseUsage[];
  failed: boolean;
}

const MAX_STEPS = 14;
/** Under the function's 300 s and the five minutes a check may take. */
const DEADLINE_MS = 225_000;
/** From here on it is asked to answer with what it has. */
const WRAP_UP_MS = 150_000;

const unsure = (problem: string | null, found = ''): HoloVerdict => ({ said: 'unsure', message: '', steps: [], page: null, found, where: [], sure: null, problem });

type Block = Anthropic.Beta.BetaContentBlock;
type Param = Anthropic.Beta.BetaMessageParam;

const textOf = (content: Block[]): string => content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('').trim();

class CheckStopped extends Error {}

/** The one call both questions make. */
async function askClaude(
  modelId: string,
  left: number,
  body: { system: Anthropic.Beta.BetaTextBlockParam[]; messages: Param[]; tools?: Anthropic.Beta.BetaTool[]; schema: Record<string, unknown>; effort: 'low' | 'medium' },
): Promise<Anthropic.Beta.BetaMessage> {
  const client = new Anthropic({ apiKey: config.anthropicApiKey!, maxRetries: 1 });
  const info = aiModelInfo(modelId);
  return client.beta.messages.create(
    {
      model: modelId,
      max_tokens: 16000,
      // Each turn re-reads the one before it from the cache.
      cache_control: { type: 'ephemeral' },
      ...((info?.fallback ?? true) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      output_config: { ...((info?.effort ?? true) ? { effort: body.effort } : {}), format: { type: 'json_schema', schema: body.schema } },
      system: body.system,
      ...(body.tools ? { tools: body.tools } : {}),
      messages: body.messages,
    },
    { signal: AbortSignal.timeout(Math.max(1_000, left)) },
  );
}

/** Which way a call ended short of an answer, for the team to read. */
function whyFailed(err: unknown): string {
  if (err instanceof CheckStopped) return err.message;
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return 'Claude refused the key OBI uses';
  if (err instanceof Anthropic.RateLimitError) return 'Claude was too busy';
  if (err instanceof Anthropic.APIUserAbortError || (err instanceof Error && err.name === 'TimeoutError')) return 'The check ran out of time';
  if (err instanceof Anthropic.APIError) return `Claude could not answer (${err.status ?? 'no status'})`;
  return 'The check stopped on an error';
}

/** A work order that is not theirs and one that does not exist read the same. */
const OUT_OF_SCOPE = outOfScope().message;
const NOT_FOUND = 'Not found among what this person can see.';
export const evenRefusal = (text: string): string => (text.includes(OUT_OF_SCOPE) ? NOT_FOUND : text);

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown, n: number, max: number): string[] => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, n) : []);

/** The model's answer as we keep it, or null when it is not one. */
export function readVerdict(text: string): HoloVerdict | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const said = o?.answer as HoloVerdict['said'];
  if (!o || !(said in HOLO_SAID) || (said as string) === 'known') return null;
  const sure = (['high', 'medium', 'low'] as const).find((s) => s === o.sure) ?? 'low';
  const page = str(o.page, 200);
  const v: HoloVerdict = {
    said,
    message: str(o.message, 1200),
    steps: list(o.steps, 8, 400),
    page: page && assistantLinkOk(page) && isObiPage(page) ? page : null,
    found: str(o.found, 4000),
    where: list(o.where, 5, 200).filter(isCodeFile),
    sure,
    problem: null,
  };
  // Not sure is an answer of its own: a guess is never shown as one.
  if (sure === 'low' && said !== 'unsure' && said !== 'no_access') {
    return { ...unsure(null, `It leaned to “${HOLO_SAID[said].label}” without being sure. ${v.found}`), where: v.where, sure };
  }
  // These two say the same words to everyone, so they cannot give anything away.
  if (said === 'unsure' || said === 'no_access') return { ...v, message: '', steps: [], page: null };
  // Steps or words are the whole point of these.
  if (said !== 'bug' && said !== 'not_in_obi' && !v.message && v.steps.length === 0) return null;
  return v;
}

export async function runHoloCheck(
  app: FastifyInstance,
  asker: Asker,
  model: string,
  input: HoloCheckInput,
  hooks: {
    onStep: (step: 1 | 2 | 3) => Promise<void>;
    /** Every client and company name on file. */
    names: () => Promise<string[]>;
    /** The open requests of a type, newest first. */
    open: (kind: 'bug' | 'feature') => Promise<HoloOpen[]>;
  },
): Promise<HoloCheckResult> {
  const started = Date.now();
  const left = (): number => DEADLINE_MS - (Date.now() - started);
  const looked: string[] = [];
  const responses: AiResponseUsage[] = [];
  let step = 0;
  const at = async (n: 1 | 2 | 3): Promise<void> => {
    if (n > step) {
      step = n;
      await hooks.onStep(n);
    }
  };
  const written = input.lines.map((l) => `${l.label}\n${l.text}`).join('\n\n');
  let verdict: HoloVerdict;
  let failed = false;
  try {
    verdict = await check();
  } catch (err) {
    verdict = unsure(whyFailed(err));
    failed = true;
    console.warn('[holo] a check did not finish:', err instanceof Error ? err.message : err);
  }
  await at(3);
  const files = HOLO_SAID[verdict.said].files;
  const same_as = files === 'bug' || files === 'feature' ? await sameAs(files) : null;
  return { verdict, same_as, looked, model, responses, failed };

  async function check(): Promise<HoloVerdict> {
    const [reference, reader] = await Promise.all([loadReference(app, asker.cookie), guideReader(asker.actingAs)]);
    const instructions = holoInstructions(reader);
    /** What this person may know already (holoLeak). */
    const seen = [written, input.last_message ?? '', reference];
    const question = [
      input.kind === 'bug' ? 'They report a bug.' : 'They ask for a feature.',
      `<request>\n${written}\n</request>`,
      input.last_message ? `<last_message_obi_showed>\n${input.last_message}\n</last_message_obi_showed>` : null,
      input.browser ? `Browser: ${input.browser}` : null,
      input.picture ? 'A picture of their screen is attached.' : null,
      'Check it and answer.',
    ].filter(Boolean).join('\n\n');
    const text = buildQuestion(question, {
      ...easternToday(),
      askerName: asker.actingAs.name,
      askerRole: asker.actingAs.roleLabel ?? asker.actingAs.role,
      page: input.page,
      abilities: describeAbilities(asker.user, asker.actingAs),
    });
    const messages: Param[] = [
      {
        role: 'user',
        content: [
          ...(input.picture ? [{ type: 'image' as const, source: { type: 'base64' as const, media_type: input.picture.type, data: input.picture.data } }] : []),
          { type: 'text' as const, text },
        ],
      },
    ];
    const tools = [...ASSISTANT_TOOLS, ...(codeReady() ? HOLO_CODE_TOOLS : [])];
    let rewritten = false;

    for (let turn = 0; turn < MAX_STEPS; turn++) {
      if (left() < 5_000) throw new CheckStopped('The check ran out of time');
      const res = await askClaude(model, left(), {
        system: [
          { type: 'text', text: instructions, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: reference, cache_control: { type: 'ephemeral' } },
        ],
        tools,
        messages,
        schema: HOLO_OUTPUT,
        effort: 'medium',
      });
      responses.push({ model: res.model, usage: res.usage });
      if (res.stop_reason === 'refusal') return unsure('Claude declined to check it');

      const kept = echoable(res.content);
      const calls = kept.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
      if (res.stop_reason === 'tool_use' && calls.length > 0) {
        messages.push({ role: 'assistant', content: kept as Anthropic.Beta.BetaContentBlockParam[] });
        const wrapUp = turn >= MAX_STEPS - 3 || Date.now() - started > WRAP_UP_MS;
        const results = await Promise.all(calls.map(async (c): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
          const r = await runTool(c.name, c.input);
          if (r.theirs) seen.push(r.text);
          return { type: 'tool_result', tool_use_id: c.id, content: r.text || '(nothing)', is_error: !r.ok };
        }));
        await stillThem();
        // Every result of the turn goes back in ONE user message.
        messages.push({ role: 'user', content: [...results, ...(wrapUp ? [{ type: 'text' as const, text: 'There is no time for more look-ups. Answer now from what you have; unsure when that is not enough.' }] : [])] });
        continue;
      }

      const v = res.stop_reason === 'end_turn' ? readVerdict(textOf(res.content)) : null;
      if (!v) throw new CheckStopped('Claude’s answer could not be read');
      // A page they cannot open is never offered to them.
      if (v.page && !mayOpenPage(v.page, reader)) v.page = null;
      const said = [v.message, ...v.steps].join('\n');
      const leak = holoLeak(said, seen.join('\n'), await hooks.names(), APP_GUIDE) ?? hiddenLabel(said, APP_GUIDE, reader, seen.join('\n'));
      if (!leak) return v;
      if (rewritten) return { ...unsure(`Its answer was held back because of “${leak}”, which the person may not have seen`, v.found), where: v.where, sure: v.sure };
      rewritten = true;
      messages.push(
        { role: 'assistant', content: kept as Anthropic.Beta.BetaContentBlockParam[] },
        { role: 'user', content: `message or steps holds “${leak}”, which the person must not be shown: it is code, a field key, a client or company name they have not seen, or part of a page they cannot open. Give the same answer again with message and steps in plain words, without it; when the whole request is about a page they cannot open, the answer is no_access.` },
      );
    }
    throw new CheckStopped('The check needed more look-ups than one check allows');
  }

  async function runTool(name: string, args: unknown): Promise<{ text: string; ok: boolean; theirs: boolean }> {
    const a = (args ?? {}) as { texts?: unknown; under?: unknown; path?: unknown; from?: unknown; lines?: unknown };
    if (name === 'search_code') {
      await at(2);
      const texts = list(a.texts, 5, 200);
      looked.push(`Searched the code for ${texts.map((t) => `“${t}”`).join(', ')}`);
      return { text: searchCode(texts, str(a.under, 200) || undefined), ok: true, theirs: false };
    }
    if (name === 'read_code') {
      await at(2);
      const path = str(a.path, 300);
      looked.push(`Read ${path}`);
      return { text: readCode(path, Number(a.from) || 1, Number(a.lines) || 160), ok: true, theirs: false };
    }
    await at(1);
    const r = await runLookup(app, asker.cookie, name, args);
    looked.push(r.lookup.summary);
    return { text: evenRefusal(r.text), ok: r.lookup.ok, theirs: r.lookup.ok };
  }

  /** The look-ups run on a session: if it now stands for somebody else (the
      super admin stopped viewing as them) or has ended, what it returned is
      not this person's to be told. */
  async function stillThem(): Promise<void> {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: asker.cookie } });
    const me = res.statusCode === 200 ? (res.json() as { acting_as?: { id?: string } | null }) : null;
    if (me?.acting_as?.id !== asker.actingAs.id) throw new CheckStopped('They signed out or changed who they were viewing as during the check');
  }

  async function sameAs(kind: 'bug' | 'feature'): Promise<string | null> {
    try {
      const open = await hooks.open(kind);
      if (open.length === 0 || left() < 10_000) return null;
      const res = await askClaude(model, left(), {
        system: [{ type: 'text', text: HOLO_SAME_INSTRUCTIONS }],
        messages: [{
          role: 'user',
          content: `The new request:\n<request>\n${written}\n</request>\n\nThe open ones:\n${open
            .map((o, i) => `${i + 1}. ${o.lines.map((l) => l.text.replace(/\s+/g, ' ').slice(0, 400)).join(' / ')}`)
            .join('\n')}`,
        }],
        schema: HOLO_SAME_OUTPUT,
        effort: 'low',
      });
      responses.push({ model: res.model, usage: res.usage });
      if (res.stop_reason !== 'end_turn') return null;
      const n = (JSON.parse(textOf(res.content)) as { same_as?: unknown }).same_as;
      return typeof n === 'number' ? (open[n - 1]?.id ?? null) : null;
    } catch (err) {
      // Two tickets about one thing can still be merged by hand.
      console.warn('[holo] the open requests could not be compared:', err instanceof Error ? err.message : err);
      return null;
    }
  }
}
