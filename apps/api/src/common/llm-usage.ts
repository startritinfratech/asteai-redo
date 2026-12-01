import { Global, Inject, Injectable, Logger, Module, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { DB_POOL } from '../database/database.module';

/**
 * Token counts of every Claude call, for the admin "LLM tokens" page (deeptech
 * GET /admin/llm-token-counts). The model classes are built in module factories without
 * DI, so they report through this module-level recorder; writes are fire-and-forget and
 * never fail the call they describe.
 */

let pool: Pool | null = null;
const logger = new Logger('LlmUsage');

interface UsageLike { input_tokens?: number | null; output_tokens?: number | null }

export function recordLlmUsage(
  feature: string, response: { model?: string; usage?: UsageLike } | null | undefined, userId?: string | null,
): void {
  if (!pool || !response?.usage) return;
  const input = Number(response.usage.input_tokens ?? 0) || 0;
  const output = Number(response.usage.output_tokens ?? 0) || 0;
  pool.query(
    `INSERT INTO llm_usage (feature, model, user_id, input_tokens, output_tokens) VALUES ($1, $2, $3, $4, $5)`,
    [feature.slice(0, 40), (response.model ?? 'unknown').slice(0, 80), userId ?? null, input, output],
  ).catch((err: unknown) => logger.warn(`Could not record LLM usage: ${err instanceof Error ? err.message : err}`));
}

@Injectable()
class LlmUsageBinder implements OnModuleInit {
  constructor(@Inject(DB_POOL) private readonly db: Pool) {}
  onModuleInit() {
    pool = this.db;
  }
}

@Global()
@Module({ providers: [LlmUsageBinder] })
export class LlmUsageModule {}
