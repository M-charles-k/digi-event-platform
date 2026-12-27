# Digi Stage 13 — Customer event discovery

## Included
- Added accessible date filters: any date, today, this weekend, and next 7 days.
- Added entry-price filters: any price, free events, and paid events.
- Added sorting by soonest, lowest ticket price, or highest ticket price.
- Search, category, date, price, and sort selections are encoded in the URL so a filtered discovery view can be shared or bookmarked.
- Filter and sort operations retain existing event-card DOM nodes, including saved-event controls.
- Updated the two legacy refund test files to include the required settlement method and external settlement reference.

## Technical notes
- Filtering is performed in the browser against the existing public events response.
- The weekend filter uses the visitor's local calendar date; on Sunday it shows the remaining Sunday.
- The next-7-days filter uses the current local time and a rolling seven-day window.
- No database schema changes, migrations, API changes, or new dependencies.
- Existing booking, payment, organizer, refund, finance, and event publishing flows are unchanged.

## Verification performed
- JavaScript syntax checks for the changed home page and refund tests.
- ZIP integrity and required-file checks.
- Full browser, API, database, and end-to-end test suites have not been run; keep these for the planned final verification phase.
