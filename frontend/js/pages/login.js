import { wireAuth } from "../features/auth-form.js";
import { initPasskeyLogin } from "../features/passkey-auth.js";

wireAuth({ endpoint: "/api/auth/login", fields: ["email", "password"] });
initPasskeyLogin();
