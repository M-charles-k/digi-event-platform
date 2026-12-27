# Digi Stage 08 — Passkey sign-in

## What changed

- Adds a passkey sign-in option to `/login` only. No passkey UI, WebAuthn call, conditional autofill, or biometric prompt is added to the landing page.
- Uses the Supabase Auth passkey implementation from the project's pinned `@supabase/supabase-js` SDK (2.119.2), with the experimental passkey feature explicitly opted in.
- Uses a locally served copy of the SDK's UMD browser bundle; no third-party JavaScript CDN is required.
- Uses a non-persistent browser Supabase client. After Supabase verifies the passkey, the browser posts the returned session to Digi's existing `/api/auth/session` endpoint. The backend validates the access token with Supabase and then issues Digi's existing HttpOnly, SameSite=Lax session cookies.
- Does not expose a service-role/secret key. The passkey config endpoint only publishes `sb_publishable_...` keys or legacy JWT keys whose decoded role is `anon`.
- Adds passkey enrollment to the signed-in profile/security page. Enrollment options and verification are proxied through Digi's backend using the existing HttpOnly session cookie, so access and refresh tokens are not copied into browser JavaScript.
- Keeps passkeys hidden by default unless explicitly enabled in server configuration and the browser supports WebAuthn in a secure context.
- Adds automated tests for config exposure, demo-mode disablement, secret-key non-exposure, and landing-page isolation.

## Required Supabase setup before enabling

Passkeys are currently marked experimental in Supabase Auth; check the [official Supabase passkey guide](https://supabase.com/docs/guides/auth/passkeys) before rollout. They must be enabled in the Supabase project. In Supabase Dashboard:

1. Open **Authentication → Passkeys**.
2. Enable passkey authentication.
3. Set the relying-party display name to `Digi`.
4. Set the RP ID to the production bare domain (for example, `yourdomain.com`; no scheme, port, or path).
5. Add the exact production origin(s), such as `https://yourdomain.com`. For local development, use `localhost` and the exact local origin supported by your Supabase configuration.
6. Save the settings and verify that the project URL and browser key in Digi are the matching Supabase project's URL and publishable/anon key.

Then add this to `backend/.env`:

```env
PASSKEYS_ENABLED=1
```

Do not put a Supabase `sb_secret_...` or service-role key in browser configuration. Digi refuses to publish such a key through `/api/auth/passkey-config`.

## Important rollout note

The passkey button appears only after the server confirms the feature is configured and the browser supports WebAuthn. A user first adds a passkey from the signed-in profile page; that credential is registered with the same Supabase Auth project used by Digi login. This stage implements enrollment through a server-side token proxy, the login ceremony, and secure session handoff. Passkey listing, renaming, and removal are not included yet. Existing email/password and Google login remain unchanged.

## Verification

Run from `backend/`:

```bash
npm test
```

Then start Digi and check:

- `/` has no passkey button and does not load the Supabase browser SDK.
- `/login` keeps email/password and Google sign-in and conditionally shows the passkey option.
- `/profile` offers Add a passkey only when passkeys are enabled and WebAuthn is available.
- With passkeys disabled, the passkey option stays hidden.
- With Supabase Dashboard passkeys enabled, the passkey feature flag enabled, valid Supabase project credentials, HTTPS (or localhost), and a registered passkey, the browser should complete the passkey ceremony and establish Digi's HttpOnly session.

Automated verification on this build: `npm test` passed **338 tests across 75 suites, with 0 failures**. The optional `npm run test:sql` suite was attempted but did not finish within the 300-second execution window, so it is not counted as passed.

This is not a claim of a full production security audit. Complete the real-device/browser test against the actual Supabase project and production origin before enabling the feature for users.
