/**
 * WhatsApp through Meta's WhatsApp Cloud API. OFF unless WHATSAPP=on and every credential is set; when it is off
 * nothing is sent, the site says plainly that it is off, and nobody can opt in. `fetchImpl` can be swapped so tests never touch the network.
 *
 * WhatsApp only lets a business start a conversation with an approved message template, so the message is one template with a
 * single {{1}} slot (for example the template body "digi update: {{1}}") and the update text is placed in that slot.
 */
const GRAPH = 'https://graph.facebook.com';

export function whatsappProblems(config) {
  const c = config.notify.whatsapp;
  if (c.mode !== 'on') return c.mode === 'off' ? [] : [`WHATSAPP must be on or off (it is "${c.mode}").`];
  const problems = [];
  if (!c.token) problems.push('WHATSAPP=on needs WHATSAPP_TOKEN (the access token from your Meta app).');
  if (!c.phoneNumberId) problems.push('WHATSAPP=on needs WHATSAPP_PHONE_NUMBER_ID (the ID of the business phone number in the WhatsApp Cloud API).');
  if (!c.template) problems.push('WHATSAPP=on needs WHATSAPP_TEMPLATE (the name of an approved message template with one {{1}} slot).');
  if (c.phoneNumberId && !/^\d{5,25}$/.test(c.phoneNumberId)) problems.push('WHATSAPP_PHONE_NUMBER_ID should be only digits.');
  if (c.template && !/^[a-z0-9_]{1,512}$/.test(c.template)) problems.push('WHATSAPP_TEMPLATE should be the template name in lowercase letters, digits and underscores.');
  return problems;
}

/** A template parameter cannot hold new lines, tabs or long runs of spaces, and has a length limit. */
export const templateText = (title, body) =>
  `${title}${body ? `. ${body}` : ''}`
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, 600);

export function createWhatsApp({ config, fetchImpl = fetch }) {
  const c = config.notify.whatsapp;
  const problems = whatsappProblems(config);
  if (problems.length) throw new Error(problems.join('\n'));
  const enabled = c.mode === 'on';

  return {
    enabled,

    /** Send one update to a number like +254712345678. Throws with a short reason when WhatsApp refuses. */
    async send({ to, title, body }) {
      if (!enabled) throw new Error('WhatsApp is not switched on');
      if (!/^\+[1-9]\d{7,14}$/.test(String(to))) throw new Error('That is not a valid WhatsApp number');
      const res = await fetchImpl(`${GRAPH}/${c.apiVersion}/${c.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: String(to).slice(1),
          type: 'template',
          template: { name: c.template, language: { code: c.templateLang }, components: [{ type: 'body', parameters: [{ type: 'text', text: templateText(title, body) }] }] },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return;
      let reason = '';
      try {
        reason = String((await res.json())?.error?.message ?? '');
      } catch {
        /* not JSON */
      }
      throw new Error(`WhatsApp said HTTP ${res.status}${reason ? `: ${reason.slice(0, 160)}` : ''}`);
    },
  };
}
