// Central error shape per SPRINT1-SPEC §5:
//   { "error": { "code": "NOT_FOUND", "message": "...", "details": null } }
// Codes: BAD_REQUEST (400, Zod failure → details holds issues), FORBIDDEN (403,
// S4 role gate), NOT_FOUND (404), INTERNAL (500).

import type { FastifyInstance } from 'fastify';
import { ZodError, type ZodTypeAny, type output } from 'zod';
import { TECH_PHONE_TAKEN_CODE, techPhoneTakenMessage, type ApiErrorCode } from '@theone/shared';

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  TOO_MANY_REQUESTS: 429,
  INTERNAL: 500,
};

/** Thrown by services/handlers; the error handler renders it into the §5 shape. */
export class ApiError extends Error {
  code: ApiErrorCode;
  details: unknown;
  constructor(code: ApiErrorCode, message: string, details: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.details = details;
  }
  get statusCode(): number {
    return STATUS_BY_CODE[this.code];
  }
}

export const notFound = (message = 'Not found') => new ApiError('NOT_FOUND', message);
/** S4 role gate — the actor's principal.role is below the required bar. */
export const forbidden = (message: string, details: unknown = null) =>
  new ApiError('FORBIDDEN', message, details);
export const badRequest = (message: string, details: unknown = null) =>
  new ApiError('BAD_REQUEST', message, details);
/** 409 — the request is well-formed and permitted, but the record's state refuses it
    (e.g. a pending NTE override blocks financial progression, rule 1.5.2). */
export const conflict = (message: string, details: unknown = null) =>
  new ApiError('CONFLICT', message, details);

/**
 * Zod parse that throws a BAD_REQUEST ApiError (details = flattened issues) on
 * failure. Generic over the SCHEMA, not over a payload type, so the result is
 * the schema's OUTPUT — defaults are applied (`limit: number`, not
 * `number | undefined`) and S4's money coercions land as numbers.
 */
export function parse<S extends ZodTypeAny>(schema: S, data: unknown): output<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ApiError('BAD_REQUEST', 'Validation failed', result.error.flatten());
  }
  return result.data;
}

/** 0274 · the index that keeps one phone number to one technician. */
const TECH_PHONE_INDEX = 'vendor_phone_one_technician';
export function isTechPhoneTaken(err: unknown): boolean {
  const e = err as { code?: unknown; constraint?: unknown } | null;
  return e?.code === '23505' && e.constraint === TECH_PHONE_INDEX;
}

export function registerErrorHandler(app: FastifyInstance): void {
  // `err` is typed as unknown by Fastify v5's handler signature; the annotation
  // below is purely a narrowing aid — no behaviour changes.
  app.setErrorHandler((rawErr, _req, reply) => {
    const err = rawErr as Error & { statusCode?: number };
    if (err instanceof ApiError) {
      return reply
        .status(err.statusCode)
        .send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof ZodError) {
      return reply
        .status(400)
        .send({ error: { code: 'BAD_REQUEST', message: 'Validation failed', details: err.flatten() } });
    }
    // Fastify's own validation / body-parse errors carry statusCode 400.
    if (typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 500) {
      return reply
        .status(err.statusCode)
        .send({ error: { code: 'BAD_REQUEST', message: err.message, details: null } });
    }
    // M1 (0083): a number the column cannot hold (22003 numeric_value_out_of_range)
    // or text where a number belongs (22P02 invalid_text_representation) is the
    // caller's input, not a server fault — 400 with details.code VALIDATION.
    const pgCode = (rawErr as { code?: unknown }).code;
    if (pgCode === '22003' || pgCode === '22P02') {
      return reply.status(400).send({
        error: {
          code: 'BAD_REQUEST',
          message:
            pgCode === '22003'
              ? 'A number is too large to store — amounts go up to 9,999,999.99 and percents up to 999.99'
              : 'A value is not in the form this field takes',
          details: { code: 'VALIDATION', pg_code: pgCode },
        },
      });
    }
    // Two people saving one new technician's number at the same moment: the
    // services ask first, the index has the last word.
    if (isTechPhoneTaken(rawErr)) {
      return reply.status(409).send({
        error: { code: 'CONFLICT', message: techPhoneTakenMessage(null, null), details: { code: TECH_PHONE_TAKEN_CODE } },
      });
    }
    // A date the calendar lacks (22008 datetime_field_overflow: 2026-02-30) or
    // a date Postgres cannot read (22007 invalid_datetime_format) is the
    // caller's input too. Every route checks its dates first; this is the net
    // for one that does not (Elise, 2026-11-25).
    if (pgCode === '22008' || pgCode === '22007') {
      return reply.status(400).send({
        error: {
          code: 'BAD_REQUEST',
          message: 'A date is not a real date — check the day and the month',
          details: { code: 'VALIDATION', pg_code: pgCode },
        },
      });
    }
    app.log.error(err);
    return reply
      .status(500)
      .send({ error: { code: 'INTERNAL', message: 'Internal server error', details: null } });
  });

  app.setNotFoundHandler((_req, reply) => {
    reply
      .status(404)
      .send({ error: { code: 'NOT_FOUND', message: 'Route not found', details: null } });
  });
}
