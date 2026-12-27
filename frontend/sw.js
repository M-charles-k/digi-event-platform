/* digi's service worker. It does two things only: show a browser notification when the server pushes one, and open the right page
   when someone taps it. It caches nothing and never touches the page's requests. */

const ICON = "/assets/brand/app-icon-192.png";

// Only a path on this site may be opened from a notification.
const sitePath = (value) => (typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\") ? value : "/notifications");

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "digi", body: event.data ? event.data.text() : "" };
  }
  const url = sitePath(data.url);
  event.waitUntil(
    self.registration.showNotification(String(data.title || "digi").slice(0, 120), {
      body: String(data.body || "").slice(0, 300),
      icon: ICON,
      badge: ICON,
      tag: url, // a second message about the same page replaces the first instead of stacking up
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(sitePath(event.notification.data?.url), self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => w.url === target) ?? windows[0];
      if (open && "focus" in open) {
        if (open.url !== target && "navigate" in open) return open.navigate(target).then((c) => c?.focus());
        return open.focus();
      }
      return self.clients.openWindow(target);
    }),
  );
});
