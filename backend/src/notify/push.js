/**
 * Browser push (Web Push with VAPID keys). Off until VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set.
 * The web-push package is only loaded when the first message is sent. `importer` can be swapped so tests never touch the network.
 */
export function pushProblems(config) {
  const v = config.notify.vapid;
  const problems = [];
  if (!v.publicKey && !v.privateKey) return problems;
  if (!v.publicKey || !v.privateKey) problems.push('Browser push needs both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY. Create a pair with:  npx web-push generate-vapid-keys');
  if (v.publicKey && !/^[A-Za-z0-9_-]{87}$/.test(v.publicKey)) problems.push('VAPID_PUBLIC_KEY is not a valid key. Create a pair with:  npx web-push generate-vapid-keys');
  if (v.privateKey && !/^[A-Za-z0-9_-]{43}$/.test(v.privateKey)) problems.push('VAPID_PRIVATE_KEY is not a valid key. Create a pair with:  npx web-push generate-vapid-keys');
  if (!/^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/\S+)$/.test(v.subject)) {
    problems.push('Browser push needs VAPID_SUBJECT: mailto:you@example.com or your https:// site address (push services use it to reach you). It is filled in from SUPPORT_EMAIL or an https PUBLIC_URL when those are set.');
  }
  return problems;
}

export function createPushSender(config, { importer = () => import('web-push') } = {}) {
  const v = config.notify.vapid;
  const problems = pushProblems(config);
  if (problems.length) throw new Error(problems.join('\n'));
  const enabled = Boolean(v.publicKey && v.privateKey);
  let lib = null;

  return {
    enabled,
    publicKey: enabled ? v.publicKey : null,

    /** Send one message to one browser. A browser that has gone away throws an error with statusCode 404 or 410. */
    async send(subscription, payload) {
      if (!enabled) throw new Error('Browser push is not switched on');
      lib ??= await importer();
      await lib.sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } }, JSON.stringify(payload), {
        vapidDetails: { subject: v.subject, publicKey: v.publicKey, privateKey: v.privateKey },
        TTL: 2 * 24 * 3600,
        urgency: 'normal',
        timeout: 10_000,
      });
    },
  };
}
