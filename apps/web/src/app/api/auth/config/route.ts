import { json, route } from "@/lib/http";
import { emailCodesBySmtp, env } from "@/lib/env";

/** Public auth configuration for web/mobile clients (no secrets). */
export const GET = route(async () =>
  json({
    mode: env.auth.mode,
    /** "app": sign-in / sign-up codes are emailed by this server (POST /api/auth/email); "none": email isn't set up (password sign-in only). */
    emailCodes: emailCodesBySmtp() ? "app" : "none",
  }),
);
