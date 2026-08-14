/**
 * ConfigModule.forRoot() reads and validates the environment at import time —
 * before any beforeAll hook runs. The webhook signature secret therefore has to
 * be in place before the app module is even loaded.
 */
process.env.WHATSAPP_APP_SECRET = 'test-app-secret';
process.env.WHATSAPP_VERIFY_TOKEN = 'ecp-verify-token';
