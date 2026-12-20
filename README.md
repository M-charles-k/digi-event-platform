# digi

**Events, tickets and door check-in for Kenya.** Guests find and book events, pay with M-Pesa or card and get a QR
ticket. Hosts create events, see sales, download the guest list, invite door staff and check people in by scanning
tickets. Admins approve hosts and choose what is featured.

- **Front end**: plain HTML, CSS and JavaScript modules. No build step, no framework.
- **Back end**: Node.js 22+ and Express 5 in `backend/`. It serves the pages and a JSON API.
- **Data and sign-in**: Supabase (Auth, Postgres with row-level security, Storage). With no Supabase settings the site
  runs in **demo mode**: sample events held in memory, so you can try everything first.

---

## Contents

1. [Quick start (demo mode)](#1-quick-start-demo-mode)
2. [Project structure](#2-project-structure)
3. [Configuration](#3-configuration)
4. [Connect Supabase](#4-connect-supabase)
5. [Sign-in, payments and door staff](#5-sign-in-payments-and-door-staff)
6. [Roles and the admin area](#6-roles-and-the-admin-area)
7. [Hosts, following, Featured and the home lists](#7-hosts-following-featured-and-the-home-lists)
8. [The front end](#8-the-front-end)
9. [API](#9-api)
10. [Security](#10-security)
11. [Tests and checks](#11-tests-and-checks)
12. [Deploying](#12-deploying)
13. [Troubleshooting](#13-troubleshooting)
14. [Known limits and what is next](#14-known-limits-and-what-is-next)
15. [Licences and credits](#15-licences-and-credits)

---

## 1. Quick start (demo mode)

You need **Node.js 22 or newer** (`node -v`). `npm install` also fetches the fonts and the GSAP animation library, so
there is nothing else to download.

```bash
cd backend
npm install
npm start
# open http://localhost:3000
```

On Windows PowerShell the commands are the same. To force demo mode even when a `.env` exists:
`STORE=memory npm start` (PowerShell: `$env:STORE="memory"; npm start`).

The terminal prints two demo accounts:

| Account | Email | Password | Can |
| --- | --- | --- | --- |
| Host | `host@demo.test` | `demo-host-pass` | Open **Organize**: sales, guest list, door check-in. |
| Admin | `admin@demo.test` | `demo-admin-pass` | Open **Admin**: host requests, people, Featured, activity. |

Anyone can register; new accounts are guests and can ask to become a host from **Become a host**. Demo data lives in
memory and resets when the server restarts, and uploaded photos are lost with it.

---

## 2. Project structure

```
Event-Time/
├── README.md                  this file: everything you need
├── .gitignore
├── brand/                     logo source files (lockups, mark, wordmarks). Not served by the site.
├── backend/                   the server (Node 22, Express 5)
│   ├── package.json
│   ├── .env.example           every setting, explained. Copy to .env
│   ├── scripts/smoke.mjs      read-only check of YOUR Supabase project
│   ├── sql/
│   │   ├── supabase-setup.sql   the one SQL file to run in Supabase (safe to re-run)
│   │   └── make-admin.sql       makes your first admin
│   ├── src/
│   │   ├── server.js, app.js    start-up, security headers, static files, route mounting
│   │   ├── config.js            reads settings from the environment
│   │   ├── routes/              the API: auth, events, bookings, payments, organizer, door, staff,
│   │   │                        admin, application, hosts, follows, home, saved, profile, pages
│   │   ├── store/               memory.js (demo), supabase.js (live), seed.js (demo data), index.js
│   │   ├── middleware/          session (cookies) and roles (host/admin checks)
│   │   ├── pages.js             assembles each HTML page (header, footer, SEO tags, sitemap)
│   │   ├── payments.js, qr.js, csv.js, codes.js, images.js, home.js, summary.js, views.js,
│   │   │   validation.js, categories.js, errors.js
│   └── test/                  server tests (node:test) and test/sql (the real SQL, run in PGlite)
├── frontend/                  the site: no build step
│   ├── *.html                 one file per page (see section 8)
│   ├── partials/              head.html, header.html, footer.html: shared by every page
│   ├── css/                   tokens (themes), app (components), organizer, account, plan, community, motion, fx
│   ├── js/
│   │   ├── core/              api, session, dom, format, ui, shell, theme, theme-init
│   │   ├── ui/                brand (logo), components (cards, panels), glow, art, categories
│   │   ├── features/          follow, saved, share, plan, door, scanner, payments, spotlight, surprise, …
│   │   ├── fx/                antigravity (particles), atmosphere (the page backdrop), event-environment
│   │   │                      (the photo portal), circular-carousel
│   │   ├── motion/            GSAP and the smaller effects; loads only when motion is allowed
│   │   ├── pages/             one script per page
│   │   └── vendor/gsap/       licence notice (the library itself is served from node_modules)
│   └── assets/                fonts, icons.svg, favicon, app icons and the web manifest
└── tools/                     browser checks and the contrast audit (section 11)
```

How a page is built: each `frontend/*.html` holds `<!--PARTIAL:head-->`, `<!--PARTIAL:header-->` and
`<!--PARTIAL:footer-->` markers (and SEO slots). `backend/src/pages.js` fills them in and the route in
`routes/pages.js` sends the result. Page scripts are plain ES modules loaded with `<script type="module">`.

---

## 3. Configuration

Copy `backend/.env.example` to `backend/.env`. **Never commit `.env`** and never put the Supabase service-role key
anywhere in this project (it is not needed). The settings:

| Setting | What it does |
| --- | --- |
| `PORT` | Port to listen on (default `3000`). |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Your project. Leave both empty for demo mode. The publishable key is safe here: every request still goes through row-level security. If the project root already has a Lovable `.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`) the site reads that too; values in `backend/.env` win. |
| `STORE=memory` | Force demo mode. |
| `PUBLIC_URL` | The public address. Used for the sitemap, canonical links, social previews and reset links. |
| `TRUST_PROXY=1` | Set when the host sits behind a proxy (Render, Railway, Fly, Nginx). |
| `NODE_ENV=production` | Marks cookies Secure and stops the demo host being created. |
| `COOKIE_SECURE`, `DEMO_MODE` | Overrides, only if you must. |
| `PAYMENTS` | `paystack` (real), `demo` (practice checkout, no money moves) or `off`. Empty: Paystack when a key is set, the practice checkout in demo mode, otherwise off. |
| `PAYSTACK_SECRET_KEY` | `sk_test_…` or `sk_live_…`. Server only. |
| `PAYMENTS_DB_SECRET` | With Supabase: a long random value (24+ characters). See section 5. |
| `IMAGE_HOSTS` | Extra hosts event and host photos may come from, comma-separated (`*.example.com` allows sub-domains). Photos uploaded on the site and in your Supabase Storage always work. |
| `SUPPORT_EMAIL` | Shown on the Help page under "Still stuck?". Empty shows none. |
| `GOOGLE_SIGNIN` | `0` hides the Google button, `1` always shows it. Empty: shown when Google is on in Supabase. |

---

## 4. Connect Supabase

1. **Run the SQL.** Supabase → *SQL Editor* → paste all of `backend/sql/supabase-setup.sql` → **Run**. It is safe to
   run again and never deletes events, bookings or users. It creates what is missing: booking codes (`ENT-7K3QWM`),
   check-in, atomic booking (no overselling), organizer functions, the roles tables (`user_roles`,
   `organizer_applications`, `admin_audit`), host profiles, saved events, follows and featured events, row-level
   security, and a public `event-images` bucket (5 MB; JPG, PNG, WebP). Everyone who already owns an event becomes a host
   so nothing is locked. If Lovable manages the project, run it in the SQL editor and tell Lovable afterwards, because
   Lovable may regenerate the schema.
2. **Sign-in settings.** *Authentication → URL configuration*: set **Site URL** to your address
   (`http://localhost:3000` for local testing). Decide whether **Confirm email** is on.
3. **Keys.** *Project Settings → API*: copy the project URL and the **publishable (anon)** key.
4. **Settings file.** `backend/.env`: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `PUBLIC_URL`.
5. **Check the link.** `cd backend && npm run smoke` reads your project and says what is missing (it never writes).
   On start-up the server also says if anything from step 1 is missing. Until the SQL is run the site still starts
   and guests can browse and book; hosts see "not switched on yet" and the extras (follows, Featured, Trending) stay empty.
6. **First admin.** Register on the site with the admin's email, then edit the address in `backend/sql/make-admin.sql`
   and run it in the SQL editor (it calls `select public.ent_grant_admin('you@example.com');`). Sign in again and
   **Admin** appears. `ent_revoke_admin('you@example.com')` removes it. Both functions are closed to the website's own
   database role, so only someone with SQL-editor access can run them. Admins are never created from the website.
7. **Create your first event.** Register, open **Organize**, press **Create an event**. A host manages only their own events.

**Upgrading.** Replace the project files, keep your `backend/.env`, run `npm install` in `backend/` and run
`supabase-setup.sql` again. This release has **no database changes** compared with the previous one.

**Images from other sites.** Event and host photos may only come from this site, your Supabase Storage or `IMAGE_HOSTS`.
A link already saved from another site is left alone but **will not display** until its host is listed. To see which
outside hosts your events use:

```sql
select distinct split_part(image_url, '/', 3) from events where image_url like 'https://%';
```

---

## 5. Sign-in, payments and door staff

### Sign-in

- **Forgot password.** `/forgot` asks Supabase to email a link that opens `/reset-password`. In *Authentication → URL
  configuration → Redirect URLs* add `https://your-domain/reset-password` and `https://your-domain/auth/callback` (and the
  same two with `http://localhost:3000` while testing). Supabase's built-in sender is rate-limited and meant for testing:
  set up your own SMTP (*Authentication → SMTP*) before real guests use it. In demo mode the link is printed in the terminal.
- **Continue with Google.** In Google Cloud Console create an *OAuth client ID* (Web application), add the redirect URI shown
  in Supabase under *Authentication → Providers → Google* (it ends in `/auth/v1/callback`), paste the client ID and secret
  into Supabase and switch Google on. The button then appears on its own. Demo mode has a pretend Google.

### Payments (Paystack: M-Pesa and cards)

Guests of a paid event press **Book and pay**. Their seats are held for **15 minutes** while they pay on Paystack's page.
When Paystack confirms, the booking becomes confirmed and the QR ticket appears. If they do not pay in time the seats are
released. If a payment arrives after that and the seats are gone, the money is listed for the host as a **refund to send**;
nobody is given a seat that is not there. A booking is never shown as confirmed unless the server says so.

1. Create a Paystack account; make sure **M-Pesa** is enabled for Kenya (KES). Start with the **test** keys.
2. In `backend/.env` set `PAYSTACK_SECRET_KEY=sk_test_…` and, with Supabase, a long random `PAYMENTS_DB_SECRET`.
3. In the Supabase SQL editor run `select public.ent_set_payment_secret('the-same-value');`. From then on the database
   itself refuses to book a paid event unless a payment was confirmed. `select public.ent_clear_payment_secret();` turns that off.
4. In Paystack → *Settings → API Keys & Webhooks* set the **Webhook URL** to `https://your-domain/api/payments/paystack/webhook`.
   The site checks the signature and asks Paystack again before trusting anything; the return page asks too, so a missed webhook loses nothing.
5. Make a test payment. **Check the amount once:** Paystack takes the smallest unit, so KSh 500 is sent as `50000`. Confirm in
   the dashboard that it shows KES 500.00.
6. Switch to `sk_live_…` only after that.

**Refunds** are tracked, not sent. When a guest cancels a paid ticket, or pays too late, it appears on the event page under
**refunds to send**. Refund from the Paystack dashboard (*Transactions → the payment → Refund*) and press **Mark refunded**.
An event with refunds waiting cannot be deleted. In demo mode paid events use a practice checkout that moves no money.

### Door staff

On an event's **Door staff** tab the host enters a helper's email and gets a one-time link (shown once, valid 7 days). The
helper signs in with that email, accepts, and from then on sees a **Door** screen for that event only: names, ticket counts
and check-in, never emails or payments. The host can remove them any time.

---

## 6. Roles and the admin area

| Role | Who | Can do |
| --- | --- | --- |
| Guest | Everyone who registers (no row in `user_roles`). | Browse, save, follow, book, pay, plan a week, edit their profile, ask to become a host. |
| Host | A guest an admin approved, or made a host. | All of the above plus create and edit their events, see guests, run the door, set up a host page. |
| Admin | Chosen in the database only (section 4, step 6). | All of the above plus the **Admin** area. |

Nobody chooses their own role. The role lives in `public.user_roles`, which no signed-in visitor can read or write
directly; it changes only through database functions that check who is asking.

**Becoming a host.** A signed-in guest opens `/become-organizer` and fills in the name they host under and what they plan to
run (at most 3 requests a day, one waiting at a time). An admin approves, or declines with a reason the person can read. On
approval the person gets the host role and a host page filled from the request.

**Admin area** (`/admin`): *Overview* (accounts, hosts, requests, events, bookings, tickets); *Requests* (approve or decline,
filter by state); *People* (search by name or email, make a guest a host, remove host access, **Mark approved** for hosts
from before approvals existed; an admin cannot change their own role or another admin's); *Featured* (up to six upcoming
events); *Activity* (every approval, role change and featured change, with who and when, in `public.admin_audit`).
Removing host access keeps the person's events exactly as they are.

**Where it is enforced.** In the database (policies on `events` and `organizer_profiles` need the host role; host functions
call `ent_assert_host()`), on the server (`/api/organizer/*` needs host or admin, `/api/admin/*` needs admin; the role is looked
up on every request so removal is immediate) and, for convenience only, in the menu.

**Profile.** Every account has `/profile`: picture, names, phone and a **town or area** that drives **Near you** (only you
can see it). Changing the password asks for the current one. Changing the email needs Supabase's confirmation email, so
demo mode cannot do it.

---

## 7. Hosts, following, Featured and the home lists

**Host pages.** A host publishes a profile at `/organize/profile` (name, description, logo, cover picture, website,
Instagram, Facebook, X, public contact email and phone; links must be `https://`). It shows on their events and at
`/hosts/:id`, which lists upcoming events, the last 12 **past events**, an **Approved host** badge and the follower count.

**Following.** A signed-in person follows a host from the host page or the event's host card (up to 200; never yourself).
Each person sees only their own follows; a host sees **how many** follow them, never who. Following changes one thing: events
from followed hosts come first in **For you**.

**Approved badge.** True for admins and for hosts whose role was granted by an admin. Hosts grandfathered in before roles
existed have no badge until an admin uses **Mark approved**.

**Hosts on digi.** A row of round host pictures above the footer: hosts with a public page and at least one upcoming event,
at most 12. Draws nothing when there are none.

**Home page, Worth a look** (`GET /api/home`, worked out in `backend/src/home.js` from real data):

| Tab | Rule |
| --- | --- |
| Featured | Events an admin chose, up to six, upcoming only. Hidden when empty. |
| Trending | Tickets from confirmed bookings in the last 7 days per upcoming event; sold-out left out; totals only. Hidden when empty. |
| For you | Signed in only. Followed hosts score highest, then categories you booked (weight 2) or saved (1). Booked, saved and sold-out events are left out; each card says why. |
| Near you | The words of your profile's town or area matched against each event's place (filler like "Kenya" ignored). **A word match, not a map distance.** |

**Other home parts.** Category tiles (only categories with an upcoming event, kept in the address: `/?category=Music`); Quick
picks (Saved by you, This weekend, Selling fast, Free to attend, Just added, all worked out in the browser from dates, price,
seats and `created_at`); search plus the event grid; the "On the horizon" ring of the next eight events; **Surprise me**, a
deck you drag right to save and left to skip.

**Event page.** Cover with category and "Sold out" / "Only N spots left", a live "Starts in…" line, **Save**, **Share** (the
phone's share sheet, or Copy link / WhatsApp / Email on a computer) and **Add to calendar** (an `.ics` built in the browser),
date, time, venue (with an Open in Maps link), description, an availability bar, the host card, "Good to know" (only rules
the site really enforces), related events and the booking panel. On phones a booking bar keeps the price and Book in reach.
Not built, on purpose: ticket types, galleries, reviews.

**On the night.** My bookings shows a confirmed ticket that **checks on itself every 6 seconds** while the event is on (or in
the two hours before) and opens to "You're in" when door staff scan it. The door screen has an **arrivals chart** (people per
15 minutes). **My week** (`/plan`) lays saved events and bookings across a week, flags clashes and exports one `.ics`.

**For hosts.** `/organize` shows tickets sold, income, upcoming events, people checked in and a 14-day sales chart (Nairobi
days). Create and edit events with a photo and a live preview (the ticket limit cannot go below tickets sold); the guest list
has search, **CSV download** (safe to open in Excel) and one-tap check-in; the **Door** tab scans the QR ticket with the camera
or accepts the code or a name, with undo. Booking codes use an alphabet without look-alikes (no 0/O, 1/I/L) and are accepted
with or without `ENT-` in any case.

---

## 8. The front end

### Pages

| Address | Page | Script |
| --- | --- | --- |
| `/` | Discover (home) | `pages/home.js` |
| `/events/:id`, `/hosts/:id` | Event, host | `pages/event.js`, `pages/host.js` |
| `/about`, `/help` | About, Help (FAQ in native `<details>`) | `pages/info.js` |
| `/login`, `/register`, `/forgot`, `/reset-password`, `/auth/callback` | Sign-in family | `pages/login.js` … |
| `/profile`, `/bookings`, `/plan`, `/become-organizer` | Account | `pages/profile.js` … |
| `/organize`, `/organize/new`, `/organize/events/:id`, `/organize/events/:id/edit`, `/organize/profile` | Host area | `pages/organize*.js` |
| `/door`, `/door/events/:id`, `/staff/accept` | Door and staff | `pages/door*.js`, `staff-accept.js` |
| `/payment/return`, `/pay/demo` | Payment result, practice checkout | `pages/payment-return.js`, `pay-demo.js` |
| `/admin` | Admin | `pages/admin.js` |
| `/sitemap.xml`, `/robots.txt`, anything else | Generated; the 404 page | `pages/notfound.js` |

### One look across every page

Every page shares the landing page's design:

- **Header.** No divider under it. The original SVG wordmark leans out of the header into the page (about −5°, 1.35× on a
  desktop, slightly smaller on phones). The footer keeps the plain logo.
- **No eyebrow lines above headings.** Page titles stand on their own. Small labels inside a card ("Next up", "Save your spot") stay.
- **The living backdrop** (`js/fx/atmosphere.js`). Every page opens on the drifting particle field. A page asks for it with
  `data-atmos` on `<main>`: `band` for content pages (a field behind the top of the page, fading out), `soft` for work screens
  (admin, door, organize: thinner and not interactive), `fill` for sign-in style pages (a field behind the whole screen, rippling
  around the card). The landing hero mounts its own (`hero`). Where a page has a photo, the photo **blooms behind the main card
  like a portal** (`event-environment.js`) and the particles take on its colours as they pass through (event pages use the
  event artwork, host pages the cover picture). Reduced motion and **Calm motion** show one still frame.

### Appearances, brand and type

Two appearances, **Zero-G** (dark) and **Daylight**, in `css/tokens.css`; the footer's **Calm motion** switch and the device's
reduced-motion setting turn motion off. Type is Unbounded and Manrope, self-hosted. The name is always lowercase: **digi**.

**Logo.** A lowercase **d** drawn as a round blob with a **spark** cut out of it, three small sparks flying off, and **igi**
beside it. Gradient from the bottom left to the top right: Digital Cobalt `#2563EB` 0%, Live Indigo `#7C3AED` 35%, Dynamic
Magenta `#EC4899` 70%, Sunset Coral `#FF5722` 100%; text colour Midnight Ink `#0F172A`. The gradient is defined once as `dg-grad`
in the hidden sprite at the top of `partials/header.html` and must stay in the page (never `display: none`). The spark is painted
in the colour of whatever is behind the logo through `--spark`; set it when the logo sits on a new surface. Minimum size: 24 px
tall for the lockup, 16 px for the emblem. Keep clear space of at least the width of the **i**. Do not recolour or stretch it.
The header's lean is a deliberate exception to "do not rotate". Source files are in `brand/`; the app icons, favicon and web
manifest are in `frontend/assets/`. Browser storage keys keep their old `end-` prefix on purpose so visitors keep their theme.
"digi" and similar names are used by other companies: have a trademark search done before printing the logo or registering the name.

### Motion

All motion is gated by one switch, `<html class="motion">`, set before first paint by `js/core/theme-init.js`. It is absent when the
device asks for reduced motion or the visitor chose Calm motion; then GSAP is not loaded, nothing animates, every section is
shown and the particle field and ring show one still frame. Pointer effects (tilt, magnet, dock) run only for mouse and trackpad.
Nothing hides content from people without JavaScript.

| Effect | Where |
| --- | --- |
| The digi intro (the **d** grows in, the spark spins in, **igi** rises, the screen parts; about 2.5 s, once per tab; never on door, payment, staff or sign-in pages) and the loader | First page of a visit; wherever the site waits |
| Words rise through a mask with one shimmer on the highlighted word | Landing headline, event and host titles |
| Particle field that gathers around the pointer; the photo portal | Every page (see above) |
| 3D ring of event posters (drag, arrow keys, pause button) | "On the horizon" |
| Ambient glow taken from each card's own photo; tilt and glare; magnetic buttons; swelling tabs | Event cards, calls to action, Quick picks |
| Count-up numbers, availability bar, scroll progress, steps that fill on scroll, cards that glide when filtering (GSAP Flip) | Landing, event page, dashboards |
| Poster flies into the event page (View Transitions) | Card to event page, Chromium browsers |
| Confetti, rolling total, booking code that decodes | Booking |
| Check-in stamp, arrivals bars, the ticket that opens | Door, My bookings |
| Hosts on digi float a few pixels | Above the footer |

Only the landing page loads GSAP, and only when motion is on (self-hosted, v3.15.1). Colours for every effect come from `css/tokens.css`
(`--fx-*`, `--glare`, `--shine`); the particle and carousel settings are in `js/fx/index.js`.

### Accessibility

- Skip link, one `<h1>` per page, landmarks, a visible 3 px focus ring, 44 px minimum touch targets, body text 16 px, nothing
  under 12.8 px. Contrast: body and muted text 7.4:1 or better, the lowest ratio anywhere 4.51 (control borders 3:1).
- Keyboard: arrow keys turn the ring and move between tabs and category choices; Escape closes the menu and dialogs.
- Forms: every field has a label; errors name the field, move focus to it and are read out.
- Organizer pages: guest table becomes cards on phones; tabs follow the arrow-key pattern; door results are announced; the
  sales chart has a text table; check-in and payment state are words, never colour alone.
- The seat-hold countdown is hidden from screen readers (they get "until 11:14"); the payment result moves focus to its heading.
- QR tickets have a text alternative with the code, a "Tap to enlarge" dialog, and the typed code always works at the door.
- Decorative parts (particle canvases, the portal, confetti, the title band) are hidden from screen readers.

---

## 9. API

All JSON, snake_case. Errors look like `{detail, code, fields}`.

| Area | Endpoints |
| --- | --- |
| Public | `GET /api/events` (`?category=`), `GET /api/events/:id`, `GET /api/hosts`, `GET /api/hosts/:id`, `GET /api/home` |
| Auth | `POST /api/auth/register \| login \| logout \| reset \| reset/confirm \| session`, `GET /api/auth/me \| providers \| google` |
| Account (signed in) | `GET /api/application`, `POST /api/application`, `GET\|PUT /api/profile`, `POST\|DELETE /api/profile/picture`, `POST /api/profile/password`, `POST /api/profile/email` |
| Saved and following | `GET /api/saved`, `PUT\|DELETE /api/saved/:id`; `GET /api/follows`, `PUT\|DELETE /api/follows/:hostId` |
| Guest | `GET /api/bookings`, `POST /api/events/:id/bookings {tickets}` (a paid event answers `{booking, payment: {url}}`), `POST /api/bookings/:id/pay`, `POST /api/bookings/:id/cancel`, `GET /api/bookings/:id/qr.svg` |
| Payments | `POST /api/payments/verify`, `POST /api/payments/paystack/webhook` (signed), `GET\|POST /api/payments/demo/:reference` (demo only) |
| Host (host or admin, own events) | `GET /api/organizer/summary`, `GET\|POST /api/organizer/events`, `GET\|PUT\|DELETE /api/organizer/events/:id`, `…/attendees`, `…/attendees.csv`, `…/refunds`, `POST …/refunds/:reference/refunded`, `…/staff`, `…/staff/invites`, `POST /api/organizer/images` (raw image body), `GET\|PUT\|DELETE /api/organizer/profile` |
| Door (host or that event's staff) | `GET /api/door/events`, `GET /api/door/events/:id`, `…/guests`, `POST …/check-in {code \| booking_id}`, `DELETE …/check-in/:bookingId`; `POST /api/staff/preview \| accept` |
| Admin | `GET /api/admin/overview \| applications \| users \| activity \| featured`, `POST /api/admin/applications/:id/review`, `POST /api/admin/users/:id/role`, `POST /api/admin/events/:id/featured` |

---

## 10. Security

- Passwords are handled by Supabase Auth; sessions are httpOnly cookies; writes are checked against the site's own origin.
- A strict Content-Security-Policy: no inline scripts or styles; images only from the site, `data:`, your Supabase origin and `IMAGE_HOSTS`.
- Rate limits: 300 API calls per minute per address; 30 sign-in style requests (login, register, reset) per 15 minutes.
- Input is validated on the server (zod). Uploaded photos are checked by their real file signature, not their name.
- Every host action checks ownership in the server **and** in the database (row-level security and database functions).
- Roles cannot be self-assigned; admins exist only through the SQL function. Payments are confirmed with Paystack before a seat
  is given, the database refuses paid bookings without a confirmed payment, and the CSV neutralises cells that start with `= + - @`.
- No service-role key is used anywhere; privileged work runs in `SECURITY DEFINER` SQL functions that check the caller.
- If the server cannot tell who is signed in (a busy server or a dropped connection), the page asks again a couple of times and
  does not remember a guess as "signed out".

---

## 11. Tests and checks

```bash
cd backend
npm test            # server tests (node:test): sign-up, events, bookings and capacity, payments, QR, door staff,
                    # organizer, photos, CSV, permissions, categories, saved, host profiles, follows, Featured,
                    # Trending, For you, Near you, image sources, the live ticket, Plan my week, Surprise me
npm run test:sql    # the real supabase-setup.sql run in an in-memory Postgres (PGlite), twice, with and without
                    # an existing Lovable-style schema (takes about two minutes)
npm run smoke       # read-only check of YOUR Supabase project (after filling .env)

# browser checks, from the project root, against a freshly started demo server:
pip install playwright && playwright install chromium
cd backend && PORT=8010 npm start &
python3 tools/check_ui.py          # organizer, home, event and host pages, guest and payment flows, then every page
                                   # in 2 appearances x 3 screen sizes: no sideways scroll, no text under 12.8px,
                                   # 44px tap targets, no console errors.  SHOTS=/tmp/shots saves a screenshot of each
python3 tools/check_contrast.py    # colour contrast in both appearances
node tools/check_approve.mjs       # starts its own server: "Mark approved" for a host from before approvals
npm i -g playwright && BASE=http://localhost:8010 node tools/check_features.cjs   # the night-of features
```

The browser checks create their own demo events and guests and pace themselves: the API allows 300 calls a minute and sign-ups
30 per 15 minutes, so restart the demo server before each run.

**Last full run (this version):** 20 December 2026, on the finished project. `npm test` **304 of 304** pass; `npm run test:sql` **212 of 212**; `check_ui.py` **879 of 879** (0 failing); `check_features.cjs` **120 of 120**; `check_approve.mjs` **10 of 10**; `check_contrast.py` passes (lowest ratio 4.51 in Zero-G, 4.62 in Daylight). `check_ui.py` also loads every page in both appearances at desktop, tablet and phone widths.

---

## 12. Deploying

Host the `backend` folder on any Node host (Render, Railway, Fly.io, a VPS). Start command `npm start`. Set
`NODE_ENV=production`, `PUBLIC_URL=https://your-domain`, and `TRUST_PROXY=1` behind a proxy. Put the same address in Supabase
**Site URL**. Serve over **https**: the camera scanner and Google sign-in need it (localhost is fine for testing), and
cookies are marked Secure in production. The demo host is not created in production. Before real money: run the Paystack
test payment (section 5).

---

## 13. Troubleshooting

| You see | Do this |
| --- | --- |
| Hosts see "not switched on yet, run the latest database setup" | Run `backend/sql/supabase-setup.sql` (section 4). |
| An old event's picture is blank | Its image host is not allowed. Add it to `IMAGE_HOSTS` (query in section 4). |
| A host has no Approved badge | Admin → People → **Mark approved**. |
| "Too many requests" while testing | The limits in section 10. Wait, or restart the demo server. |
| The page has no particles | Calm motion is on, or the device asks for reduced motion: you get one still frame by design. |
| `npm start` says Node is too old | Install Node 22 or newer. |
| The camera scanner will not open | It needs https and camera permission; typing the code always works. |
| Forgot-password email never arrives | Supabase's built-in sender is limited; set up SMTP. In demo mode read the link in the terminal. |

---

## 14. Known limits and what is next

**Not verified here.** The server and SQL are tested against a fake Supabase client and the real SQL in an in-memory
Postgres, **never against your live project**: run `npm run smoke`, run the SQL, make your first admin and approve one request
before relying on it. Payments are tested against a pretend Paystack. The QR scanner was tested with a fake camera and Google
sign-in with a pretend Google. Not checked: a real screen-reader pass, Safari and Firefox rendering, low-end phone speed.

**By design.** Refunds are tracked, not sent. **Near you** is a word match, not a map (events have a place name, not
coordinates). **Featured** is curated by an admin (six at most). Events without a photo get generated artwork, one style per
category. Nobody is emailed when a host request is decided; the answer shows on **Become a host**.

**Next (v10).** In-app notifications with preferences, browser push (web-push and VAPID), a WhatsApp adapter that stays off
until credentials exist and messages only people who agreed, and cancelling or changing an event with refund tracking.

---

## 15. Licences and credits

Fonts: Unbounded and Manrope (SIL Open Font License, texts in `frontend/assets/fonts/`). Animation: GSAP 3.15.1 (free "no charge"
licence, notice in `frontend/js/vendor/gsap/NOTICE.txt`). QR reading: jsQR; QR drawing: qrcode. The particle field and the circular
carousel are re-implementations from the prop lists of the supplied components, not their original source. The original
project was a Lovable build (TanStack Start, React, Tailwind) that this version replaced with plain HTML, CSS and JavaScript
and a Node and Supabase back end.
