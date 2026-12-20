import { wireAuth } from "../features/auth-form.js";

wireAuth({ endpoint: "/api/auth/login", fields: ["email", "password"] });
