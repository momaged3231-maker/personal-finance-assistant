-- Sahby Android prototype — ISOLATED environment schema (PR-41/42).
-- Apply ONLY to a dedicated prototype Supabase project via
-- setup-prototype-env.mjs. NEVER apply to production.
-- Chunks are split by the setup script on "-- @@" markers.

-- @@users
CREATE TABLE IF NOT EXISTS public.users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password TEXT,
  name TEXT,
  phone TEXT,
  plan TEXT DEFAULT 'free',
  status TEXT DEFAULT 'active',
  expires_at TIMESTAMPTZ,
  is_admin BOOLEAN DEFAULT false,
  platform_role TEXT,
  is_blocked BOOLEAN DEFAULT false,
  session_version INT DEFAULT 0,
  device_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ
);

-- @@accounts
CREATE TABLE IF NOT EXISTS public.accounts (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  opening_balance BIGINT DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- @@transactions
CREATE TABLE IF NOT EXISTS public.transactions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  amount BIGINT NOT NULL,
  description TEXT,
  category TEXT,
  account_id BIGINT,
  to_account_id BIGINT,
  date DATE NOT NULL,
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS transactions_user_idempotency_uidx
  ON public.transactions(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- @@categories
CREATE TABLE IF NOT EXISTS public.categories (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT,
  icon TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- @@category_budgets
CREATE TABLE IF NOT EXISTS public.category_budgets (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  monthly_limit BIGINT DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(user_id, category)
);

-- @@settings
CREATE TABLE IF NOT EXISTS public.settings (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT,
  UNIQUE(user_id, key)
);

-- @@system_settings
CREATE TABLE IF NOT EXISTS public.system_settings (
  id BIGSERIAL PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,
  value TEXT,
  description TEXT,
  updated_at TIMESTAMPTZ
);

-- @@blocked_devices
CREATE TABLE IF NOT EXISTS public.blocked_devices (
  id BIGSERIAL PRIMARY KEY,
  device_id TEXT NOT NULL,
  reason TEXT,
  created_by BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- @@ai_messages
CREATE TABLE IF NOT EXISTS public.ai_messages (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- @@mobile_sessions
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mobile_sessions_refresh_hash_uindex
  ON public.mobile_sessions(refresh_token_hash);
CREATE INDEX IF NOT EXISTS idx_mobile_sessions_user ON public.mobile_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_mobile_sessions_family ON public.mobile_sessions(family_id);

-- @@rotate_rpc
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
  SELECT u.session_version INTO v_user_version FROM public.users u WHERE u.id = v_row.user_id;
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

-- @@grants
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blocked_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mobile_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO service_role;
REVOKE ALL ON FUNCTION public.rotate_mobile_session(TEXT, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rotate_mobile_session(TEXT, TEXT, TIMESTAMPTZ, TEXT) TO service_role;
