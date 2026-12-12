-- =========================================================================
-- Sahby — approved production correction (3 rows ONLY)
--
-- DO NOT RUN without explicit owner go-ahead for PRODUCTION. This script was
-- rehearsed verbatim against an isolated replica restored from the pre-fix
-- backup (8/8 checks: guards, rowcounts, log, unchanged balances/columns).
--
-- Safety properties:
-- * Single transaction: any guard failure raises and rolls EVERYTHING back,
--   including the correction log inserts.
-- * Each UPDATE is guarded by id + user_id + EXACT old value. Exactly 1 row
--   must match per statement, otherwise the whole transaction aborts.
-- * Only the approved column per row is touched.
-- * Every correction writes its old/new values into data_corrections_log
--   inside the SAME transaction — no undocumented changes.
-- * Ambiguous rows are deliberately NOT included (see docs/data-audit.sql).
-- =========================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.data_corrections_log (
  id BIGSERIAL PRIMARY KEY,
  table_name TEXT NOT NULL,
  row_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  column_name TEXT NOT NULL,
  old_value BIGINT NOT NULL,
  new_value BIGINT NOT NULL,
  reason TEXT NOT NULL,
  corrected_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);
ALTER TABLE public.data_corrections_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.data_corrections_log FROM anon;
REVOKE ALL ON public.data_corrections_log FROM authenticated;

DO $$
DECLARE
  n int;
BEGIN
  -- debts #12 (user 20): laptop installment owed to me — intended 4,000 EGP
  UPDATE public.debts SET amount = 400000
  WHERE id = 12 AND user_id = 20 AND amount = 4000;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'guard failed: debts#12 expected 1 row, got %', n; END IF;
  INSERT INTO public.data_corrections_log (table_name, row_id, user_id, column_name, old_value, new_value, reason)
  VALUES ('debts', 12, 20, 'amount', 4000, 400000,
    'قسط لابتوب: المقصود 4000 جنيه (قرائن الوصف والغرض)');

  -- debts #13 (user 23): phone installment — intended 2,500 EGP
  -- (corroborated by the same user's recurring bill قسط موبيل stored correctly at 250000)
  UPDATE public.debts SET amount = 250000
  WHERE id = 13 AND user_id = 23 AND amount = 2500;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'guard failed: debts#13 expected 1 row, got %', n; END IF;
  INSERT INTO public.data_corrections_log (table_name, row_id, user_id, column_name, old_value, new_value, reason)
  VALUES ('debts', 13, 23, 'amount', 2500, 250000,
    'قسط تلفون: المقصود 2500 جنيه (قرينة فاتورة قسط موبيل لنفس المستخدم)');

  -- savings_goals #4 (user 20): emergency fund target — intended 20,000 EGP
  UPDATE public.savings_goals SET target_amount = 2000000
  WHERE id = 4 AND user_id = 20 AND target_amount = 20000;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'guard failed: savings_goals#4 expected 1 row, got %', n; END IF;
  INSERT INTO public.data_corrections_log (table_name, row_id, user_id, column_name, old_value, new_value, reason)
  VALUES ('savings_goals', 4, 20, 'target_amount', 20000, 2000000,
    'صندوق طوارئ: المقصود 20000 جنيه (هدف طوارئ غير واقعي بـ200)');
END $$;

COMMIT;

-- Post-checks (run separately, read-only):
--   SELECT * FROM public.data_corrections_log ORDER BY id;
--   SELECT id, user_id, amount, paid_amount FROM public.debts WHERE id IN (12,13);
--   SELECT id, user_id, target_amount, current_amount FROM public.savings_goals WHERE id = 4;
-- VALIDATE only after ALL violating rows are handled (budgets limit=0 rows are
-- intentionally preserved for now, so category_budgets stays NOT VALID):
--   ALTER TABLE public.transactions VALIDATE CONSTRAINT transactions_amount_positive;
--   ...plus the other non-budget constraints listed in docs/data-audit.sql.
