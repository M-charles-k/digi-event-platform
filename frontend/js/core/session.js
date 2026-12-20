import { api } from "./api.js";

let cached = null;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Asks the server who is signed in. A busy server (429), a 5xx or a dropped connection is retried a couple of times;
 *  if it still fails the answer is "nobody" for this page only, and it is not remembered as the truth. */
async function fetchUser() {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return (await api.get("/api/auth/me")).user ?? null;
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) return null; // the server answered: signed out
      if (attempt < 2) await wait(600 * (attempt + 1));
    }
  }
  cached = null; // let the next call ask again instead of keeping a guess
  return null;
}

export function getUser() {
  cached ??= fetchUser();
  return cached;
}

export function setUser(user) {
  cached = Promise.resolve(user);
  document.documentElement.dataset.session = user ? "in" : "out";
  // The menu shows host and admin items by role (see the [data-for] rules in app.css). The server decides what
  // each role may actually do; this only decides what is worth showing.
  if (user) document.documentElement.dataset.role = user.role || "attendee";
  else delete document.documentElement.dataset.role;
}

/** Only same-site paths are allowed as a post-login destination (no open redirects). */
export function safeRedirect(value, fallback = "/") {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\")
    ? value
    : fallback;
}

/** Resolves to the user, or sends the visitor to sign in and resolves to null. */
export async function requireUser() {
  const user = await getUser();
  if (!user) {
    location.replace(`/login?redirect=${encodeURIComponent(location.pathname + location.search)}`);
    return null;
  }
  return user;
}

export const canHost = (user) => user?.role === "organizer" || user?.role === "admin";

/** Resolves to the user when they can host events. Attendees are sent to the page where they ask to become a host. */
export async function requireHost() {
  const user = await requireUser();
  if (!user) return null;
  if (!canHost(user)) {
    location.replace("/become-organizer");
    return null;
  }
  return user;
}

/** Sign out. By default go to the home page; pass false to stay on (and reload) the current page. */
export async function signOut(goHome = true) {
  try { await api.post("/api/auth/logout"); } catch { /* cookie may already be gone */ }
  setUser(null);
  if (goHome) location.assign("/");
  else location.reload();
}
