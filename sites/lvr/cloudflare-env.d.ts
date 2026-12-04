declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    ASSOCIATION_API_URL?: string;
    ASSOCIATION_MCP_API_KEY?: string;
    LVR_VAULT_KEY?: string;
    LVR_OWNER_EMAIL?: string;
    LVR_ASSOCIATION_TEST_MODE?: string;
    LVR_PUBLIC_URL?: string;
    TWILIO_ACCOUNT_SID?: string;
    TWILIO_AUTH_TOKEN?: string;
    TWILIO_VERIFY_SERVICE_SID?: string;
    TWILIO_MESSAGING_SERVICE_SID?: string;
    SENDGRID_API_KEY?: string;
    LVR_EMAIL_FROM?: string;
  }
}
