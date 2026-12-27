import { api } from "../core/api.js";
import { setUser, safeRedirect } from "../core/session.js";

const messageFor = (error) => {
  if (error?.name === "NotAllowedError" || error?.code === "ERROR_CEREMONY_ABORTED") {
    return "Passkey sign-in was cancelled. You can try again or use your password.";
  }
  if (["webauthn_credential_not_found", "user_not_found"].includes(error?.code)) {
    return "No Digi passkey was found for this device. Use your password or Google sign-in.";
  }
  if (error?.code === "passkey_disabled") {
    return "Passkey sign-in is not enabled for this Digi account yet. Use your password or Google sign-in.";
  }
  return "We couldn't verify that passkey. Please try again or use your password.";
};

/** Passkeys are deliberately initialized only on /login; no landing-page prompt or conditional autofill. */
export async function initPasskeyLogin() {
  const region = document.getElementById("passkey-auth");
  const button = document.getElementById("passkey-btn");
  if (!region || !button) return;

  let config;
  try {
    config = await api.get("/api/auth/passkey-config");
  } catch {
    return; // Keep ordinary password and Google sign-in available if feature discovery fails.
  }

  if (!config?.enabled || !window.isSecureContext || !window.PublicKeyCredential || !window.supabase?.createClient) return;

  const client = window.supabase.createClient(config.url, config.key, {
    auth: {
      experimental: { passkey: true },
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  region.hidden = false;
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    const original = button.querySelector("span")?.textContent || "Sign in with a passkey";
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    const label = button.querySelector("span");
    if (label) label.textContent = "Verifying passkey…";
    const alertBox = document.getElementById("form-alert");
    alertBox.textContent = "";
    alertBox.className = "";

    try {
      const { data, error } = await client.auth.signInWithPasskey();
      if (error) throw error;
      const session = data?.session;
      if (!session?.access_token || !session?.refresh_token) {
        throw new Error("The identity provider did not return a complete session.");
      }

      // The backend verifies the access token with Supabase before issuing Digi's HttpOnly cookies.
      const result = await api.post("/api/auth/session", {
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_in: session.expires_in,
      });
      if (!result?.user) throw new Error("The verified session did not contain a user.");
      setUser(result.user);
      const destination = safeRedirect(new URLSearchParams(location.search).get("redirect"));
      location.assign(destination);
    } catch (error) {
      alertBox.className = "alert alert--error";
      alertBox.textContent = messageFor(error);
      alertBox.focus();
      button.disabled = false;
      button.removeAttribute("aria-busy");
      if (label) label.textContent = original;
    }
  });
}
