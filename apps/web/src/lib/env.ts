import "server-only";
import { createHmac } from "node:crypto";

/**
 * Central place for server configuration. Nothing in this file is sent to the browser.
 * Modes are derived from which credentials are present, so the app never pretends a
 * service is live when it is not.
 */
const isProd = process.env.NODE_ENV === "production";

function read(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}

// MongoDB (Atlas or self-hosted). MONGODB_URI, or MONGO_URL / DATABASE_URL when it is a mongodb:// URL.
const mongoUrl = read("MONGODB_URI") ?? read("MONGO_URL") ?? (/^mongodb(\+srv)?:\/\//.test(read("DATABASE_URL") ?? "") ? read("DATABASE_URL") : undefined);

/** Database name: MONGODB_DB, else the one in the connection string's path, else "freshbasket". */
function mongoDbName(url: string | undefined): string {
  const explicit = read("MONGODB_DB");
  if (explicit) return explicit;
  const m = url ? /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/.exec(url) : null;
  return m?.[1] ? decodeURIComponent(m[1]) : "freshbasket";
}

/**
 * APP_SECRET signs the app's own tokens (sessions, payment links). If it isn't set, derive one from
 * the database URL (server-only) so a fresh install still works. Setting APP_SECRET is recommended:
 * changing it signs everybody out.
 */
function derivedSecret(): string | undefined {
  return mongoUrl ? createHmac("sha256", mongoUrl).update("fresh-basket:app-secret:v1").digest("hex") : undefined;
}
const razorpayKeyId = read("RAZORPAY_KEY_ID");
const razorpayKeySecret = read("RAZORPAY_KEY_SECRET");
const razorpayWebhookSecret = read("RAZORPAY_WEBHOOK_SECRET");

// Dev login, local uploads and the built-in dev secret: never on a Vercel production deployment, even
// if ALLOW_DEV_MODE=true is set there by mistake (it would let anyone sign in as admin).
const devFeaturesAllowed = (!isProd || read("ALLOW_DEV_MODE") === "true") && read("VERCEL_ENV") !== "production";

const DEV_APP_SECRET = "dev-only-insecure-secret-change-me-0123456789";

export const env = {
  isProd,
  mongoUrl: mongoUrl ?? "mongodb://127.0.0.1:27017/freshbasket",
  mongoConfigured: Boolean(mongoUrl),
  mongoDbName: mongoDbName(mongoUrl),
  appUrl: read("NEXT_PUBLIC_APP_URL") ?? (read("VERCEL_PROJECT_PRODUCTION_URL") ? `https://${read("VERCEL_PROJECT_PRODUCTION_URL")}` : "http://localhost:3000"),
  appSecret: read("APP_SECRET") ?? derivedSecret() ?? (devFeaturesAllowed ? DEV_APP_SECRET : undefined),

  /**
   * "accounts": email + password / email-code accounts stored in MongoDB (users collection).
   * "dev": development sign-in with just an email (never in production).
   */
  auth: {
    mode: (mongoUrl ? "accounts" : devFeaturesAllowed ? "dev" : "unconfigured") as "accounts" | "dev" | "unconfigured",
  },

  /** Uploaded images are stored in MongoDB (GridFS) and served from /api/files/<id>. */
  storage: {
    mode: (mongoUrl || devFeaturesAllowed ? "gridfs" : "none") as "gridfs" | "none",
    bucket: read("UPLOADS_BUCKET") ?? "uploads",
  },

  payments: {
    online: (razorpayKeyId && razorpayKeySecret && razorpayWebhookSecret
      ? "razorpay"
      : // Test payments never on a Vercel production deploy, even with ALLOW_DEV_MODE (they'd mark orders paid for free).
        devFeaturesAllowed && read("PAYMENTS_MOCK") !== "false" && read("VERCEL_ENV") !== "production"
        ? "mock"
        : null) as "razorpay" | "mock" | null,
    razorpayKeyId,
    razorpayKeySecret,
    razorpayWebhookSecret,
    reservationMinutes: Number(read("PAYMENT_RESERVATION_MINUTES") ?? 15),
  },

  /**
   * WhatsApp Business Platform (Cloud API) for automatic order updates. Server-only secrets.
   * Off unless the access token and phone number ID are set; each event also needs an approved
   * template name (see README → WhatsApp order updates).
   */
  whatsappCloud: {
    accessToken: read("WHATSAPP_CLOUD_ACCESS_TOKEN"),
    phoneNumberId: read("WHATSAPP_CLOUD_PHONE_NUMBER_ID"),
    apiVersion: read("WHATSAPP_CLOUD_API_VERSION") ?? "v21.0",
    apiBase: read("WHATSAPP_CLOUD_API_BASE") ?? "https://graph.facebook.com",
    language: read("WHATSAPP_TEMPLATE_LANGUAGE") ?? "en",
    templates: {
      confirmed: read("WHATSAPP_TEMPLATE_ORDER_CONFIRMED"),
      packed: read("WHATSAPP_TEMPLATE_ORDER_PACKED"),
      out_for_delivery: read("WHATSAPP_TEMPLATE_OUT_FOR_DELIVERY"),
      delivered: read("WHATSAPP_TEMPLATE_ORDER_DELIVERED"),
    },
  },

  /**
   * Outgoing email over SMTP (Nodemailer), e.g. Gmail with an app password, Zoho, Brevo or Amazon SES.
   * Server-only secrets. Sign-in codes, account confirmation and password-reset emails go out this way.
   */
  smtp: {
    host: read("SMTP_HOST"),
    port: Number(read("SMTP_PORT") ?? 587),
    /** TLS from the first byte (port 465). Port 587 upgrades with STARTTLS. */
    secure: read("SMTP_SECURE") ? read("SMTP_SECURE") === "true" : Number(read("SMTP_PORT") ?? 587) === 465,
    user: read("SMTP_USER"),
    pass: read("SMTP_PASS"),
    /** "Rams Fresh Basket <orders@example.com>"; defaults to SMTP_USER. */
    from: read("MAIL_FROM"),
  },

  cronSecret: read("CRON_SECRET"),
  devFeaturesAllowed,
};

/** Sign-in codes and account emails can be sent (SMTP is set up). Without it, accounts need a password and no email. */
export function emailCodesBySmtp(): boolean {
  return Boolean(env.smtp.host && env.smtp.user && env.smtp.pass && env.auth.mode === "accounts" && env.appSecret);
}

export function requireAppSecret(): string {
  if (!env.appSecret) throw new Error("APP_SECRET is not configured");
  return env.appSecret;
}
