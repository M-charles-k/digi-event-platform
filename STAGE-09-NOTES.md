# Digi Stage 09 — Financial controls

## Included
- Organizer financial summary from verified paid payment records.
- Configurable platform commission in integer basis points; the commission is snapshotted per verified payment so later rate changes do not rewrite historical earnings. No business rate is assumed.
- Outstanding refund liabilities reduce the amount available for payout.
- M-Pesa payout requests with Kenyan phone validation and a KSh 100 minimum.
- Protected payout destination storage; responses reveal only the last four digits.
- Serialized balance checks in PostgreSQL to prevent concurrent requests from reserving the same available funds.
- Admin-only approval/rejection and manual payment-reference recording.
- Admin actions are written to the existing admin audit log.
- Payout requests are disabled by default and require Supabase, a separate finance secret, and explicit configuration.

## Deliberately not enabled
- No automated M-Pesa B2C or Paystack transfer is implemented. Marking a payout paid is an audit record only after an administrator has actually sent the money outside Digi.
- No commission percentage is selected on behalf of the business. Set `PLATFORM_COMMISSION_BPS` only after deciding Digi's pricing.
- No payout requests are accepted in the in-memory demo store because that store is non-persistent.

## Setup required later
1. Apply `backend/sql/stage-09-financials.sql` after `backend/sql/supabase-setup.sql`.
2. Set `FINANCE_DB_SECRET` in the private backend environment and call `public.ent_set_finance_secret()` with the same secret in Supabase SQL editor.
3. Decide and configure `PLATFORM_COMMISSION_BPS`.
4. Keep `PAYOUTS_ENABLED=0` until the above is complete; enable only after operational review.
5. Complete the user's requested final integration and security verification before production use.


Existing paid transactions created before this migration have no commission snapshot and are treated as legacy revenue with zero recorded commission. New verified payments capture the configured rate once. Any historical adjustment must be explicitly reconciled by the business; the application does not silently rewrite old records.
