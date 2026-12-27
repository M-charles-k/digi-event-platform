# digi — UI/UX audit and Stage 05 changes

## Scope and method

Static inspection of the supplied Stage 04 project: HTML page structure, shared CSS tokens, page styles, motion and effects modules, loading-state markup, JavaScript page controllers, and the existing test suite. This is a source-level audit, not a claim of a completed browser-based visual review. Playwright's Chromium binary was unavailable in the build environment.

## What is already strong

- A recognizable brand system: custom digi SVG mark, Unbounded/Manrope typography, Zero-G and Daylight themes.
- Shared design tokens for spacing, type, radii, easing, colors and shadows.
- Motion is already gated by the user's Calm motion choice and `prefers-reduced-motion`; pointer-only effects are limited to fine pointers.
- Existing animation architecture includes CSS motion, GSAP/Flip loading on demand, scroll reveals, view transitions, atmosphere effects, event-card tilt/glow, confetti and ticket feedback.
- The product has distinct attendee, organizer, door-staff and admin flows rather than a single generic page.
- Existing UI tests and contrast checks provide a useful regression baseline.

## Issues / opportunities found in source

1. **Homepage event loading placeholders were generic blocks.** They did not resemble the final event cards, which can make the grid feel less continuous and may contribute to perceived layout movement.
2. **Shared loader treatment was visually minimal.** The branded mark already animated, but the surrounding status presentation could be more deliberate and consistent.
3. **Busy buttons did not have a dedicated visual progress indicator.** `setBusy()` already sets `aria-busy`, so a CSS-only indicator can improve feedback across existing async actions without adding event-specific code.
4. **Loading behavior is distributed across page modules.** Existing skeletons, `digiLoader()`, inline upload messages and busy buttons are useful primitives; keep them rather than introducing another loader framework.
5. **The project already has substantial motion.** Adding more global parallax, scroll-jacking, WebGL or a second animation library would risk competing with the existing atmosphere and card effects.
6. **Visual verification remains outstanding.** Source inspection cannot confirm real mobile spacing, image cropping, animation smoothness, or the perceived density of every organizer/admin panel. Those require browser/device testing.

## Implemented in Stage 05

- Homepage event placeholders now follow the event-card silhouette (poster area, title/date/meta/foot rows) instead of generic rectangles.
- The shared digi loader now uses a compact branded status pill with clearer hierarchy and a restrained trailing activity cue.
- Existing buttons that receive `aria-busy="true"` now display a lightweight CSS spinner automatically.
- Loader entrance and shimmer treatments reuse the existing CSS motion preference architecture.
- Reduced-motion styles disable continuous loader motion and leave a stable loading state.
- No new dependencies, backend changes, API changes, database changes, authentication changes, payment changes, ticket changes or organizer/admin business logic changes.

## Recommended next design work

### Priority 1 — verify the real user journeys

Run the site at desktop, tablet and narrow mobile widths and inspect: homepage discovery, event detail, sign-in/register, ticket quantity and booking, payment return, My bookings, organizer overview, event creation/editing, attendee list, door check-in and admin tabs. Check empty, error, slow-network and success states for each journey.

### Priority 2 — loading states by task

- **Homepage:** retain card-shaped skeletons; reveal loaded cards progressively only if the API can provide useful partial results.
- **Event detail:** keep the cover and booking panel placeholders dimensionally stable; don't cover the whole page with a blocking overlay.
- **Booking/payment:** show a clear inline “reserving”, “opening payment” or “confirming” state on the exact action; never use a fake percentage when progress is unknown.
- **Organizer analytics:** use chart-shaped skeletons and keep KPI labels visible while values load.
- **Admin tabs:** load each panel on demand and show a panel-local loader, not a full-screen spinner.
- **Uploads:** show a determinate progress bar only if upload progress is available; otherwise use an indeterminate inline indicator and disable duplicate submissions.
- **Door scanner:** keep the scan feedback immediate and high contrast; avoid long animations that delay the next scan.

### Priority 3 — high-value micro-interactions

- Save/unsave: short heart fill and a clear saved state; never make the icon the only accessible label.
- Ticket quantity: update total price immediately and announce the updated amount to assistive technology.
- Booking success: concise success state, ticket reveal and a clear next action; confetti remains optional and respects Calm motion.
- Forms: field-level validation, upload progress, disabled submit while pending, and success/error messaging near the form.
- Organizer dashboard: animate number changes only when refreshed values differ; do not roll numbers on every render.
- Tabs and filters: short opacity/position transitions; preserve keyboard focus and URL state.
- Mobile navigation: clear open/close state, Escape support and no scroll lock that traps users.

### Performance and accessibility rules

- Prefer `transform` and `opacity` for motion; avoid animating layout properties, large blur filters or full-screen canvas effects on every interaction.
- Load GSAP only for experiences that need it; the existing on-demand loader is preferable to a new global dependency.
- Respect reduced motion and the Calm motion switch; every page must remain complete without animation.
- Don't show a loader for near-instant operations. Use local inline feedback rather than a global overlay for routine requests.
- Don't fabricate percentages or progress milestones when the application cannot measure them.
- Keep focus visible, status changes announced, touch targets large enough, and text readable in both themes.
- Check image dimensions and lazy loading; reserve image aspect ratios to reduce layout shift.

## Research references

- Figma, *Top Web Design Trends for 2026*: https://www.figma.com/resource-library/web-design-trends/
- Muzli, *60 Loading Screen and Skeleton Screen Examples (2026)*: https://muz.li/inspiration/loading-screens/
- Awwwards-style GSAP preloader tutorial: https://www.youtube.com/watch?v=aPsOlH2lZU4
- LottieFiles, *A Deep Dive into Loading Animations*: https://lottiefiles.com/blog/design-inspiration/loading-animations-example-website-mobile-apps
- Nielsen Norman Group, *Skeleton Screens 101*: https://www.nngroup.com/articles/skeleton-screens/
- Webflow, *How to use loading animations in web design*: https://webflow.com/blog/loading-animation
- LogRocket, *Users hate waiting: Here's how to make loading screens a bit enjoyable*: https://blog.logrocket.com/ux-design/loading-screens-ux-design/

TikTok pages were not reliably accessible to the research environment, so this audit does not claim to have verified or ranked specific TikTok videos. The recommendations use accessible design references and current motion/loading patterns rather than copying social-media clips.

## Verification results

- `npm test`: 330 tests passed across 80 test groups.
- Frontend structure test: 8 tests passed.
- Theme contrast audit: passed; lowest tested ratios 4.51:1 (Zero-G) and 4.62:1 (Daylight).
- Node syntax check for the changed JavaScript module: passed.
- Playwright visual test: not run; Chromium executable was not installed in the environment.
