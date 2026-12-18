import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { logger } from "../lib/logger.js";
import type { ActionResult } from "./actions.js";

/** An error with an HTTP status and a short message that is safe to show. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const notFound = (what = "Not found") => new HttpError(404, what);
export const conflict = (msg: string, extra: Record<string, unknown> = {}) => new HttpError(409, msg, extra);

export const IdParams = z.object({ id: z.coerce.number().int().positive().max(2_147_483_647) });

/** Turn a shared action result into a reply (or throw the matching HTTP error). */
export function unwrap(result: ActionResult): { ok: true; message: string } {
  if (result.ok) return { ok: true, message: result.message };
  if (result.code === "not_found") throw notFound(result.message);
  throw conflict(result.message, result.code === "needs_confirm" ? { needsConfirm: true } : {});
}

export function errorHandler(err: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof HttpError) {
    return reply.status(err.status).send({ error: err.message, ...err.extra });
  }
  if (err instanceof z.ZodError) {
    return reply.status(400).send({
      error: "Invalid input",
      issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  const status = (err as FastifyError).statusCode;
  if (status && status >= 400 && status < 500) {
    return reply.status(status).send({ error: err.message });
  }
  logger.error({ err, url: req.url, method: req.method }, "request failed");
  return reply.status(500).send({ error: "Internal error" });
}
