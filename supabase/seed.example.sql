-- =========================================================================
-- OPTIONAL one-time seed: create the first admin + default tenant data.
--
-- This file is an EXAMPLE TEMPLATE — it is not run by the app and must not
-- contain real credentials. To bootstrap a fresh deployment:
--
-- 1. Generate a scrypt password hash in the exact format lib/password.ts
--    expects (`scrypt$<salt>$<key>`, 64-byte key):
--
--      node -e "const {randomBytes,scryptSync}=require('crypto');const s=randomBytes(16).toString('base64url');console.log('scrypt$'+s+'$'+scryptSync(process.argv[1],s,64).toString('base64url'))" 'your-strong-unique-password'
--
-- 2. Replace the placeholders below (email, phone, hash) and run this file
--    once in the Supabase SQL editor.
-- 3. Log in, verify, then delete/ignore this copy — never reuse the same
--    password anywhere else.
-- =========================================================================

INSERT INTO public.users (name, email, password, phone, plan, status, is_admin, session_version, expires_at)
VALUES
  (
    'المدير العام',
    'admin@YOUR_DOMAIN.example',
    '<PASTE_GENERATED_SCRYPT_HASH_HERE>',
    '01000000000',
    'lifetime',
    'active',
    true,
    0,
    now() + interval '3650 days'
  )
RETURNING id AS admin_id;

-- Default accounts/categories/settings for the admin tenant.
-- (Normal signups get the same defaults via lib/onboarding.ts.)
INSERT INTO public.accounts (user_id, name, opening_balance)
SELECT id, name, 0 FROM public.users, unnest(ARRAY['الكاش', 'البنك', 'فودافون كاش']) AS name
WHERE email = 'admin@YOUR_DOMAIN.example'
ON CONFLICT (user_id, name) DO NOTHING;

INSERT INTO public.categories (user_id, name, type, icon)
SELECT u.id, c.name, c.type, c.icon
FROM public.users u
CROSS JOIN (VALUES
  ('طعام ومشروبات', 'expense', 'Utensils'),
  ('مواصلات وبنزين', 'expense', 'Car'),
  ('فواتير والتزامات', 'expense', 'Receipt'),
  ('تسوق ومشتريات', 'expense', 'ShoppingBag'),
  ('صحة وعلاج', 'expense', 'HeartPulse'),
  ('ترفيه وخروجات', 'expense', 'Smile'),
  ('أخرى', 'expense', 'MoreHorizontal'),
  ('عمولة', 'income', 'Percent'),
  ('مرتب', 'income', 'Briefcase'),
  ('دخل إضافي', 'income', 'DollarSign')
) AS c(name, type, icon)
WHERE u.email = 'admin@YOUR_DOMAIN.example'
ON CONFLICT (user_id, name, type) DO NOTHING;
