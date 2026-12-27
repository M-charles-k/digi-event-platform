# Digi Stage 10 — Refund settlement and reconciliation

## Included
- Organizer must provide the settlement method and external transaction/refund reference before marking a refund complete.
- Protected `ent_refund_records` ledger captures payment reference, event, amount, method, external reference, timestamp, actor, and optional note.
- Organizer-only database functions verify event ownership and lock the pending payment row before recording a refund.
- Duplicate external settlement references are rejected.
- Organizer event page shows outstanding refunds and the latest 100 completed refund records.
- Demo/in-memory store mirrors the new record-and-history workflow.
- Existing pending-refund list and legacy refund RPC remain available for compatibility.

## Deliberately not included
- Digi does not initiate Paystack, M-Pesa, bank, or other refunds.
- No automated provider callbacks, chargeback/dispute workflow, or payment-provider credentials are added.
- A refund may only be recorded after the organizer has actually sent it and has a provider/bank reference.

## Setup
1. Apply `backend/sql/supabase-setup.sql` if not already applied.
2. Apply `backend/sql/stage-09-financials.sql` if not already applied.
3. Apply `backend/sql/stage-10-refunds.sql`.
4. Continue to defer full integration and browser verification until the planned final test phase.
