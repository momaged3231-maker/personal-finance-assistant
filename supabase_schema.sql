-- =========================================================
-- Personal Finance Assistant - SaaS Multi-Tenant Database
-- منصة المساعد المالي اليومي - قاعدة بيانات SaaS متكاملة (Supabase PostgreSQL)
-- =========================================================

-- 1. Global System Settings (إعدادات المنظومة العامة والتحكم السحابي للمدير العام)
CREATE TABLE IF NOT EXISTS public.system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  description TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 2. Users Table (سجل مستخدمي الـ SaaS واشتراكاتهم)
CREATE TABLE IF NOT EXISTS public.users (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  -- No default password, ever. Every insert must supply a scrypt hash
  -- (see lib/password.ts) or a random unguessable hash for OAuth accounts.
  password TEXT NOT NULL,
  phone TEXT,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'monthly', 'semi-annual', 'annual', 'lifetime')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'pending', 'suspended')),
  is_admin BOOLEAN NOT NULL DEFAULT false,
  -- Bumped to invalidate all outstanding session cookies (lib/session.ts).
  session_version BIGINT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  device_id TEXT,
  is_blocked SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Ensure columns exist in case table was previously created
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS password TEXT;
ALTER TABLE public.users ALTER COLUMN password DROP DEFAULT;
-- One-time session invalidation for pre-migration databases, keyed on an
-- independent sentinel (NOT merely column existence — a database that ran
-- an earlier schema revision already has the column at DEFAULT 0 and must
-- still be migrated):
--   * no column yet          -> add it (DEFAULT 0), then raise existing users
--   * column exists, all 0s  -> raise the 0s (previously-migrated DB)
--   * column exists, some >0 -> raise only the 0s, keep legitimate bumps
--   * fresh install          -> CREATE TABLE above already has the column;
--                               no users exist yet, nothing to raise
-- Raising 0 -> 1 rejects every legacy cookie issued before this migration
-- (bare "id" payloads, treated as version 0 by lib/session.ts) — including
-- stolen ones. The sentinel row makes re-running this file a no-op forever
-- after, so new users (who legitimately start at DEFAULT 0) are never
-- bumped by a later re-run.
CREATE TABLE IF NOT EXISTS public.system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  description TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.system_settings WHERE key = 'session_version_migration_v1_applied'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'session_version'
    ) THEN
      ALTER TABLE public.users ADD COLUMN session_version BIGINT NOT NULL DEFAULT 0;
    END IF;
    UPDATE public.users SET session_version = 1 WHERE session_version = 0;
    INSERT INTO public.system_settings (key, value, description)
    VALUES (
      'session_version_migration_v1_applied',
      'true',
      'One-time migration: pre-existing users raised session_version 0 -> 1 so legacy (v0) cookies are rejected. Sentinel presence means do not re-run.'
    )
    ON CONFLICT (key) DO NOTHING;
  END IF;
END $$;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN DEFAULT false;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS is_blocked SMALLINT DEFAULT 0;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS plan TEXT DEFAULT 'free';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'active';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- 3. Accounts Table (حسابات كل مستخدم: كاش، بنك، محفظة، انستاباي)
CREATE TABLE IF NOT EXISTS public.accounts (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  opening_balance BIGINT NOT NULL DEFAULT 0, -- Stored in piastres (1 EGP = 100 piastres)
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT accounts_user_name_unique UNIQUE(user_id, name)
);

-- 4. Categories Table (تصنيفات المصروفات والدخل لكل مستخدم)
CREATE TABLE IF NOT EXISTS public.categories (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('expense', 'income')),
  icon TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT categories_user_name_type_unique UNIQUE (user_id, name, type)
);

-- 5. Transactions Table (المعاملات المالية اليومية الخاصة بالمستخدم)
CREATE TABLE IF NOT EXISTS public.transactions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
  amount BIGINT NOT NULL, -- Stored in piastres
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  account_id BIGINT NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  to_account_id BIGINT REFERENCES public.accounts(id) ON DELETE RESTRICT,
  date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  idempotency_key TEXT,
  CONSTRAINT transactions_amount_positive CHECK (amount > 0)
);
-- Idempotency: one saved transaction per (user, client-generated confirm key).
-- Tenant-scoped so identical keys from different users never collide.
CREATE UNIQUE INDEX IF NOT EXISTS transactions_user_idempotency_uidx
  ON public.transactions(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 6. User Settings Table (إعدادات المستخدم الخاصة: الراتب، رمز العملة، تفضيلات المساعد)
CREATE TABLE IF NOT EXISTS public.settings (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  CONSTRAINT settings_user_key_unique UNIQUE(user_id, key)
);

-- 7. Debts & Gam'eya Table (الجمعيات والديون الخاصة بكل مستخدم)
CREATE TABLE IF NOT EXISTS public.debts (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('gam_eya', 'i_owe', 'owed_to_me')),
  title TEXT NOT NULL,
  person_name TEXT,
  amount BIGINT NOT NULL, -- Stored in piastres
  paid_amount BIGINT NOT NULL DEFAULT 0, -- Stored in piastres
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT debts_amount_positive CHECK (amount > 0),
  CONSTRAINT debts_paid_nonnegative CHECK (paid_amount >= 0)
);

-- 8. Savings Goals Table (أهداف التوفير وصندوق الطوارئ للمستخدم)
CREATE TABLE IF NOT EXISTS public.savings_goals (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  target_amount BIGINT NOT NULL, -- in piastres
  current_amount BIGINT NOT NULL DEFAULT 0, -- in piastres
  target_date DATE,
  icon TEXT DEFAULT 'Target',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT savings_goals_target_positive CHECK (target_amount > 0),
  CONSTRAINT savings_goals_current_nonnegative CHECK (current_amount >= 0)
);

-- 9. Category Budgets Table (ميزانيات الفئات الشهرية للمستخدم)
CREATE TABLE IF NOT EXISTS public.category_budgets (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  monthly_limit BIGINT NOT NULL, -- in piastres
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT category_budgets_user_cat_unique UNIQUE(user_id, category),
  CONSTRAINT category_budgets_limit_positive CHECK (monthly_limit > 0)
);

-- 10. Recurring Bills Table (الفواتير المتكررة والتنبيهات)
CREATE TABLE IF NOT EXISTS public.recurring_bills (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,                    -- اسم الفاتورة: "كهرباء", "نت", "مدرسة"
  amount BIGINT NOT NULL,                -- المبلغ بالقرش
  category TEXT NOT NULL DEFAULT 'فواتير والتزامات',
  account_id BIGINT REFERENCES public.accounts(id) ON DELETE SET NULL, -- الحساب اللي يتدفع منه
  frequency TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('daily', 'weekly', 'monthly', 'quarterly', 'yearly')),
  day_of_month SMALLINT NOT NULL DEFAULT 1,  -- يوم الاستحقاق (1-28, أو 31 = آخر الشهر)
  next_due_date DATE NOT NULL,           -- أول استحقاق قادم
  end_date DATE,                         -- تاريخ انتهاء (اختياري)
  reminder_days SMALLINT NOT NULL DEFAULT 3, -- كم يوم قبل الاستحقاق يبعتله تذكير
  auto_pay BOOLEAN NOT NULL DEFAULT false,   -- هل يسجّل مصروف أوتوماتيك يوم الاستحقاق
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT recurring_bills_amount_positive CHECK (amount > 0)
);

CREATE INDEX IF NOT EXISTS idx_recurring_bills_user_due ON public.recurring_bills(user_id, next_due_date) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_recurring_bills_due_today ON public.recurring_bills(next_due_date) WHERE is_active;

-- 11. AI Messages Table (محادثات المساعد الذكي لكل مستخدم)
CREATE TABLE IF NOT EXISTS public.ai_messages (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  action_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 11. Blocked Devices Table (الأجهزة المحظورة في النظام)
CREATE TABLE IF NOT EXISTS public.blocked_devices (
  id BIGSERIAL PRIMARY KEY,
  device_id TEXT NOT NULL UNIQUE,
  ip_address TEXT,
  reason TEXT,
  blocked_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 12. Live Visitors Table (زوار الموقع والمنصة لايف)
CREATE TABLE IF NOT EXISTS public.live_visitors (
  session_id TEXT PRIMARY KEY,
  ip_address TEXT,
  device_info TEXT,
  page TEXT,
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 13. Subscription Requests Table (طلبات الاشتراك وتحويلات الأموال عبر انستاباي / فودافون كاش)
CREATE TABLE IF NOT EXISTS public.subscription_requests (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  amount_paid BIGINT NOT NULL, -- in piastres
  payment_method TEXT NOT NULL, -- 'instapay', 'vodafone_cash', 'fawry', 'card'
  transaction_ref TEXT,
  receipt_image TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT subscription_requests_amount_positive CHECK (amount_paid > 0)
);

-- 14. Marketing Leads Table (قائمة الإشعارات وقائمة الإطلاق التسويقية)
CREATE TABLE IF NOT EXISTS public.marketing_leads (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  goal TEXT,
  source TEXT NOT NULL DEFAULT 'waitlist' CHECK (source IN ('waitlist', 'signup', 'google')),
  user_id BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'subscribed' CHECK (status IN ('subscribed', 'opted_out', 'converted')),
  converted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 15. User Marketing Profiles Table (بيانات المشتركين لهدف التسويق المستقبلي)
CREATE TABLE IF NOT EXISTS public.user_marketing_profiles (
  user_id BIGINT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  primary_goal TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- =========================================================
-- Amount integrity checks for pre-existing databases
-- (fresh installs already get these from the CREATE TABLEs above).
-- NOTE: constraints are added NOT VALID on existing databases, so applying
-- this file never fails on legacy violating rows (zero/negative amounts from
-- the old unit-guessing bug) — but the checks DO enforce on every new/updated
-- row immediately. After running docs/data-audit.sql and cleaning the flagged
-- rows manually, run VALIDATE CONSTRAINT for each (listed in that file).
-- accounts.opening_balance intentionally has NO positivity check: a credit
-- account may legitimately open negative.
-- =========================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transactions_amount_positive') THEN
    ALTER TABLE public.transactions ADD CONSTRAINT transactions_amount_positive CHECK (amount > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'debts_amount_positive') THEN
    ALTER TABLE public.debts ADD CONSTRAINT debts_amount_positive CHECK (amount > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'debts_paid_nonnegative') THEN
    ALTER TABLE public.debts ADD CONSTRAINT debts_paid_nonnegative CHECK (paid_amount >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'savings_goals_target_positive') THEN
    ALTER TABLE public.savings_goals ADD CONSTRAINT savings_goals_target_positive CHECK (target_amount > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'savings_goals_current_nonnegative') THEN
    ALTER TABLE public.savings_goals ADD CONSTRAINT savings_goals_current_nonnegative CHECK (current_amount >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'category_budgets_limit_positive') THEN
    ALTER TABLE public.category_budgets ADD CONSTRAINT category_budgets_limit_positive CHECK (monthly_limit > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'recurring_bills_amount_positive') THEN
    ALTER TABLE public.recurring_bills ADD CONSTRAINT recurring_bills_amount_positive CHECK (amount > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'subscription_requests_amount_positive') THEN
    ALTER TABLE public.subscription_requests ADD CONSTRAINT subscription_requests_amount_positive CHECK (amount_paid > 0) NOT VALID;
  END IF;
END $$;

-- =========================================================
-- Performance Indexes
-- =========================================================
CREATE INDEX IF NOT EXISTS idx_transactions_user_date ON public.transactions(user_id, date);
CREATE INDEX IF NOT EXISTS idx_accounts_user ON public.accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_categories_user ON public.categories(user_id);
CREATE INDEX IF NOT EXISTS idx_debts_user ON public.debts(user_id);
CREATE INDEX IF NOT EXISTS idx_savings_goals_user ON public.savings_goals(user_id);
CREATE INDEX IF NOT EXISTS idx_ai_messages_user ON public.ai_messages(user_id);
CREATE INDEX IF NOT EXISTS idx_recurring_bills_user_due ON public.recurring_bills(user_id, next_due_date) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_recurring_bills_due_today ON public.recurring_bills(next_due_date) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_marketing_leads_source ON public.marketing_leads(source);

-- =========================================================
-- Account Balances View (أرصدة الحسابات الجارية)
-- Computes live balances from opening balances + transactions,
-- so the app no longer needs N+1 queries for the dashboard.
-- =========================================================
CREATE OR REPLACE VIEW public.account_balances WITH (security_invoker = true) AS
SELECT
  a.id AS account_id,
  a.user_id,
  a.name,
  a.opening_balance,
  a.opening_balance
    + COALESCE(SUM(
          CASE
            WHEN t.type = 'income' THEN t.amount
            WHEN t.type = 'expense' THEN -t.amount
            WHEN t.type = 'transfer' AND t.account_id = a.id THEN -t.amount
            WHEN t.type = 'transfer' AND t.to_account_id = a.id THEN t.amount
            ELSE 0
          END
        ), 0) AS balance
FROM public.accounts a
LEFT JOIN public.transactions t
  ON t.account_id = a.id OR t.to_account_id = a.id
GROUP BY a.id, a.user_id, a.name, a.opening_balance;

-- =========================================================
-- Row Level Security (RLS) & Policies
-- Access is restricted: the application talks to Postgres ONLY through
-- the Supabase service-role key (server-side in lib/supabase.ts), which
-- bypasses RLS. No anonymous/browser policies are granted here, so the
-- anon/publishable key cannot read or mutate any table if it is ever enabled.
-- =========================================================
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.debts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.savings_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blocked_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_visitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_marketing_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recurring_bills ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM authenticated;

-- =========================================================
-- Initial Seed Data: Super Admin & System Configuration
-- =========================================================

-- Super Admin Global Settings
INSERT INTO public.system_settings (key, value, description)
VALUES
  ('platform_name', 'مساعدك المالي الشخصي', 'اسم المنصة العام'),
  ('maintenance_mode', 'false', 'تفعيل وضع الصيانة وإيقاف الدخول مؤقتاً'),
  ('global_announcement', '', 'رسالة تنبيهية تظهر لجميع العملاء أعلى الشاشة'),
  ('pro_monthly_price', '149', 'سعر الاشتراك الشهري بالجنيه المصري'),
  ('pro_annual_price', '89', 'سعر الاشتراك السنوي الشهري بالجنيه المصري'),
  ('instapay_account', 'fintech@instapay', 'عنوان حساب انستاباي لاستقبال أموال الاشتراكات'),
  ('vodafone_cash_number', '01000000000', 'رقم فودافون كاش لتحويل الاشتراكات'),
  ('free_ai_daily_limit', '15', 'الحد الأقصى لرسائل الذكاء الاصطناعي اليومية للمستخدم المجاني')
ON CONFLICT (key) DO NOTHING;

-- NOTE: no admin user is seeded here anymore. Create the first admin
-- manually, once, from supabase/seed.example.sql with a freshly generated
-- scrypt password hash. A hardcoded known password in this file would be a
-- permanent backdoor on every fresh deploy.

-- 20. Knowledge Base (قاعدة معرفة المساعد — RAG ببحث Postgres النصي المجاني)
CREATE TABLE IF NOT EXISTS public.knowledge_docs (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  source TEXT,
  created_by BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  -- Provenance (PR-36): which original file/version, when reviewed, when
  -- valid, and which older edition this one replaces (superseded docs are
  -- excluded from retrieval; expired docs rank below current ones).
  document_ref TEXT,
  original_filename TEXT,
  version TEXT,
  review_date DATE,
  effective_from DATE,
  effective_until DATE,
  supersedes_id BIGINT REFERENCES public.knowledge_docs(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS public.knowledge_chunks (
  id BIGSERIAL PRIMARY KEY,
  doc_id BIGINT NOT NULL REFERENCES public.knowledge_docs(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  content_tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);
ALTER TABLE public.knowledge_docs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.knowledge_chunks ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_tsv ON public.knowledge_chunks USING gin(content_tsv);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_doc ON public.knowledge_chunks(doc_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_docs_supersedes ON public.knowledge_docs(supersedes_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_docs_effective_until ON public.knowledge_docs(effective_until);

-- Ranked retrieval (PR-36): ts_rank relevance first, current & unexpired
-- editions before expired ones, superseded editions excluded entirely.
-- Ties break by effective/review date, then ingestion recency.
CREATE OR REPLACE FUNCTION public.search_knowledge_chunks(p_tsquery TEXT, p_limit INT DEFAULT 4)
RETURNS TABLE(
  chunk_id BIGINT, doc_id BIGINT, title TEXT, source TEXT, document_ref TEXT,
  version TEXT, original_filename TEXT, review_date DATE, effective_from DATE,
  effective_until DATE, is_current BOOLEAN, is_expired BOOLEAN, rel_rank REAL, content TEXT
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH q AS (SELECT to_tsquery('simple', p_tsquery) AS query)
  SELECT
    c.id, d.id, d.title, d.source, d.document_ref, d.version, d.original_filename,
    d.review_date, d.effective_from, d.effective_until,
    NOT EXISTS (SELECT 1 FROM public.knowledge_docs n WHERE n.supersedes_id = d.id),
    (d.effective_until IS NOT NULL AND d.effective_until < CURRENT_DATE),
    ts_rank(c.content_tsv, q.query)::REAL,
    c.content
  FROM public.knowledge_chunks c
  JOIN public.knowledge_docs d ON d.id = c.doc_id
  CROSS JOIN q
  WHERE q.query IS NOT NULL
    AND c.content_tsv @@ q.query
    AND NOT EXISTS (SELECT 1 FROM public.knowledge_docs n WHERE n.supersedes_id = d.id)
  ORDER BY
    (CASE WHEN d.effective_until IS NOT NULL AND d.effective_until < CURRENT_DATE THEN 1 ELSE 0 END) ASC,
    ts_rank(c.content_tsv, q.query) DESC,
    COALESCE(d.effective_from, d.review_date, d.created_at::DATE) DESC NULLS LAST,
    d.created_at DESC,
    c.id ASC
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit,4), 20));
$$;
REVOKE ALL ON FUNCTION public.search_knowledge_chunks(TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_knowledge_chunks(TEXT, INT) TO service_role;

-- 21b. Mobile sessions (PR-41 prototype, Gate 1 — NOT applied to prod yet):
-- one row per device login; refresh tokens stored ONLY as SHA-256 hashes;
-- rotation marks the predecessor revoked (replaced_by_id) and reuse of a
-- revoked token revokes the whole family. session_version snapshot links
-- the row to the global invalidation mechanism (password change/logout-all).
CREATE TABLE IF NOT EXISTS public.mobile_sessions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  device_id TEXT,
  family_id TEXT NOT NULL,
  refresh_token_hash TEXT NOT NULL,
  session_version INT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  replaced_by_id BIGINT REFERENCES public.mobile_sessions(id) ON DELETE SET NULL,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);
CREATE UNIQUE INDEX IF NOT EXISTS mobile_sessions_refresh_hash_uindex
  ON public.mobile_sessions(refresh_token_hash);
CREATE INDEX IF NOT EXISTS idx_mobile_sessions_user ON public.mobile_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_mobile_sessions_family ON public.mobile_sessions(family_id);
ALTER TABLE public.mobile_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mobile_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.mobile_sessions TO service_role;

-- Atomic refresh rotation (PR-42): one transaction, FOR UPDATE row lock.
-- Concurrent refreshes with the same token serialize; exactly ONE
-- successor row can be minted. Decisions: rotate | missing | reuse
-- (family revoked) | expired | device_mismatch | version_mismatch.
CREATE OR REPLACE FUNCTION public.rotate_mobile_session(
  p_old_hash TEXT, p_new_hash TEXT, p_new_expires TIMESTAMPTZ, p_presented_device_id TEXT
)
RETURNS TABLE(decision TEXT, user_id BIGINT, family_id TEXT, session_version INT, new_id BIGINT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_row record;
  v_user_version INT;
  v_new_id BIGINT;
BEGIN
  SELECT * INTO v_row FROM public.mobile_sessions
   WHERE refresh_token_hash = p_old_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'missing'::TEXT, NULL::BIGINT, NULL::TEXT, NULL::INT, NULL::BIGINT;
    RETURN;
  END IF;
  IF v_row.revoked_at IS NOT NULL THEN
    UPDATE public.mobile_sessions SET revoked_at = now()
     WHERE mobile_sessions.family_id = v_row.family_id AND mobile_sessions.revoked_at IS NULL;
    RETURN QUERY SELECT 'reuse'::TEXT, v_row.user_id, v_row.family_id, v_row.session_version, NULL::BIGINT;
    RETURN;
  END IF;
  IF v_row.expires_at <= now() THEN
    UPDATE public.mobile_sessions SET revoked_at = now() WHERE id = v_row.id;
    RETURN QUERY SELECT 'expired'::TEXT, v_row.user_id, v_row.family_id, v_row.session_version, NULL::BIGINT;
    RETURN;
  END IF;
  IF p_presented_device_id IS NULL OR v_row.device_id IS NULL OR p_presented_device_id <> v_row.device_id THEN
    RETURN QUERY SELECT 'device_mismatch'::TEXT, v_row.user_id, v_row.family_id, v_row.session_version, NULL::BIGINT;
    RETURN;
  END IF;
  SELECT session_version INTO v_user_version FROM public.users WHERE id = v_row.user_id;
  IF NOT FOUND OR COALESCE(v_user_version, 0) <> v_row.session_version THEN
    UPDATE public.mobile_sessions SET revoked_at = now() WHERE id = v_row.id;
    RETURN QUERY SELECT 'version_mismatch'::TEXT, v_row.user_id, v_row.family_id, v_row.session_version, NULL::BIGINT;
    RETURN;
  END IF;
  INSERT INTO public.mobile_sessions(user_id, device_id, family_id, refresh_token_hash, session_version, expires_at)
  VALUES (v_row.user_id, v_row.device_id, v_row.family_id, p_new_hash, v_row.session_version, p_new_expires)
  RETURNING id INTO v_new_id;
  UPDATE public.mobile_sessions
     SET revoked_at = now(), replaced_by_id = v_new_id, last_used_at = now()
   WHERE id = v_row.id;
  RETURN QUERY SELECT 'rotate'::TEXT, v_row.user_id, v_row.family_id, v_row.session_version, v_new_id;
END;
$$;
REVOKE ALL ON FUNCTION public.rotate_mobile_session(TEXT, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rotate_mobile_session(TEXT, TEXT, TIMESTAMPTZ, TEXT) TO service_role;

-- 21. Long-term Memory Summaries (ملخصات متجددة لذاكرة المساعد طويلة المدى)
CREATE TABLE IF NOT EXISTS public.ai_memory_summaries (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  up_to_message_id BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT ai_memory_summaries_user_unique UNIQUE(user_id)
);
ALTER TABLE public.ai_memory_summaries ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS idx_ai_memory_summaries_user ON public.ai_memory_summaries(user_id);

-- =========================================================
-- Platform roles & audit (Tenant Isolation Phase 3)
-- platform_role is ORTHOGONAL to tenant subscription plan: a paying customer
-- holds no platform role; a platform role grants nothing inside tenant data
-- except via governed impersonation. Legacy is_admin=true resolves to
-- super_admin in app code until rows are migrated (RPCs keep the two in sync
-- for role changes).
-- =========================================================
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS platform_role TEXT
  CHECK (platform_role IN ('super_admin', 'support_admin', 'billing_admin', 'readonly_admin'));

CREATE TABLE IF NOT EXISTS public.audit_log (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
  actor_role TEXT,
  action TEXT NOT NULL,
  target_table TEXT,
  target_id BIGINT,
  target_user_id BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
  reason TEXT,
  before_data JSONB,
  after_data JSONB,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor_created ON public.audit_log(actor_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_target_created ON public.audit_log(target_user_id, created_at DESC);
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

-- Resolve the actor's effective platform role, or NULL when the account is
-- missing, blocked/suspended/expired, or its paid plan is past expiry.
CREATE OR REPLACE FUNCTION public.platform_resolve_role(p_actor_id bigint)
RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE v_actor public.users%ROWTYPE;
BEGIN
  SELECT * INTO v_actor FROM public.users WHERE id = p_actor_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_actor.is_blocked = 1 OR v_actor.status IN ('suspended', 'expired') THEN RETURN NULL; END IF;
  IF v_actor.plan IN ('monthly', 'semi-annual', 'annual') AND v_actor.expires_at IS NOT NULL AND v_actor.expires_at <= now() THEN RETURN NULL; END IF;
  RETURN coalesce(v_actor.platform_role, CASE WHEN v_actor.is_admin THEN 'super_admin' END);
END $$;

-- Atomic admin mutation: subscription change + audit row in ONE transaction.
CREATE OR REPLACE FUNCTION public.admin_update_subscription(
  p_actor_id bigint, p_target_user_id bigint, p_plan text, p_status text,
  p_expires_at timestamptz, p_reason text, p_ip text
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_role text; v_before jsonb; v_after jsonb;
BEGIN
  v_role := public.platform_resolve_role(p_actor_id);
  IF v_role IS NULL OR v_role NOT IN ('super_admin', 'billing_admin') THEN
    RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: subscription update requires super_admin/billing_admin';
  END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: reason required'; END IF;
  IF p_plan NOT IN ('free', 'monthly', 'semi-annual', 'annual', 'lifetime') THEN
    RAISE EXCEPTION 'INVALID_SUBSCRIPTION_INPUT: invalid plan %', p_plan;
  END IF;
  IF p_status NOT IN ('active', 'pending', 'expired', 'suspended') THEN
    RAISE EXCEPTION 'INVALID_SUBSCRIPTION_INPUT: invalid status %', p_status;
  END IF;
  IF p_plan IN ('monthly', 'semi-annual', 'annual') AND p_status = 'active'
     AND (p_expires_at IS NULL OR p_expires_at <= now()) THEN
    RAISE EXCEPTION 'INVALID_SUBSCRIPTION_INPUT: active paid plan requires a future expiry';
  END IF;
  SELECT jsonb_build_object('plan', plan, 'status', status, 'expires_at', expires_at)
    INTO v_before FROM public.users WHERE id = p_target_user_id;
  IF v_before IS NULL THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: target user not found'; END IF;
  UPDATE public.users SET plan = p_plan, status = p_status, expires_at = p_expires_at WHERE id = p_target_user_id;
  v_after := jsonb_build_object('plan', p_plan, 'status', p_status, 'expires_at', p_expires_at);
  INSERT INTO public.audit_log (actor_user_id, actor_role, action, target_table, target_id, target_user_id, reason, before_data, after_data, ip_address)
  VALUES (p_actor_id, v_role, 'subscription_update', 'users', p_target_user_id, p_target_user_id, p_reason, v_before, v_after, p_ip);
  RETURN v_after;
END $$;

-- Atomic: block/unblock (+ session bump on block, device-block sync) + audit.
CREATE OR REPLACE FUNCTION public.admin_set_blocked(
  p_actor_id bigint, p_target_user_id bigint, p_blocked boolean, p_reason text, p_ip text
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_role text; v_before jsonb; v_after jsonb; v_device text;
BEGIN
  v_role := public.platform_resolve_role(p_actor_id);
  IF v_role IS NULL OR v_role NOT IN ('super_admin', 'support_admin') THEN
    RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: block requires super_admin/support_admin';
  END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: reason required'; END IF;
  SELECT jsonb_build_object('is_blocked', is_blocked, 'status', status) INTO v_before FROM public.users WHERE id = p_target_user_id;
  IF v_before IS NULL THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: target user not found'; END IF;
  SELECT device_id INTO v_device FROM public.users WHERE id = p_target_user_id;
  UPDATE public.users
  SET is_blocked = CASE WHEN p_blocked THEN 1 ELSE 0 END,
      session_version = CASE WHEN p_blocked THEN session_version + 1 ELSE session_version END
  WHERE id = p_target_user_id;
  IF v_device IS NOT NULL THEN
    IF p_blocked THEN
      INSERT INTO public.blocked_devices (device_id, ip_address, reason)
      VALUES (v_device, p_ip, p_reason)
      ON CONFLICT (device_id) DO UPDATE SET reason = EXCLUDED.reason, ip_address = EXCLUDED.ip_address, blocked_at = now();
    ELSE
      DELETE FROM public.blocked_devices WHERE device_id = v_device;
    END IF;
  END IF;
  v_after := jsonb_build_object('is_blocked', CASE WHEN p_blocked THEN 1 ELSE 0 END);
  INSERT INTO public.audit_log (actor_user_id, actor_role, action, target_table, target_id, target_user_id, reason, before_data, after_data, ip_address)
  VALUES (p_actor_id, v_role, 'block_user', 'users', p_target_user_id, p_target_user_id, p_reason, v_before, v_after, p_ip);
  RETURN v_after;
END $$;

-- Atomic: password reset (hash precomputed by app) + session bump + audit.
-- Password material is NEVER written to the audit log.
CREATE OR REPLACE FUNCTION public.admin_reset_password(
  p_actor_id bigint, p_target_user_id bigint, p_new_password_hash text, p_reason text, p_ip text
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_role text; v_before jsonb; v_after jsonb;
BEGIN
  v_role := public.platform_resolve_role(p_actor_id);
  IF v_role IS NULL OR v_role <> 'super_admin' THEN
    RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: password reset requires super_admin';
  END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: reason required'; END IF;
  SELECT jsonb_build_object('password', '[redacted]', 'session_version', session_version) INTO v_before FROM public.users WHERE id = p_target_user_id;
  IF v_before IS NULL THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: target user not found'; END IF;
  UPDATE public.users SET password = p_new_password_hash, session_version = session_version + 1 WHERE id = p_target_user_id;
  v_after := jsonb_build_object('password', '[redacted]', 'session_version', (v_before ->> 'session_version')::bigint + 1);
  INSERT INTO public.audit_log (actor_user_id, actor_role, action, target_table, target_id, target_user_id, reason, before_data, after_data, ip_address)
  VALUES (p_actor_id, v_role, 'reset_password', 'users', p_target_user_id, p_target_user_id, p_reason, v_before, v_after, p_ip);
  RETURN v_after;
END $$;

-- Atomic: platform role change (+ legacy is_admin sync) + audit.
-- Guards: cannot change own role; cannot demote/remove the last super admin.
CREATE OR REPLACE FUNCTION public.admin_set_platform_role(
  p_actor_id bigint, p_target_user_id bigint, p_role text, p_reason text, p_ip text
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_role text; v_before jsonb; v_after jsonb; v_target_role text; v_super_count int;
BEGIN
  -- Serialize ALL platform-role changes in this transaction (Phase 3.1/F10):
  -- the last-super-admin count check below must be re-read AFTER acquiring
  -- the lock, otherwise two concurrent demotions can both observe count=2
  -- and jointly leave zero super admins. Resolving the actor AFTER the lock
  -- also re-validates the actor against any just-committed role change.
  PERFORM pg_advisory_xact_lock(724001);
  v_role := public.platform_resolve_role(p_actor_id);
  IF v_role IS NULL OR v_role <> 'super_admin' THEN
    RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: role management requires super_admin';
  END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: reason required'; END IF;
  IF p_actor_id = p_target_user_id THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: cannot change own platform role'; END IF;
  IF p_role IS NOT NULL AND p_role NOT IN ('super_admin', 'support_admin', 'billing_admin', 'readonly_admin') THEN
    RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: invalid platform role';
  END IF;
  SELECT coalesce(platform_role, CASE WHEN is_admin THEN 'super_admin' END) INTO v_target_role FROM public.users WHERE id = p_target_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: target user not found'; END IF;
  v_before := jsonb_build_object('platform_role', v_target_role);
  IF v_target_role = 'super_admin' AND coalesce(p_role, '') <> 'super_admin' THEN
    SELECT count(*) INTO v_super_count FROM public.users
    WHERE coalesce(platform_role, CASE WHEN is_admin THEN 'super_admin' END) = 'super_admin';
    IF v_super_count <= 1 THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: cannot remove the last super_admin'; END IF;
  END IF;
  UPDATE public.users SET platform_role = p_role, is_admin = (p_role IS NOT NULL) WHERE id = p_target_user_id;
  v_after := jsonb_build_object('platform_role', p_role);
  INSERT INTO public.audit_log (actor_user_id, actor_role, action, target_table, target_id, target_user_id, reason, before_data, after_data, ip_address)
  VALUES (p_actor_id, v_role, 'set_platform_role', 'users', p_target_user_id, p_target_user_id, p_reason, v_before, v_after, p_ip);
  RETURN v_after;
END $$;

-- Atomic: platform system-setting change + audit (secret-like values redacted in audit).
CREATE OR REPLACE FUNCTION public.admin_update_system_setting(
  p_actor_id bigint, p_key text, p_value text, p_description text, p_reason text, p_ip text
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_role text; v_before text; v_after jsonb; v_secret boolean;
BEGIN
  v_role := public.platform_resolve_role(p_actor_id);
  IF v_role IS NULL OR v_role <> 'super_admin' THEN
    RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: system settings require super_admin';
  END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: reason required'; END IF;
  SELECT value INTO v_before FROM public.system_settings WHERE key = p_key;
  INSERT INTO public.system_settings (key, value, description, updated_at)
  VALUES (p_key, p_value, p_description, now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, description = EXCLUDED.description, updated_at = now();
  v_secret := (p_key ~* '(key|secret|token|password)') OR p_key = 'ai_fallbacks';
  v_after := jsonb_build_object('key', p_key, 'value', CASE WHEN v_secret THEN '[redacted]' ELSE p_value END);
  INSERT INTO public.audit_log (actor_user_id, actor_role, action, target_table, target_id, reason, before_data, after_data, ip_address)
  VALUES (p_actor_id, v_role, 'update_system_setting', 'system_settings', NULL, p_reason,
    jsonb_build_object('key', p_key, 'value', CASE WHEN v_secret THEN '[redacted]' ELSE v_before END), v_after, p_ip);
  RETURN v_after;
END $$;

REVOKE ALL ON FUNCTION public.platform_resolve_role(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.platform_resolve_role(bigint) TO service_role;
REVOKE ALL ON FUNCTION public.admin_update_subscription(bigint, bigint, text, text, timestamptz, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_subscription(bigint, bigint, text, text, timestamptz, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.admin_set_blocked(bigint, bigint, boolean, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_blocked(bigint, bigint, boolean, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.admin_reset_password(bigint, bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_reset_password(bigint, bigint, text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.admin_set_platform_role(bigint, bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_platform_role(bigint, bigint, text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.admin_update_system_setting(bigint, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_system_setting(bigint, text, text, text, text, text) TO service_role;

-- Atomic device block/unblock + audit (Phase 3.1 / F8): previously two
-- separate calls (mutate, then audit) could leave a block without a record.
CREATE OR REPLACE FUNCTION public.admin_block_device(
  p_actor_id bigint, p_device_id text, p_ip text, p_reason text
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_role text;
BEGIN
  v_role := public.platform_resolve_role(p_actor_id);
  IF v_role IS NULL OR v_role NOT IN ('super_admin', 'support_admin') THEN
    RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: device block requires super_admin/support_admin';
  END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: reason required'; END IF;
  IF coalesce(trim(p_device_id), '') = '' THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: device_id required'; END IF;
  INSERT INTO public.blocked_devices (device_id, ip_address, reason)
  VALUES (p_device_id, p_ip, p_reason)
  ON CONFLICT (device_id) DO UPDATE SET reason = EXCLUDED.reason, ip_address = EXCLUDED.ip_address, blocked_at = now();
  INSERT INTO public.audit_log (actor_user_id, actor_role, action, target_table, reason, after_data, ip_address)
  VALUES (p_actor_id, v_role, 'block_device', 'blocked_devices', p_reason,
    jsonb_build_object('device_id', p_device_id, 'ip_address', p_ip), p_ip);
  RETURN jsonb_build_object('device_id', p_device_id, 'blocked', true);
END $$;

CREATE OR REPLACE FUNCTION public.admin_unblock_device(
  p_actor_id bigint, p_device_id text, p_reason text, p_ip text
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_role text;
BEGIN
  v_role := public.platform_resolve_role(p_actor_id);
  IF v_role IS NULL OR v_role NOT IN ('super_admin', 'support_admin') THEN
    RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: device unblock requires super_admin/support_admin';
  END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'PLATFORM_ACCESS_DENIED: reason required'; END IF;
  DELETE FROM public.blocked_devices WHERE device_id = p_device_id;
  INSERT INTO public.audit_log (actor_user_id, actor_role, action, target_table, reason, after_data, ip_address)
  VALUES (p_actor_id, v_role, 'unblock_device', 'blocked_devices', p_reason,
    jsonb_build_object('device_id', p_device_id), p_ip);
  RETURN jsonb_build_object('device_id', p_device_id, 'blocked', false);
END $$;

REVOKE ALL ON FUNCTION public.admin_block_device(bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_block_device(bigint, text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.admin_unblock_device(bigint, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_unblock_device(bigint, text, text, text) TO service_role;

-- =========================================================
-- Final grant lockdown (Tenant Isolation Phase 2 / F1)
-- Production drift showed anon/authenticated grants re-appearing (objects
-- created after the mid-file REVOKEs + Supabase default privileges), and the
-- account_balances view ran as its postgres owner without security_invoker,
-- exposing all tenants' balances to the publishable key via the Data API.
-- Re-assert revokes at END of file (covers every object above) and stop
-- default privileges from re-granting on future objects. The app accesses
-- data exclusively via service_role (bypasses RLS/grants), so this does not
-- affect application traffic.
-- =========================================================
ALTER VIEW public.account_balances SET (security_invoker = true);
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
