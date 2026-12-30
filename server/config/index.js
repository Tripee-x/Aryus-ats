require('dotenv').config();

const REQUIRED = ['JWT_SECRET', 'ENCRYPTION_KEY', 'DATABASE_URL'];

// Fail loudly at boot on missing vars. Called once from index.js, never imported by
// pure services/tests, which take their secrets as constructor args.
function loadConfig() {
  const missing = REQUIRED.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}. Copy .env.example to .env and fill them in — never falls back to a default secret.`
    );
  }

  if (process.env.ENCRYPTION_KEY.length < 32) {
    throw new Error('ENCRYPTION_KEY must be at least 32 characters (used as AES-256-GCM key material).');
  }

  return {
    port: Number(process.env.PORT) || 4000,
    nodeEnv: process.env.NODE_ENV || 'development',
    databaseUrl: process.env.DATABASE_URL,
    jwtSecret: process.env.JWT_SECRET,
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
    encryptionKey: process.env.ENCRYPTION_KEY,
    corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    bcryptRounds: Number(process.env.BCRYPT_ROUNDS) || 12,
    screeningBatchConcurrency: Number(process.env.SCREENING_BATCH_CONCURRENCY) || 3,
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  };
}

module.exports = { loadConfig };
