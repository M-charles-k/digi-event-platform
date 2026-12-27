# Digi Stage 11 — Event performance reports

## Included
- Organizer-only event analytics endpoint with booking count, tickets sold, gross confirmed-booking revenue, tickets checked in, and attendance rate.
- Daily booking, ticket and revenue breakdown.
- Downloadable CSV performance report linked from each organizer event card.
- Report contains aggregate event metrics only; it does not export attendee names, emails, booking codes, or payment references.
- Uses existing organizer store methods and ownership checks; no database migration or new credentials are required.
- CSV output uses the existing spreadsheet-formula-injection-safe CSV encoder and `Cache-Control: no-store`.

## Notes and limitations
- Revenue reflects confirmed bookings returned by the existing organizer attendee query; it is not a settlement or payout statement. Use the Finance and Refund sections for financial reconciliation.
- Attendance rate counts all tickets in a booking as checked in when that booking has a check-in timestamp.
- Daily breakdown is grouped by booking date (UTC date portion returned by the database).
- Full integration, database, browser, and security verification remains deferred to the planned final testing phase.
