# Digi Stage 12 — Event promotion kit

## Included
- Organizer event-management page now has a promotion kit for each event.
- Generates editable, event-specific caption drafts for Instagram/Facebook, WhatsApp and LinkedIn using the event title, description, date, time, venue and public event URL.
- Copy individual captions, open a prefilled WhatsApp share, or download all drafts as a plain-text file.
- No new API endpoints, database tables, external credentials or scheduled jobs are required.
- The promotion kit uses text nodes and form controls rather than injecting event data as HTML.

## Limits and safe use
- Captions are drafts; organizers should review details and personalise the copy before publishing.
- Digi does not post to social networks, schedule campaigns, buy ads, or verify social account ownership.
- The WhatsApp action opens the user's own WhatsApp sharing flow; it does not send a message automatically.
- The public event URL is constructed from the current site's origin and event ID.

## Verification
Full application, browser, database, accessibility and security testing remains deferred to the planned final testing phase.
