import { wireAuth } from "../features/auth-form.js";

wireAuth({ endpoint: "/api/auth/register", fields: ["first_name", "last_name", "email", "phone_number", "password"] });
