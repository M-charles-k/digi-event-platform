/* Turning browser notifications on and off for this browser. The browser asks the person for permission; the server
   stores the address the browser gives back and sends messages to it (see backend/src/notify). Nothing here runs until
   the person presses the button. */

import { api } from "../core/api.js";

export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

// The public key arrives as URL-safe base64; the browser wants bytes.
function keyBytes(key) {
  const padded = key.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(key.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

async function registration() {
  return (await navigator.serviceWorker.getRegistration("/")) ?? navigator.serviceWorker.register("/sw.js", { scope: "/" });
}

/** "unsupported", "blocked" (the person said no in the browser), "on" (this browser is subscribed) or "off". */
export async function pushState() {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    return (await reg?.pushManager.getSubscription()) && Notification.permission === "granted" ? "on" : "off";
  } catch {
    return "off";
  }
}

/** Ask permission, subscribe this browser, and tell the server. Throws a sentence the person can read. */
export async function enablePush(publicKey) {
  if (!pushSupported()) throw new Error("This browser can’t show notifications from digi.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notifications are blocked for digi in this browser. Allow them in the browser’s site settings, then try again.");
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const subscription = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  await api.post("/api/notifications/push", subscription.toJSON());
}

/** Stop notifications on this browser, here and on the server. */
export async function disablePush() {
  const reg = await navigator.serviceWorker?.getRegistration("/");
  const subscription = await reg?.pushManager.getSubscription();
  if (!subscription) return;
  try {
    await api.del("/api/notifications/push", { endpoint: subscription.endpoint });
  } finally {
    await subscription.unsubscribe();
  }
}
