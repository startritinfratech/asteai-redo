import {
  BadRequestException, Inject, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { Pool } from 'pg';
import { DB_POOL } from '../../database/database.module';

/** Country (ISO 3166 name or code, as typed on profiles) → the currency shown by default. */
const COUNTRY_CURRENCY: Record<string, string> = {
  india: 'INR', in: 'INR', 'united states': 'USD', us: 'USD', usa: 'USD', 'united kingdom': 'GBP', uk: 'GBP', gb: 'GBP',
  'united arab emirates': 'AED', uae: 'AED', ae: 'AED', singapore: 'SGD', sg: 'SGD',
  germany: 'EUR', france: 'EUR', netherlands: 'EUR', ireland: 'EUR', spain: 'EUR', italy: 'EUR', de: 'EUR', fr: 'EUR',
};

export function currencyForCountry(country: string | null | undefined): string {
  return COUNTRY_CURRENCY[(country ?? '').trim().toLowerCase()] ?? 'INR';
}

const REFRESH_MS = 12 * 60 * 60_000;
const RATES_URL = 'https://open.er-api.com/v6/latest/INR';

/**
 * Currency rates (deeptech /currency/rates, /preferred, /rates/refresh): units of each
 * currency per 1 INR, refreshed twice a day from a free public feed. Prices stay in INR;
 * this only converts what is displayed.
 */
@Injectable()
export class CurrencyService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CurrencyService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(@Inject(DB_POOL) private readonly db: Pool, private readonly config: ConfigService) {}

  onApplicationBootstrap() {
    if (this.config.get('CURRENCY_REFRESH_ENABLED') === 'false' || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.refresh().catch(() => undefined), REFRESH_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async rates() {
    const { rows } = await this.db.query(`SELECT code, per_inr, updated_at FROM currency_rates ORDER BY code`);
    return {
      base: 'INR',
      rates: Object.fromEntries(rows.map((r) => [r.code, Number(r.per_inr)])),
      updatedAt: rows.reduce<Date | null>((m, r) => (!m || r.updated_at > m ? r.updated_at : m), null),
    };
  }

  async preferred(userId: string) {
    const { rows } = await this.db.query(`SELECT country FROM user_accounts WHERE id = $1`, [userId]);
    return { currency: currencyForCountry(rows[0]?.country) };
  }

  /** Pulls today's rates for the currencies already listed (never adds new ones). */
  async refresh() {
    let body: { result?: string; rates?: Record<string, number> } | null = null;
    try {
      const res = await fetch(RATES_URL, { signal: AbortSignal.timeout(15_000) });
      body = res.ok ? await res.json() : null;
    } catch (err) {
      this.logger.warn(`Currency feed unreachable: ${err instanceof Error ? err.message : err}`);
    }
    if (body?.result !== 'success' || !body.rates) return { updated: 0 };
    const { rows } = await this.db.query(`SELECT code FROM currency_rates`);
    let updated = 0;
    for (const { code } of rows) {
      const rate = Number(body.rates[code]);
      if (!(rate > 0)) continue;
      await this.db.query(`UPDATE currency_rates SET per_inr = $2, updated_at = NOW() WHERE code = $1`, [code, rate]);
      updated += 1;
    }
    return { updated };
  }
}

export interface IncomingMatch {
  userId: string;
  kind: 'job' | 'profile';
  source: string;
  sourceUrl: string;
  title: string;
  organisation?: string;
  location?: string;
  summary?: string;
  score: number;
  /** For a profile match: the person's email, checked against opt-outs, never stored. */
  contactEmail?: string;
}

const optoutHash = (value: string) => createHash('sha256').update(value.trim().toLowerCase()).digest('hex');

/**
 * Off-platform matches (deeptech /matches/external): jobs found for experts, people found
 * for buyers. deeptech_ai's sourcing posts them to /internal/external-matches; users list,
 * dismiss and opt out; anyone found off-platform can ask not to be suggested.
 */
@Injectable()
export class ExternalMatchesService {
  constructor(@Inject(DB_POOL) private readonly db: Pool) {}

  async list(userId: string, opts: { status?: string; minScore?: number; limit: number; offset: number }) {
    const params: unknown[] = [userId];
    let where = `user_id = $1 AND status <> 'dismissed'`;
    if (opts.status && ['new', 'seen'].includes(opts.status)) { params.push(opts.status); where += ` AND status = $${params.length}`; }
    if (opts.minScore !== undefined) { params.push(opts.minScore); where += ` AND score >= $${params.length}`; }
    params.push(opts.limit, opts.offset);
    const { rows } = await this.db.query(
      `SELECT id, kind, source, source_url, title, organisation, location, summary, score, status, found_at
         FROM external_matches WHERE ${where} ORDER BY score DESC, found_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return rows;
  }

  async setStatus(userId: string, id: string, status: 'seen' | 'dismissed') {
    const { rowCount } = await this.db.query(
      `UPDATE external_matches SET status = $3 WHERE id = $1 AND user_id = $2`, [id, userId, status],
    );
    if (!rowCount) throw new NotFoundException('Match not found');
    return { id, status };
  }

  async setOptOut(userId: string, optOut: boolean) {
    await this.db.query(`UPDATE user_accounts SET external_match_optout = $2 WHERE id = $1`, [userId, optOut]);
    if (optOut) await this.db.query(`DELETE FROM external_matches WHERE user_id = $1 AND status = 'new'`, [userId]);
    return { optOut };
  }

  /** Someone off-platform asks not to be suggested: by email or profile URL (hashed). */
  async publicOptOut(value: string) {
    const v = value.trim();
    if (v.length < 5) throw new BadRequestException('Give your email address or profile URL');
    await this.db.query(`INSERT INTO external_optouts (value_hash) VALUES ($1) ON CONFLICT DO NOTHING`, [optoutHash(v)]);
    await this.db.query(`DELETE FROM external_matches WHERE kind = 'profile' AND LOWER(source_url) = LOWER($1)`, [v]);
    return { optedOut: true };
  }

  /** deeptech_ai's sourcing results. Skips opted-out users and people; dedupes by URL. */
  async ingest(matches: IncomingMatch[]) {
    let stored = 0;
    for (const m of matches.slice(0, 500)) {
      if (!/^https?:\/\//i.test(m.sourceUrl) || !(m.score >= 0 && m.score <= 1)) continue;
      const hashes = [optoutHash(m.sourceUrl), ...(m.contactEmail ? [optoutHash(m.contactEmail)] : [])];
      const { rows } = await this.db.query(
        `SELECT (SELECT external_match_optout FROM user_accounts WHERE id = $1) AS user_optout,
                EXISTS (SELECT 1 FROM external_optouts WHERE value_hash = ANY($2)) AS person_optout`,
        [m.userId, hashes],
      );
      if (rows[0]?.user_optout !== false || (m.kind === 'profile' && rows[0]?.person_optout)) continue;
      const res = await this.db.query(
        `INSERT INTO external_matches (user_id, kind, source, source_url, title, organisation, location, summary, score)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (user_id, source_url) DO NOTHING`,
        [m.userId, m.kind, m.source.slice(0, 40), m.sourceUrl.slice(0, 2000), m.title.slice(0, 300), m.organisation?.slice(0, 200) ?? null,
          m.location?.slice(0, 200) ?? null, (m.summary ?? '').slice(0, 2000), m.score],
      );
      stored += res.rowCount ?? 0;
    }
    return { received: matches.length, stored };
  }
}
