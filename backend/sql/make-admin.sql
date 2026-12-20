-- =====================================================================================
-- digi: make someone an admin
-- =====================================================================================
-- Admins review requests to host events and can approve or remove organizers. There is deliberately no button or
-- sign-up form that makes an admin: it is done here, by you, in the Supabase SQL editor.
--
-- 1. Run backend/sql/supabase-setup.sql first (it creates the roles).
-- 2. The person must already have an account: register on the site with the address below.
-- 3. Supabase dashboard -> SQL Editor -> New query -> paste this -> Run.
--
-- It is safe to run again. To make a different person an admin, change the address.
-- =====================================================================================

select public.ent_grant_admin('mosotikeya@gmail.com');

-- To take admin away again (the person becomes an ordinary attendee; run it for the address you want):
-- select public.ent_revoke_admin('someone@example.com');
