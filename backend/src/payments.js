import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from './errors.js';

const PAYSTACK = 'https://api.paystack.co';
const UNAVAILABLE = 'The payment service isn’t responding right now. Please try again in a moment.';

/** Problems with the payment settings, as sentences a person can act on. Empty when everything is fine. */
export function paymentProblems(config) {
  const c = config.payments;
  const problems = [];
  if (!['paystack', 'demo', 'off'].includes(c.mode)) problems.push(`PAYMENTS must be paystack, demo or off (it is "${c.mode}").`);
  if (c.mode === 'paystack' && !c.paystackKey) problems.push('PAYMENTS=paystack needs PAYSTACK_SECRET_KEY (the sk_test_… or sk_live_… key from your Paystack dashboard).');
  if (c.mode === 'paystack' && c.paystackKey && !/^sk_(test|live)_/.test(c.paystackKey)) problems.push('PAYSTACK_SECRET_KEY should start with sk_test_ or sk_live_. Use the secret key, not the public one.');
  if (c.mode === 'demo' && config.isProd && !config.demo) problems.push('PAYMENTS=demo is a pretend checkout, so in production it also needs DEMO_MODE=1. Use PAYMENTS=paystack for real payments.');
  if (c.mode !== 'off' && config.store === 'supabase') {
    if (!c.dbSecret) problems.push('Payments with Supabase need PAYMENTS_DB_SECRET: a long random value you also store in the database (see the README).');
    else if (c.dbSecret.length < 24) problems.push('PAYMENTS_DB_SECRET must be at least 24 characters.');
  }
  return problems;
}

/**
 * Everything about taking money. The store holds the bookings and payment records; this file talks to Paystack
 * and decides what a payment result means. `fetchImpl` can be swapped so tests never touch the network.
 */
export function createPayments({ config, store, fetchImpl = fetch }) {
  const c = config.payments;
  const problems = paymentProblems(config);
  if (problems.length) throw new Error(problems.join('\n'));
  const mode = c.mode;

  const needsPayment = (event) => mode !== 'off' && Number(event.price) > 0;

  async function paystack(method, path, body) {
    let res;
    try {
      res = await fetchImpl(`${PAYSTACK}${path}`, {
        method,
        headers: { Authorization: `Bearer ${c.paystackKey}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      console.error('[paystack] request failed:', error.message);
      throw new HttpError(502, UNAVAILABLE, 'payment_unavailable');
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* not JSON */
    }
    if (res.status === 404) return { missing: true };
    if (!res.ok || !json?.status) {
      console.error('[paystack]', res.status, json?.message ?? '');
      throw new HttpError(502, UNAVAILABLE, 'payment_unavailable');
    }
    return json.data;
  }

  return {
    mode,
    needsPayment,

    /** Begin a payment for a booking that is waiting for one. Returns where to send the person. */
    async checkout(ctx, booking, origin) {
      const attempt = await store.payments.begin(ctx, booking.id);
      if (mode === 'demo') {
        return { url: `${origin}/pay/demo?reference=${encodeURIComponent(attempt.reference)}`, reference: attempt.reference };
      }
      const data = await paystack('POST', '/transaction/initialize', {
        email: ctx.user.email,
        amount: String(attempt.amount_subunits), // Paystack wants the smallest unit: cents for KES
        currency: attempt.currency,
        reference: attempt.reference,
        callback_url: `${origin}/payment/return`,
        channels: ['mobile_money', 'card'], // M-Pesa and cards
        metadata: JSON.stringify({ booking_id: booking.id, event: attempt.event_title }),
      });
      if (!data?.authorization_url) throw new HttpError(502, UNAVAILABLE, 'payment_unavailable');
      return { url: data.authorization_url, reference: attempt.reference };
    },

    /**
     * Ask what happened to a payment and update the booking to match. Safe to call any number of times, from the
     * browser's return page and from the webhook. Resolves to { status } where status is paid, refund_due,
     * pending or failed. Money is only ever trusted from Paystack's own answer, never from the browser.
     */
    async settle(ctx, reference) {
      // A person can only ask about their own payments. The webhook (no person) is vouched for by its signature.
      const mine = ctx ? await store.payments.lookup(ctx, reference) : null;
      if (ctx && !mine) throw new HttpError(404, 'We couldn’t find that payment.', 'not_found');
      if (mode === 'demo') {
        return { status: mine.status === 'initiated' ? 'pending' : mine.status, booking_id: mine.booking_id };
      }
      const data = await paystack('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
      if (data.missing) return { status: 'pending', booking_id: mine?.booking_id }; // the person has not got as far as paying yet
      if (data.status === 'success') {
        const done = await store.payments.confirm({ reference, amount: Number(data.amount), currency: data.currency, commissionBps: config.finance?.commissionBps ?? 0 });
        return { status: done.payment_status, booking_id: done.booking_id };
      }
      return { status: ['failed', 'abandoned', 'reversed'].includes(data.status) ? 'failed' : 'pending', booking_id: mine?.booking_id };
    },

    /** The pretend checkout's "pay" and "decline" buttons. Only exists in demo mode. */
    async demoComplete(ctx, reference, outcome) {
      if (mode !== 'demo') throw new HttpError(404, 'That page does not exist.', 'not_found');
      const p = await store.payments.lookup(ctx, reference);
      if (!p) throw new HttpError(404, 'We couldn’t find that payment.', 'not_found');
      if (outcome !== 'success') return { status: 'failed', booking_id: p.booking_id };
      const done = await store.payments.confirm({ reference, amount: p.amount_subunits, currency: p.currency, commissionBps: config.finance?.commissionBps ?? 0 });
      return { status: done.payment_status, booking_id: done.booking_id };
    },

    /** Paystack's notification that a charge went through. The signature proves it came from them. */
    async handleWebhook(rawBody, signature) {
      if (mode !== 'paystack') throw new HttpError(404, 'That page does not exist.', 'not_found');
      const expected = createHmac('sha512', c.paystackKey).update(rawBody ?? '').digest();
      const given = Buffer.from(String(signature ?? ''), 'hex');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new HttpError(401, 'Bad signature.', 'bad_signature');
      let event;
      try {
        event = JSON.parse(rawBody.toString('utf8'));
      } catch {
        throw new HttpError(400, 'Unreadable notification.', 'bad_request');
      }
      if (event?.event !== 'charge.success' || typeof event.data?.reference !== 'string') return { handled: false };
      try {
        await this.settle(null, event.data.reference);
        return { handled: true };
      } catch (error) {
        if (error.status === 404) return { handled: false }; // a payment from some other app on the same Paystack account
        throw error; // anything else: let Paystack send it again later
      }
    },
  };
}
