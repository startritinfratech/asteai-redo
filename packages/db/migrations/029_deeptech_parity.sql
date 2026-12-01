-- Migration: 029_deeptech_parity.sql
-- The deeptech features the rewrite did not have yet:
--
--   1. Expert vetting interviews (voice, on deeptech_ai) and their paid certificates
--   2. Coupons (certificate FIRSTCERT90, credit packs) and offer claims
--   3. AI interviews of job applicants, with a report
--   4. Identity-document checks and education verification
--   5. Hiring extras: job reviewers, applicant reviews, AI résumé screening, social posting
--   6. PayPal orders, referral rewards, daily check-in
--   7. Admin: LLM token usage; currency rates; external job matches; contract time tracking
--
-- deeptech_ai runs the interviews and posts results to /api/v1/internal/ai-results; it
-- reads each interview's context from /api/v1/internal/ai-context/<kind>/<id>.

-- ─── 1. Expert vetting interviews ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS expert_interviews (
  -- The session id the browser opens deeptech_ai's /api/voice/interview/ws with; every
  -- posted result is keyed on it.
  id                        UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id                   UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  -- The profile the interview was based on, frozen at start.
  skills                    TEXT[]        NOT NULL DEFAULT '{}',
  domains                   TEXT[]        NOT NULL DEFAULT '{}',
  years_experience          SMALLINT,
  experience_summary        TEXT          NOT NULL DEFAULT '',
  language                  TEXT          NOT NULL DEFAULT 'en',
  status                    TEXT          NOT NULL DEFAULT 'in_progress'
                                          CHECK (status IN ('in_progress', 'completed', 'abandoned')),
  ai_interview_id           TEXT,
  turn_count                SMALLINT      NOT NULL DEFAULT 0,
  conversation              JSONB         NOT NULL DEFAULT '[]',
  face_metrics              JSONB         NOT NULL DEFAULT '{}',
  face_verification         JSONB,
  ended_reason              TEXT,
  ai_audio_url              TEXT,
  user_audio_url            TEXT,
  certificate_content       JSONB,
  certificate_generated_at  TIMESTAMPTZ,
  started_at                TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  completed_at              TIMESTAMPTZ,
  created_at                TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_expert_interviews_user ON expert_interviews(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_expert_interviews_status ON expert_interviews(status, started_at DESC);

-- ─── 2. Coupons ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS coupons (
  code                 VARCHAR(40)   PRIMARY KEY CHECK (code = UPPER(code)),
  description          TEXT          NOT NULL DEFAULT '',
  percent_off          SMALLINT      CHECK (percent_off BETWEEN 1 AND 100),
  amount_off_minor     INTEGER       CHECK (amount_off_minor > 0),
  -- What it can be used on: 'certificate', 'credit_pack'.
  applies_to           TEXT[]        NOT NULL CHECK (applies_to <@ ARRAY['certificate','credit_pack']::text[]),
  -- Only for someone who has never bought this kind of thing before.
  first_purchase_only  BOOLEAN       NOT NULL DEFAULT FALSE,
  max_redemptions      INTEGER       CHECK (max_redemptions > 0),
  per_user_limit       SMALLINT      NOT NULL DEFAULT 1 CHECK (per_user_limit > 0),
  valid_from           TIMESTAMPTZ,
  valid_until          TIMESTAMPTZ,
  active               BOOLEAN       NOT NULL DEFAULT TRUE,
  created_at           TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CHECK ((percent_off IS NULL) <> (amount_off_minor IS NULL))
);

CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id              UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  coupon_code     VARCHAR(40)   NOT NULL REFERENCES coupons(code),
  user_id         UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  purpose         VARCHAR(20)   NOT NULL,
  ref_id          TEXT          NOT NULL,
  discount_minor  INTEGER       NOT NULL CHECK (discount_minor >= 0),
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  UNIQUE (purpose, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_user ON coupon_redemptions(coupon_code, user_id);

INSERT INTO coupons (code, description, percent_off, applies_to, first_purchase_only, per_user_limit) VALUES
  ('FIRSTCERT90', 'First certificate: 90% off', 90, ARRAY['certificate'], TRUE, 1)
ON CONFLICT (code) DO NOTHING;

-- ─── Certificate purchases (the paywall) ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS certificate_purchases (
  id                   UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  interview_id         UUID          NOT NULL REFERENCES expert_interviews(id) ON DELETE CASCADE,
  user_id              UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  method               VARCHAR(12)   NOT NULL CHECK (method IN ('razorpay', 'paypal', 'credits', 'coupon', 'admin')),
  status               VARCHAR(12)   NOT NULL DEFAULT 'pending'
                                     CHECK (status IN ('pending', 'paid', 'admin_free', 'failed', 'expired')),
  base_price_minor     INTEGER       NOT NULL CHECK (base_price_minor >= 0),
  discount_minor       INTEGER       NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  final_price_minor    INTEGER       NOT NULL CHECK (final_price_minor >= 0),
  credits_spent        INTEGER,
  coupon_code          VARCHAR(40)   REFERENCES coupons(code),
  provider_order_id    TEXT          UNIQUE,
  provider_payment_id  TEXT,
  waived_by            UUID          REFERENCES user_accounts(id) ON DELETE SET NULL,
  paid_at              TIMESTAMPTZ,
  created_at           TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_certificate_purchases_interview ON certificate_purchases(interview_id, status);
-- One settled purchase per certificate.
CREATE UNIQUE INDEX IF NOT EXISTS uq_certificate_purchases_settled
  ON certificate_purchases(interview_id) WHERE status IN ('paid', 'admin_free');

INSERT INTO platform_settings (key, value) VALUES
  ('certificate_price_minor', '9900'),
  -- Offers on credit packs: first purchase, win-back (no purchase for N days), campaigns.
  ('credit_offers', '{
     "firstPurchase": {"percentOff": 20, "label": "20% off your first credit pack"},
     "winback": {"percentOff": 15, "inactiveDays": 60, "label": "Welcome back: 15% off"},
     "campaigns": []
   }'),
  ('daily_checkin_rewards', '[2, 2, 3, 2, 2, 2, 5]'),
  ('paypal_inr_per_usd', '84')
ON CONFLICT (key) DO NOTHING;

INSERT INTO credit_costs (feature, label, cost, cost_max, sort) VALUES
  ('expert_certificate', 'Expert interview certificate', 20, NULL, 14),
  -- The first vetting interview is free (as in deeptech); later attempts cost this.
  ('expert_interview', 'Expert vetting interview (after the first)', 10, NULL, 16),
  ('hr_screening', 'AI résumé screening (per applicant)', 3, NULL, 15)
ON CONFLICT (feature) DO NOTHING;

-- Campaign offers a user has claimed (one claim each).
CREATE TABLE IF NOT EXISTS offer_claims (
  user_id     UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  offer_id    VARCHAR(60)   NOT NULL,
  -- Set when the claim is spent on a purchase.
  used_ref    TEXT,
  claimed_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  used_at     TIMESTAMPTZ,
  PRIMARY KEY (user_id, offer_id)
);

-- ─── 3. AI interviews of job applicants ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS application_interviews (
  -- deeptech_ai's /api/company/interview/{id} WebSocket and its posted result use this id.
  id                   UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  application_id       VARCHAR(32)   NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  requisition_id       VARCHAR(32)   NOT NULL REFERENCES requisitions(id) ON DELETE CASCADE,
  tenant_id            VARCHAR(64)   NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  candidate_id         UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  scheduled_by         UUID          REFERENCES user_accounts(id) ON DELETE SET NULL,
  status               TEXT          NOT NULL DEFAULT 'scheduled'
                                     CHECK (status IN ('scheduled', 'in_progress', 'completed', 'cancelled', 'expired')),
  language             TEXT          NOT NULL DEFAULT 'en',
  -- The candidate must take it before this (default 7 days after scheduling).
  expires_at           TIMESTAMPTZ   NOT NULL,
  require_document     BOOLEAN       NOT NULL DEFAULT FALSE,
  turn_count           SMALLINT      NOT NULL DEFAULT 0,
  conversation         JSONB         NOT NULL DEFAULT '[]',
  assessment           JSONB,
  technical_score      NUMERIC(5,2),
  communication_score  NUMERIC(5,2),
  confidence_score     NUMERIC(6,4),
  face_summary         JSONB         NOT NULL DEFAULT '{}',
  face_verification    JSONB,
  ai_audio_url         TEXT,
  candidate_audio_url  TEXT,
  cancel_reason        TEXT,
  started_at           TIMESTAMPTZ,
  completed_at         TIMESTAMPTZ,
  created_at           TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_application_interviews_app ON application_interviews(application_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_application_interviews_candidate ON application_interviews(candidate_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_application_interviews_req ON application_interviews(requisition_id);
-- One open interview per application.
CREATE UNIQUE INDEX IF NOT EXISTS uq_application_interviews_open
  ON application_interviews(application_id) WHERE status IN ('scheduled', 'in_progress');

-- ─── 4. Identity documents and education ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS document_verifications (
  id            UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id       UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  -- What it was checked for: an applicant interview, an assessment, an expert interview.
  subject_type  VARCHAR(24)   NOT NULL CHECK (subject_type IN ('application_interview', 'assessment', 'expert_interview')),
  subject_id    TEXT          NOT NULL,
  verified      BOOLEAN       NOT NULL,
  doc_type      VARCHAR(40),
  -- deeptech_ai's answer: name / DOB match and face match. Never the document image.
  result        JSONB         NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_document_verifications_subject ON document_verifications(subject_type, subject_id, created_at DESC);

CREATE TABLE IF NOT EXISTS education_records (
  id               UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id          UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  institution      VARCHAR(200)  NOT NULL,
  degree           VARCHAR(120)  NOT NULL,
  field_of_study   VARCHAR(120)  NOT NULL DEFAULT '',
  start_year       SMALLINT      CHECK (start_year BETWEEN 1950 AND 2100),
  end_year         SMALLINT      CHECK (end_year BETWEEN 1950 AND 2100),
  -- S3 key of the uploaded certificate (DELIVERABLE/RESUME bucket), never a public URL.
  certificate_key  TEXT,
  status           VARCHAR(10)   NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected')),
  review_note      TEXT,
  reviewed_by      UUID          REFERENCES user_accounts(id) ON DELETE SET NULL,
  reviewed_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_education_records_user ON education_records(user_id);
CREATE INDEX IF NOT EXISTS idx_education_records_queue ON education_records(created_at) WHERE status = 'pending';

-- ─── 5. Hiring extras ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS requisition_reviewers (
  requisition_id  VARCHAR(32)   NOT NULL REFERENCES requisitions(id) ON DELETE CASCADE,
  user_id         UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  added_by        UUID          REFERENCES user_accounts(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  PRIMARY KEY (requisition_id, user_id)
);

CREATE TABLE IF NOT EXISTS application_reviews (
  id              UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  application_id  VARCHAR(32)   NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  reviewer_id     UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  rating          SMALLINT      NOT NULL CHECK (rating BETWEEN 1 AND 5),
  recommendation  VARCHAR(12)   NOT NULL CHECK (recommendation IN ('strong_yes', 'yes', 'maybe', 'no')),
  comment         VARCHAR(4000) NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  UNIQUE (application_id, reviewer_id)
);

CREATE TABLE IF NOT EXISTS hr_screenings (
  id                 UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  application_id     VARCHAR(32)   NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  requisition_id     VARCHAR(32)   NOT NULL REFERENCES requisitions(id) ON DELETE CASCADE,
  tenant_id          VARCHAR(64)   NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- 0–100 fit to the job; knockout answers that failed a rule.
  score              SMALLINT      CHECK (score BETWEEN 0 AND 100),
  fit                VARCHAR(10)   CHECK (fit IN ('strong', 'good', 'partial', 'weak')),
  summary            TEXT          NOT NULL DEFAULT '',
  strengths          JSONB         NOT NULL DEFAULT '[]',
  gaps               JSONB         NOT NULL DEFAULT '[]',
  knockouts_failed   JSONB         NOT NULL DEFAULT '[]',
  -- The hiring decision (AI suggestion, then whatever the recruiter decided).
  decision           VARCHAR(10)   CHECK (decision IN ('advance', 'hold', 'reject')),
  decision_reasoning TEXT,
  decided_by         UUID          REFERENCES user_accounts(id) ON DELETE SET NULL,
  model              TEXT,
  created_by         UUID          REFERENCES user_accounts(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_hr_screenings_app ON hr_screenings(application_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_hr_screenings_req ON hr_screenings(requisition_id, created_at DESC);

-- Knockout rules per requisition: [{question: <index into screening_questions>,
-- operator: 'equals'|'not_equals'|'min'|'max'|'includes', value}].
ALTER TABLE requisitions ADD COLUMN IF NOT EXISTS knockout_rules JSONB NOT NULL DEFAULT '[]';

-- The applicant's answers to the requisition's screening questions: [{question, answer}].
ALTER TABLE applications
  ADD COLUMN IF NOT EXISTS screening_answers      JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS screening_answered_at  TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS social_accounts (
  id                 UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id          VARCHAR(64)   NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connected_by       UUID          REFERENCES user_accounts(id) ON DELETE SET NULL,
  platform           VARCHAR(12)   NOT NULL CHECK (platform IN ('linkedin', 'facebook', 'twitter')),
  external_id        TEXT          NOT NULL,
  display_name       TEXT          NOT NULL DEFAULT '',
  -- AES-256-GCM (SOCIAL_TOKEN_ENCRYPTION_KEY); never returned by the API.
  access_token_enc   TEXT          NOT NULL,
  refresh_token_enc  TEXT,
  expires_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, platform, external_id)
);

CREATE TABLE IF NOT EXISTS job_shares (
  id                 UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  requisition_id     VARCHAR(32)   NOT NULL REFERENCES requisitions(id) ON DELETE CASCADE,
  social_account_id  UUID          REFERENCES social_accounts(id) ON DELETE SET NULL,
  platform           VARCHAR(12)   NOT NULL,
  status             VARCHAR(10)   NOT NULL CHECK (status IN ('posted', 'failed')),
  external_post_id   TEXT,
  post_url           TEXT,
  error              TEXT,
  shared_by          UUID          REFERENCES user_accounts(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_job_shares_req ON job_shares(requisition_id, created_at DESC);

-- ─── 6. PayPal, referrals, daily check-in ────────────────────────────────────
CREATE TABLE IF NOT EXISTS paypal_orders (
  id               UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id          UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  purpose          VARCHAR(20)   NOT NULL CHECK (purpose IN ('credit_topup', 'certificate')),
  ref_id           TEXT          NOT NULL,
  amount_minor_inr INTEGER       NOT NULL CHECK (amount_minor_inr > 0),
  amount_usd_cents INTEGER       NOT NULL CHECK (amount_usd_cents > 0),
  paypal_order_id  TEXT          NOT NULL UNIQUE,
  capture_id       TEXT,
  status           VARCHAR(10)   NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'captured', 'cancelled', 'failed')),
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  captured_at      TIMESTAMPTZ
);

-- Who referred whom: one reward per referred user, granted once they verify their email.
CREATE TABLE IF NOT EXISTS referral_rewards (
  referee_id   UUID          PRIMARY KEY REFERENCES user_accounts(id) ON DELETE CASCADE,
  referrer_id  UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  credits      INTEGER       NOT NULL CHECK (credits >= 0),
  status       VARCHAR(10)   NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'granted', 'capped')),
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  granted_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_referral_rewards_referrer ON referral_rewards(referrer_id);

CREATE TABLE IF NOT EXISTS daily_checkins (
  user_id          UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  -- The check-in day (UTC date) and its place in the 7-day cycle.
  checkin_date     DATE          NOT NULL,
  day_number       SMALLINT      NOT NULL CHECK (day_number BETWEEN 1 AND 7),
  credits_awarded  INTEGER       NOT NULL CHECK (credits_awarded >= 0),
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, checkin_date)
);

-- ─── 7. Admin and platform data ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS llm_usage (
  id             BIGSERIAL     PRIMARY KEY,
  feature        VARCHAR(40)   NOT NULL,
  model          VARCHAR(80)   NOT NULL,
  user_id        UUID          REFERENCES user_accounts(id) ON DELETE SET NULL,
  input_tokens   INTEGER       NOT NULL DEFAULT 0,
  output_tokens  INTEGER       NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_llm_usage_created ON llm_usage(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_llm_usage_feature ON llm_usage(feature, created_at DESC);

CREATE TABLE IF NOT EXISTS currency_rates (
  code         CHAR(3)        PRIMARY KEY,
  -- Units of this currency per 1 INR.
  per_inr      NUMERIC(18,8)  NOT NULL CHECK (per_inr > 0),
  updated_at   TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);
INSERT INTO currency_rates (code, per_inr) VALUES
  ('INR', 1), ('USD', 0.0119), ('EUR', 0.0110), ('GBP', 0.0094), ('AED', 0.0437), ('SGD', 0.0160)
ON CONFLICT (code) DO NOTHING;

-- Jobs (for experts) or experts (for buyers) found off-platform by deeptech_ai's sourcing.
CREATE TABLE IF NOT EXISTS external_matches (
  id            UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id       UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  kind          VARCHAR(10)   NOT NULL CHECK (kind IN ('job', 'profile')),
  source        VARCHAR(40)   NOT NULL,
  source_url    TEXT          NOT NULL,
  title         TEXT          NOT NULL,
  organisation  TEXT,
  location      TEXT,
  summary       TEXT          NOT NULL DEFAULT '',
  score         NUMERIC(4,3)  NOT NULL CHECK (score BETWEEN 0 AND 1),
  status        VARCHAR(10)   NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'seen', 'dismissed')),
  found_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, source_url)
);
CREATE INDEX IF NOT EXISTS idx_external_matches_user ON external_matches(user_id, status, score DESC);
ALTER TABLE user_accounts ADD COLUMN IF NOT EXISTS external_match_optout BOOLEAN NOT NULL DEFAULT FALSE;

-- People found off-platform who asked not to be suggested (deeptech /public/external-optout).
CREATE TABLE IF NOT EXISTS external_optouts (
  id          UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  -- SHA-256 of the lower-cased email or profile URL; the value itself is not kept.
  value_hash  CHAR(64)      NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

-- Hourly contracts: time entries the expert logs and the buyer approves, and sprint work logs.
CREATE TABLE IF NOT EXISTS time_entries (
  id             UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  contract_id    VARCHAR(32)   NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  expert_id      UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  work_date      DATE          NOT NULL,
  minutes        INTEGER       NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  description    VARCHAR(2000) NOT NULL,
  status         VARCHAR(10)   NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected')),
  review_note    VARCHAR(1000),
  reviewed_by    UUID          REFERENCES user_accounts(id) ON DELETE SET NULL,
  submitted_at   TIMESTAMPTZ,
  reviewed_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_time_entries_contract ON time_entries(contract_id, work_date DESC);

CREATE TABLE IF NOT EXISTS work_logs (
  id             UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
  contract_id    VARCHAR(32)   NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  expert_id      UUID          NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  title          VARCHAR(200)  NOT NULL,
  summary        VARCHAR(4000) NOT NULL DEFAULT '',
  sprint_start   DATE,
  sprint_end     DATE,
  status         VARCHAR(10)   NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'finished')),
  finished_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_work_logs_contract ON work_logs(contract_id, created_at DESC);

-- Sign-in links (magic link) reuse auth_tokens.
ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_purpose_check;
ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_purpose_check
  CHECK (purpose IN ('verify_email', 'reset_password', 'magic_link'));
