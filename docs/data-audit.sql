-- =========================================================================
-- P0 data audit (READ-ONLY — every statement below is a SELECT).
--
-- Run this BEFORE applying the updated supabase_schema.sql constraints'
-- VALIDATE step, on a copy/staging database first. It finds:
--   1. Rows that violate the new positive-amount checks (the constraints are
--      added NOT VALID, so they already enforce on new writes; these SELECTs
--      find the legacy rows to clean manually).
--   2. Candidates possibly corrupted by the pre-P0 unit-guessing bug
--      (amount > 1000 treated as piastres): an intended EGP amount X > 1000
--      was stored as X piastres (= X/100 EGP). Such rows are positive, pass
--      the checks, and CANNOT be detected or auto-fixed reliably — query 5
--      lists plausible candidates for manual review against source documents
--      (receipts, bank statements). Never bulk-update from this list alone.
-- =========================================================================

-- 1) Hard violations per money table (must be zero before VALIDATE):
SELECT 'transactions' AS tbl, count(*) FROM public.transactions WHERE amount <= 0
UNION ALL SELECT 'debts.amount', count(*) FROM public.debts WHERE amount <= 0
UNION ALL SELECT 'debts.paid', count(*) FROM public.debts WHERE paid_amount < 0
UNION ALL SELECT 'debts.paid>amount', count(*) FROM public.debts WHERE paid_amount > amount
UNION ALL SELECT 'savings_goals.target', count(*) FROM public.savings_goals WHERE target_amount <= 0
UNION ALL SELECT 'savings_goals.current', count(*) FROM public.savings_goals WHERE current_amount < 0
UNION ALL SELECT 'category_budgets.limit', count(*) FROM public.category_budgets WHERE monthly_limit <= 0
UNION ALL SELECT 'recurring_bills.amount', count(*) FROM public.recurring_bills WHERE amount <= 0
UNION ALL SELECT 'subscription_requests', count(*) FROM public.subscription_requests WHERE amount_paid <= 0;

-- 2) Detail rows for query 1's nonzero buckets (spot-check before fixing):
SELECT id, user_id, type, amount, description, date FROM public.transactions WHERE amount <= 0 LIMIT 50;
SELECT id, user_id, type, amount, paid_amount FROM public.debts WHERE amount <= 0 OR paid_amount < 0 OR paid_amount > amount LIMIT 50;

-- 3) Draft subscriptions possibly granted without payment before P0.3
--    (paid plan + active + created by self-serve signup): review each one;
--    confirm payment or downgrade to free with proper expires_at handling.
SELECT id, email, plan, status, expires_at, created_at
FROM public.users
WHERE plan IN ('monthly', 'semi-annual', 'annual') AND status = 'active'
ORDER BY created_at;

-- 4) Admin seed accounts from the old schema (known-password admin):
SELECT id, email, plan, is_admin, created_at FROM public.users WHERE email = 'admin@fintech.eg';

-- 5) POSSIBLE unit-bug corruption candidates (manual review ONLY):
--    Expenses/income whose stored value reads as 10..1000 EGP could be
--    corrupted 1,000..100,000 EGP entries. Cross-check against receipts.
SELECT id, user_id, type, amount AS stored_piastres,
       (amount / 100.0) AS displayed_egp,
       (amount * 100) AS piastres_if_was_egp_over_1000,
       description, category, date
FROM public.transactions
WHERE type IN ('income', 'expense') AND amount > 1000 AND amount <= 100000
ORDER BY date DESC
LIMIT 200;

-- =========================================================================
-- After cleaning every flagged row MANUALLY (and verifying amounts against
-- source documents), validate the NOT VALID constraints:
--
--   ALTER TABLE public.transactions         VALIDATE CONSTRAINT transactions_amount_positive;
--   ALTER TABLE public.debts                VALIDATE CONSTRAINT debts_amount_positive;
--   ALTER TABLE public.debts                VALIDATE CONSTRAINT debts_paid_nonnegative;
--   ALTER TABLE public.savings_goals        VALIDATE CONSTRAINT savings_goals_target_positive;
--   ALTER TABLE public.savings_goals        VALIDATE CONSTRAINT savings_goals_current_nonnegative;
--   ALTER TABLE public.category_budgets     VALIDATE CONSTRAINT category_budgets_limit_positive;
--   ALTER TABLE public.recurring_bills      VALIDATE CONSTRAINT recurring_bills_amount_positive;
--   ALTER TABLE public.subscription_requests VALIDATE CONSTRAINT subscription_requests_amount_positive;
-- =========================================================================
