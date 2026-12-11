import express from 'express';
import pg from 'pg';
import { onRequest } from './src/api.js';

const { Pool } = pg;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

function pgSql(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}
const DB = {
  prepare(sql) {
    const query = pgSql(sql);
    let values = [];
    const statement = {
      bind(...args) { values = args; return statement; },
      async first() { const r = await pool.query(query, values); return r.rows[0] || null; },
      async all() { const r = await pool.query(query, values); return { results: r.rows }; },
      async run() { const r = await pool.query(query, values); return { success: true, meta: { changes: r.rowCount } }; }
    };
    return statement;
  }
};

const env = {
  DB,
  APP_PASSWORD: process.env.APP_PASSWORD,
  TOKEN_ENCRYPTION_KEY: process.env.TOKEN_ENCRYPTION_KEY,
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
  GOOGLE_REDIRECT_URI: process.env.GOOGLE_REDIRECT_URI
};

const app = express();
app.disable('x-powered-by');
app.use(express.raw({ type: '*/*', limit: '2mb' }));
app.use(async (req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  try {
    const origin = `${req.protocol}://${req.get('host')}`;
    const request = new Request(new URL(req.originalUrl, origin), {
      method: req.method,
      headers: req.headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body
    });
    const response = await onRequest({ request, env });
    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    const body = Buffer.from(await response.arrayBuffer());
    res.end(body);
  } catch (err) { next(err); }
});
app.use(express.static('public', { extensions: ['html'] }));
app.get('*', (_req, res) => res.sendFile(process.cwd() + '/public/index.html'));
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error.' });
});

const port = Number(process.env.PORT || 10000);
async function start() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at BIGINT NOT NULL,
      created_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_states (
      state_hash TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      expires_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT,
      picture TEXT,
      access_token_enc TEXT,
      refresh_token_enc TEXT,
      token_expires_at BIGINT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_accounts_email ON accounts(email);
    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
  `);
  app.listen(port, '0.0.0.0', () => console.log(`MultiGmail Pro Ultimate listening on ${port}`));
}
start().catch(err => {
  console.error('Startup failed:', err);
  process.exit(1);
});
