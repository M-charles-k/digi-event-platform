import { z } from 'zod';
import { HttpError } from './errors.js';
import { normalizeCode } from './codes.js';
import { CATEGORIES, canonicalCategory } from './categories.js';

export { CATEGORIES };
export const MAX_PER_BOOKING = 10;

const optionalText = (max, label) =>
  z
    .string()
    .trim()
    .max(max, `${label} is too long (max ${max} characters).`)
    .nullish()
    .transform((v) => v || null);

// Only https links, or a photo uploaded to this site. Blocks javascript:, data: and protocol-relative URLs.
const imageUrl = z
  .string()
  .trim()
  .max(2000, 'That image link is too long.')
  .refine((v) => /^https:\/\/\S+$/i.test(v) || /^\/uploads\/[A-Za-z0-9._-]+$/.test(v), 'Use a photo you uploaded here, or an https:// image link.')
  .nullish()
  .transform((v) => v || null);

export const eventInput = z
  .object({
    title: z.string({ error: 'Enter an event name.' }).trim().min(1, 'Enter an event name.').max(255, 'That name is too long.'),
    // Older names ("Art & culture", "Outdoors") are accepted and saved under their current name.
    category: z
      .string({ error: 'Choose a category from the list.' })
      .transform((v) => canonicalCategory(v))
      .pipe(z.enum(CATEGORIES, { error: 'Choose a category from the list.' })),
    description: optionalText(5000, 'The description'),
    start_date: z.iso.datetime({ offset: true, error: 'Choose a valid start time.' }),
    end_date: z.iso.datetime({ offset: true, error: 'Choose a valid end time.' }),
    location: optionalText(255, 'The location'),
    price: z
      .number({ error: 'Enter a ticket price (0 for free).' })
      .int('Enter a whole number of shillings.')
      .min(0, 'The price cannot be negative.')
      .max(1_000_000, 'That price is too high.'),
    max_attendees: z
      .number({ error: 'Enter a whole number, or leave it empty for no limit.' })
      .int('Enter a whole number, or leave it empty for no limit.')
      .min(1, 'The attendee limit must be at least 1.')
      .max(100_000, 'That attendee limit is too high.')
      .nullish()
      .transform((v) => v ?? null),
    image_url: imageUrl,
  })
  .refine((v) => new Date(v.end_date) > new Date(v.start_date), {
    error: 'The end time must be after the start time.',
    path: ['end_date'],
    // Report this together with other field errors, as long as both dates are themselves valid.
    when: (payload) => !payload.issues.some((i) => i.path[0] === 'start_date' || i.path[0] === 'end_date'),
  });

export const bookingInput = z.object({
  tickets: z
    .number({ error: 'Choose how many tickets.' })
    .int('Choose how many tickets.')
    .min(1, 'Book at least one ticket.')
    .max(MAX_PER_BOOKING, `You can book up to ${MAX_PER_BOOKING} tickets at once.`),
});

const codeField = z
  .string({ error: 'Enter the booking code.' })
  .trim()
  .max(40, 'That code is too long.')
  .transform((v, ctx) => {
    const code = normalizeCode(v);
    if (!code) ctx.addIssue({ code: 'custom', message: 'That doesn’t look like a booking code. Codes look like ENT-7K2M9Q.' });
    return code;
  });

const email = z
  .string({ error: 'Enter your email address.' })
  .trim()
  .toLowerCase()
  .max(254, 'That email address is too long.')
  .pipe(z.email('Enter a valid email address.'));

export const registerInput = z.object({
  email,
  password: z.string({ error: 'Choose a password.' }).min(8, 'Use at least 8 characters.').max(128, 'That password is too long.'),
  first_name: z.string({ error: 'Enter your first name.' }).trim().min(1, 'Enter your first name.').max(60, 'That name is too long.'),
  last_name: optionalText(60, 'The last name'),
  phone_number: z
    .string()
    .trim()
    .max(30, 'That phone number is too long.')
    .regex(/^[+0-9 ()-]*$/, 'Use digits, spaces, + ( ) or - only.')
    .nullish()
    .transform((v) => v || null),
});

export const loginInput = z.object({
  email,
  password: z.string({ error: 'Enter your password.' }).min(1, 'Enter your password.').max(128),
});

export const resetInput = z.object({ email });

const token = (label) => z.string({ error: label }).trim().min(10, label).max(4000, label);

/** Sent by the "choose a new password" page with the tokens from the link in the reset email. */
export const newPasswordInput = z.object({
  access_token: token('This reset link is not valid. Request a new one.'),
  refresh_token: token('This reset link is not valid. Request a new one.'),
  password: registerInput.shape.password,
});

/** Sent by the Google sign-in return page with the tokens Supabase put in the address. */
export const sessionInput = z.object({
  access_token: token('That sign-in link is not valid. Please try again.'),
  refresh_token: z.string().trim().max(4000).nullish().transform((v) => v || null),
  expires_in: z.number().int().min(60).max(86_400).nullish().transform((v) => v ?? null),
});

const passkeyBase64 = z.string().min(1).max(40_000);
export const passkeyRegistrationVerifyInput = z.object({
  challenge_id: z.string().trim().min(1).max(256),
  credential: z.object({
    id: z.string().min(1).max(4096),
    rawId: z.string().min(1).max(4096),
    type: z.literal('public-key'),
    response: z.object({
      clientDataJSON: passkeyBase64,
      attestationObject: passkeyBase64,
    }).passthrough(),
    clientExtensionResults: z.record(z.string(), z.unknown()).optional(),
    authenticatorAttachment: z.enum(['platform', 'cross-platform']).nullish(),
  }).passthrough(),
});

export const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(40).optional(),
});

export const idParam = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, 'That link is not valid.');

/** Door check-in: a code (from the ticket or its QR) or, for a guest without their ticket, the booking picked from the list. */
export const doorCheckInInput = z
  .object({ code: codeField.optional(), booking_id: idParam.optional() })
  .refine((v) => v.code || v.booking_id, { message: 'Enter the booking code.', path: ['code'] });

export const staffInviteInput = z.object({
  email,
  label: z
    .string()
    .trim()
    .max(60, 'Keep the note under 60 characters.')
    .nullish()
    .transform((v) => v || null),
});

/** The secret from an invite link. Anything that is not the right secret is simply "not valid", never a field error. */
export const inviteTokenInput = z.object({ token: z.string().trim().max(200).default('') });

/** Validate input and throw a 400 HttpError with a per-field message map. */
export function parse(schema, data) {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const fields = {};
  for (const issue of result.error.issues) {
    const key = issue.path.join('.') || '_';
    if (!(key in fields)) fields[key] = issue.message;
  }
  throw new HttpError(400, Object.values(fields)[0] ?? 'Check the details and try again.', 'validation_error', fields);
}

/** A payment reference as we create them (ENT + 32 hex), or Paystack's own return value. */
export const referenceParam = z
  .string({ error: 'That payment reference is not valid.' })
  .trim()
  .regex(/^[A-Za-z0-9_.-]{6,100}$/, 'That payment reference is not valid.');
export const verifyInput = z.object({ reference: referenceParam });

export const refundRecordInput = z.object({
  method: z.enum(['paystack', 'mpesa', 'bank', 'other']),
  external_reference: z.string().trim().min(3, 'Enter the transfer or gateway refund reference.').max(120),
  note: z.string().trim().max(300).nullish().transform(v => v || null),
});

export const payoutRequestInput = z.object({
  amount: z.number({ error: 'Enter a payout amount.' }).finite().int('Enter a whole amount in Kenyan shillings.').min(100, 'The minimum payout request is KSh 100.').max(10_000_000, 'That payout amount is too high.'),
  method: z.literal('mpesa'),
  destination: z.string().trim().regex(/^(?:\+254|254|0)(?:7|1)\d{8}$/, 'Enter a valid Kenyan M-Pesa number, for example 0712345678.'),
});
export const payoutStatusQuery = z.object({ status: z.enum(['all','pending','approved','rejected','paid']).default('all') });
export const payoutReviewInput = z.object({ decision: z.enum(['approved','rejected']), note: z.string().trim().max(500).nullish().transform(v => v || null) }).refine(v => v.decision !== 'rejected' || Boolean(v.note), { error: 'Add a short reason when rejecting a payout.', path: ['note'] });
export const payoutPaidInput = z.object({ external_reference: z.string().trim().min(3).max(120) });
export const demoOutcomeInput = z.object({ outcome: z.enum(['success', 'failed'], { error: 'Choose pay or decline.' }) });

// ---------- Host profile ----------

const https = (label) =>
  z
    .string()
    .trim()
    .max(300, `${label} is too long.`)
    .nullish()
    .transform((v) => v || null)
    .refine((v) => v === null || /^https:\/\/\S+$/i.test(v), `${label} must start with https://`);

/** A social account: a handle ("@name", "name") or a link on that site. Always stored as a link on that site. */
const social = (label, site, domains) =>
  z
    .string()
    .trim()
    .max(300, `${label} is too long.`)
    .nullish()
    .transform((v, ctx) => {
      if (!v) return null;
      if (/^https?:\/\//i.test(v)) {
        let url;
        try { url = new URL(v); } catch { ctx.addIssue({ code: 'custom', message: `That ${label} link isn’t valid.` }); return z.NEVER; }
        const host = url.hostname.toLowerCase().replace(/^www\./, '');
        if (url.protocol !== 'https:' || !domains.some((d) => host === d || host.endsWith(`.${d}`))) {
          ctx.addIssue({ code: 'custom', message: `Use a ${label} link (${domains[0]}) or just your handle.` });
          return z.NEVER;
        }
        return url.toString();
      }
      const handle = v.replace(/^@/, '');
      if (!/^[A-Za-z0-9._-]{1,60}$/.test(handle)) {
        ctx.addIssue({ code: 'custom', message: `Enter your ${label} handle (letters, numbers, dots) or a link.` });
        return z.NEVER;
      }
      return `https://${site}/${handle}`;
    });

export const hostProfileInput = z.object({
  display_name: z.string({ error: 'Enter the name people will see.' }).trim().min(2, 'Enter the name people will see (at least 2 characters).').max(80, 'That name is too long (max 80 characters).'),
  bio: optionalText(1000, 'The description'),
  logo_url: imageUrl,
  cover_url: imageUrl,
  website_url: https('The website link'),
  instagram_url: social('Instagram', 'instagram.com', ['instagram.com']),
  facebook_url: social('Facebook', 'facebook.com', ['facebook.com', 'fb.com']),
  x_url: social('X', 'x.com', ['x.com', 'twitter.com']),
  contact_email: z.string().trim().max(120, 'That email address is too long.').nullish().transform((v) => v || null).refine((v) => v === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Enter a valid email address.'),
  contact_phone: z.string().trim().max(30, 'That phone number is too long.').nullish().transform((v) => v || null).refine((v) => v === null || /^[+0-9][0-9 ()-]{6,29}$/.test(v), 'Enter a phone number with digits, spaces, + or ( ) only.'),
});

// ---------- Becoming a host, the admin area and the attendee profile ----------

const phone = z
  .string()
  .trim()
  .max(30, 'That phone number is too long.')
  .nullish()
  .transform((v) => v || null)
  .refine((v) => v === null || /^[+0-9][0-9 ()-]{6,29}$/.test(v), 'Enter a phone number with digits, spaces, + or ( ) only.');

export const applicationInput = z.object({
  brand_name: z.string({ error: 'Enter the name you host under.' }).trim().min(2, 'Enter the name you host under (at least 2 characters).').max(80, 'That name is too long (max 80 characters).'),
  about: z
    .string({ error: 'Tell us a little about the events you want to run.' })
    .trim()
    .min(20, 'Tell us a little more, at least 20 characters, so we know what you plan to host.')
    .max(1000, 'That is too long (max 1000 characters).'),
  event_types: optionalText(200, 'The kinds of events'),
  website_url: https('The website link'),
  instagram_url: social('Instagram', 'instagram.com', ['instagram.com']),
  phone,
});

export const reviewInput = z
  .object({
    decision: z.enum(['approved', 'rejected'], { error: 'Choose approve or reject.' }),
    note: optionalText(500, 'The note'),
  })
  .refine((v) => v.decision === 'approved' || v.note, { message: 'Tell the applicant why, so they know what to change.', path: ['note'] });

export const roleInput = z.object({ role: z.enum(['organizer', 'attendee'], { error: 'Choose organizer or attendee.' }) });

export const applicationStatusQuery = z.object({ status: z.enum(['pending', 'approved', 'rejected', 'all']).default('pending') });
export const userSearchQuery = z.object({ q: z.string().trim().max(100).optional() });

export const profileInput = z.object({
  first_name: z.string({ error: 'Enter your first name.' }).trim().min(1, 'Enter your first name.').max(60, 'That name is too long.'),
  last_name: optionalText(60, 'The last name'),
  phone_number: registerInput.shape.phone_number,
  location: optionalText(80, 'The town or area'),
});

export const passwordChangeInput = z.object({
  current_password: z.string({ error: 'Enter your current password.' }).min(1, 'Enter your current password.').max(128),
  new_password: registerInput.shape.password,
});

export const emailChangeInput = z.object({
  email,
  password: z.string({ error: 'Enter your password to confirm.' }).min(1, 'Enter your password to confirm.').max(128),
});

export const featuredInput = z.object({ featured: z.boolean({ error: 'Say whether the event should be featured.' }) });

// ---------- Cancelling an event, notifications and browser push (v10) ----------
export const cancelEventInput = z.object({
  reason: z
    .string({ error: 'Tell guests why the event is cancelled.' })
    .trim()
    .min(3, 'Tell guests why the event is cancelled.')
    .max(500, 'Keep the reason under 500 characters.'),
});

export const markReadInput = z
  .object({
    ids: z.array(z.number().int().positive()).max(100).optional(),
    all: z.boolean().optional(),
  })
  .refine((v) => v.all === true || (v.ids?.length ?? 0) > 0, { error: 'Say which notifications to mark as read.' });

export const notificationsQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(30) });

// A WhatsApp number must be in international form: + then country code and number, digits only.
export const notificationPrefsInput = z
  .object({
    tickets_push: z.boolean().optional(),
    news_in_app: z.boolean().optional(),
    news_push: z.boolean().optional(),
    tickets_whatsapp: z.boolean().optional(),
    whatsapp_number: z
      .string()
      .trim()
      .regex(/^\+[1-9][0-9]{7,14}$/, 'Enter the number with + and the country code, for example +254712345678.')
      .nullish()
      .transform((v) => v || null),
    whatsapp_consent: z.boolean().optional(),
  })
  .strict();

// What a browser gives us from PushSubscription.toJSON(). The endpoint is a private address, so it is only ever stored, never shown.
export const pushSubscriptionInput = z.object({
  endpoint: z.string().trim().max(1000).regex(/^https:\/\/\S+$/, 'That is not a valid push address.'),
  keys: z.object({
    p256dh: z.string().trim().min(20).max(200),
    auth: z.string().trim().min(8).max(100),
  }),
});

export const pushEndpointInput = z.object({ endpoint: z.string().trim().max(1000).regex(/^https:\/\/\S+$/, 'That is not a valid push address.') });
