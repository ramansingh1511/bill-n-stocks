/** Reads settings from the environment. In production, missing secrets stop the server. */
export function loadConfig(env = process.env) {
  const isProd = env.NODE_ENV === 'production';
  const port = Number(env.PORT || 3000);
  const cfg = {
    env: env.NODE_ENV || 'development',
    isProd,
    port,
    appOrigin: (env.APP_ORIGIN || env.RENDER_EXTERNAL_URL || `http://localhost:${port}`).replace(/\/$/, ''),
    // The main database (shops, logins): Turso (libsql://...) in production, a local file otherwise.
    databaseUrl: env.TURSO_DATABASE_URL || env.DATABASE_URL || `file:${env.DATABASE_PATH || 'var/main.db'}`,
    databaseAuthToken: env.TURSO_AUTH_TOKEN || '',
    // Key that encrypts each shop's database token: 32 random bytes, base64 (openssl rand -base64 32).
    shopTokenKey: env.SHOP_TOKEN_KEY || '',
    // Local files as shop databases: development and tests only.
    allowLocalShopDb: !isProd && env.ALLOW_LOCAL_SHOP_DB !== 'false',
    maxOpenShops: Number(env.MAX_OPEN_SHOPS || 100),
    clientIpHeader: (env.CLIENT_IP_HEADER ?? (env.RENDER === 'true' ? 'cf-connecting-ip' : '')).toLowerCase(),
    trustProxy: env.TRUST_PROXY ? (Number.isNaN(Number(env.TRUST_PROXY)) ? env.TRUST_PROXY : Number(env.TRUST_PROXY)) : false,
    // scrypt at N=2^15, r=8, p=3: one of OWASP's equally strong settings, about 32 MB per hash.
    scrypt: { N: Number(env.SCRYPT_N || 32768), r: 8, p: Number(env.SCRYPT_P || 3) },
    hashing: {
      concurrency: Number(env.HASH_CONCURRENCY || 2),
      maxQueue: Number(env.HASH_QUEUE || 100),
      maxWaitMs: Number(env.HASH_WAIT_MS || 15000),
    },
    sessionDays: Number(env.SESSION_DAYS || 30),
    logSlowMs: env.LOG_SLOW_MS !== undefined ? Number(env.LOG_SLOW_MS) : 500,
    // Meta's WhatsApp Cloud API. Another address only outside production (tests use a stand-in for Meta).
    whatsappApiBase: (!isProd && env.WHATSAPP_API_BASE) || 'https://graph.facebook.com/v26.0',
    whatsappTimeoutMs: Number(env.WHATSAPP_TIMEOUT_MS || 20000),
    logSummaryMinutes: env.LOG_SUMMARY_MINUTES !== undefined ? Number(env.LOG_SUMMARY_MINUTES) : 15,
  };

  const problems = [];
  if (isProd) {
    if (!cfg.appOrigin.startsWith('https://')) problems.push('APP_ORIGIN must be an https:// address');
    if (cfg.databaseUrl.startsWith('file:') && env.ALLOW_LOCAL_DB !== 'true') {
      problems.push('TURSO_DATABASE_URL is not set. A local database file is lost on hosts without a disk');
    }
    if (Buffer.from(cfg.shopTokenKey, 'base64').length !== 32) problems.push('SHOP_TOKEN_KEY must be 32 random bytes in base64 (openssl rand -base64 32)');
  }
  if (problems.length) throw new Error(`Configuration error:\n- ${problems.join('\n- ')}`);
  // Development only: a fixed key so local shop databases keep opening across restarts. Never used in production.
  if (!cfg.shopTokenKey) cfg.shopTokenKey = Buffer.alloc(32, 7).toString('base64');
  return cfg;
}
