import { createPushSender, pushProblems } from './push.js';
import { createWhatsApp, whatsappProblems } from './whatsapp.js';

export { pushProblems, whatsappProblems };

/** Problems with the notification settings, as sentences a person can act on. Empty when everything is fine. */
export const notifyProblems = (config) => [...pushProblems(config), ...whatsappProblems(config)];

const MAX_PARALLEL = 8;
const BATCH = 100;
const MAX_ROUNDS = 10;

/**
 * Sends the browser-push and WhatsApp messages that a person's own action created (cancelling an event, moving it, approving a
 * host). The database keeps the queue and only hands the caller the messages their own action made, so no service key is needed.
 * Sending never delays or fails the request that caused it: dispatch() runs in the background and logs what goes wrong.
 */
export function createNotifier({ config, store, push = createPushSender(config), whatsapp = createWhatsApp({ config }), log = console }) {
  const inflight = new Set();

  async function deliver(ctx, d) {
    const done = (status, error = null, gone = false) => store.notifications.finish(ctx, d.id, status, error, gone);
    try {
      if (d.channel === 'push') {
        if (!push.enabled) return await done('skipped', 'Browser push is not switched on');
        try {
          await push.send({ endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth }, { title: d.title, body: String(d.body ?? '').slice(0, 300), url: d.url ?? '/notifications' });
        } catch (error) {
          const gone = error?.statusCode === 404 || error?.statusCode === 410;
          return await done('failed', gone ? `HTTP ${error.statusCode}: the browser no longer accepts messages` : String(error?.message ?? error).slice(0, 200), gone);
        }
        return await done('sent');
      }
      if (d.channel === 'whatsapp') {
        if (!whatsapp.enabled) return await done('skipped', 'WhatsApp is not switched on');
        try {
          await whatsapp.send({ to: d.phone, title: d.title, body: d.body });
        } catch (error) {
          return await done('failed', String(error?.message ?? error).slice(0, 200));
        }
        return await done('sent');
      }
      return await done('skipped', 'Unknown channel');
    } catch (error) {
      log.warn('[notify] could not record a delivery:', error?.message ?? error);
    }
  }

  async function run(ctx) {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const batch = await store.notifications.claim(ctx, BATCH);
      if (!batch.length) return;
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(MAX_PARALLEL, batch.length) }, async () => {
          while (next < batch.length) await deliver(ctx, batch[next++]);
        }),
      );
      if (batch.length < BATCH) return;
    }
  }

  return {
    /** What the browser needs to know: whether push works (and the public key to subscribe with) and whether WhatsApp is on. */
    publicConfig: () => ({ push: { enabled: push.enabled, public_key: push.publicKey }, whatsapp: { enabled: whatsapp.enabled } }),
    pushEnabled: push.enabled,
    whatsappEnabled: whatsapp.enabled,

    /** Send what the caller's action queued. Starts at once, never throws, and is not waited for by the request. */
    dispatch(ctx) {
      const job = run(ctx)
        .catch((error) => log.warn('[notify] could not send notifications:', error?.message ?? error))
        .finally(() => inflight.delete(job));
      inflight.add(job);
      return job;
    },

    /** Resolves when everything started so far has finished (used by tests and on shutdown). */
    idle: async () => {
      while (inflight.size) await Promise.all([...inflight]);
    },
  };
}
