const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const POSTGRES_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL_UNPOOLED || '';
const IS_VERCEL = Boolean(process.env.VERCEL || process.env.NOW_REGION);
const USE_POSTGRES = Boolean(POSTGRES_URL);

// Pre-computed bcrypt hashes (cost=10) for standard default users (instantaneous seeding)
const DEFAULT_USER_HASHES = {
  admin: '$2a$10$gUfnusHJqn82lkFrU8on0uGumhGUkQ4SWSqaxKXQVBB6SHkH/B8pK',
  user: '$2a$10$.fEm.Tkf0Z2XVPMs/4hmiuvNzrylaU9Un5L4JMqg9Tv.BDGkowzr.',
  clerk: '$2a$10$ca9SCDu43PRALJB9lvP1a.fDoIs9wePhoIPhNAu1WUYi8O4ePt8i.',
  judge: '$2a$10$MqDottWwjj4KO.LFJxLUMu5hdvScfGhpW0EAQ930Z0hK2KIxq6OPG',
  respondent: '$2a$10$gir3hT1jVV.HDG930mzimuNRoIpFpd8NKdHTi13xvDMdAmW0Qk8.S'
};

const DEFAULT_USERS = [
  ['admin', 'admin@cms.com', DEFAULT_USER_HASHES.admin, 'ADMIN'],
  ['user', 'user@cms.com', DEFAULT_USER_HASHES.user, 'CITIZEN'],
  ['clerk', 'clerk@cms.com', DEFAULT_USER_HASHES.clerk, 'CLERK'],
  ['judge', 'judge@cms.com', DEFAULT_USER_HASHES.judge, 'JUDGE'],
  ['respondent', 'respondent@cms.com', DEFAULT_USER_HASHES.respondent, 'RESPONDENT'],
  ['landlord_john', 'jenihas90@gmail.com', DEFAULT_USER_HASHES.respondent, 'RESPONDENT']
];

const ALLOWED_COMPLAINT_STATUSES = [
  'Pending Clerk Review',
  'Submitted',
  'Verified',
  'Sent to Respondent',
  'Notice Sent',
  'Verified / Sent to Respondent',
  'Pending',
  'In Progress',
  'Resolved',
  'Rejected',
  'Filed',
  'Under Review',
  'Scheduled',
  'Judgment Awaited',
  'Closed',
  'Completed',
  'Appeal Filed',
  'Deleted'
];

const TABLES_WITH_SERIAL_ID = new Set([
  'users',
  'complaints',
  'remarks',
  'court_sessions',
  'case_notes',
  'case_orders',
  'filed_complaints_log',
  'sms_logs',
  'in_app_notifications',
  'chat_messages'
]);

// Local dev SQLite fallback state (only used when DATABASE_URL is absent on local dev)
let db = null;
let SQL = null;
let DB_FILE = null;
let schemaInitialized = false;
let pauseBackup = false;

function _getPool() {
  if (!POSTGRES_URL) {
    const err = new Error('DATABASE_URL is not configured. Please add your Neon PostgreSQL connection string to environment variables.');
    err.code = 'DB_NOT_CONFIGURED';
    throw err;
  }
  if (!globalThis.__cmsPgPool) {
    const isLocalPg = /localhost|127\.0\.0\.1/i.test(POSTGRES_URL);
    globalThis.__cmsPgPool = new Pool({
      connectionString: POSTGRES_URL,
      ssl: isLocalPg ? false : { rejectUnauthorized: false },
      max: 8,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000
    });
    globalThis.__cmsPgPool.on('error', (err) => {
      console.error('[Postgres Pool Error]', err.message);
    });
  }
  return globalThis.__cmsPgPool;
}

/**
 * Translate SQLite-style '?' placeholders and compatible clauses into PostgreSQL SQL.
 */
function _toPgSql(sql) {
  let out = '';
  let paramIdx = 1;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" && !inDouble) {
      out += ch;
      if (inSingle && sql[i + 1] === "'") {
        out += "'";
        i++;
      } else {
        inSingle = !inSingle;
      }
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      out += ch;
      continue;
    }
    if (ch === '?' && !inSingle && !inDouble) {
      out += `$${paramIdx++}`;
      continue;
    }
    out += ch;
  }

  let translated = out.trim();

  // Case-insensitive LIKE parity with SQLite
  translated = translated.replace(/\bLIKE\b/gi, 'ILIKE');

  // INSERT OR IGNORE -> INSERT ... ON CONFLICT DO NOTHING
  if (/^INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(translated)) {
    translated = translated.replace(/^INSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO');
    if (!/\bON\s+CONFLICT\b/i.test(translated)) {
      translated += ' ON CONFLICT DO NOTHING';
    }
  }

  // INSERT OR REPLACE INTO telegram_links -> upsert on phone_number
  if (/^INSERT\s+OR\s+REPLACE\s+INTO\s+telegram_links\b/i.test(translated)) {
    translated = translated.replace(/^INSERT\s+OR\s+REPLACE\s+INTO\b/i, 'INSERT INTO');
    if (!/\bON\s+CONFLICT\b/i.test(translated)) {
      translated += ' ON CONFLICT (phone_number) DO UPDATE SET chat_id = EXCLUDED.chat_id';
    }
  }

  // Automatically return generated id on INSERT into serial-PK tables
  const insertMatch = translated.match(/^INSERT\s+INTO\s+["']?([a-zA-Z0-9_]+)["']?/i);
  if (insertMatch && TABLES_WITH_SERIAL_ID.has(insertMatch[1].toLowerCase()) && !/\bRETURNING\b/i.test(translated)) {
    translated += ' RETURNING id';
  }

  return translated;
}

async function _ensurePostgresSchema() {
  // Run initialization & seeding ONLY ONCE per server cold start
  if (globalThis.__cmsDbInitialized) return;
  if (globalThis.__cmsDbInitPromise) return globalThis.__cmsDbInitPromise;

  globalThis.__cmsDbInitPromise = (async () => {
    const pool = _getPool();
    const statusListSql = ALLOWED_COMPLAINT_STATUSES.map(s => `'${s}'`).join(', ');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        role TEXT CHECK(role IN ('CITIZEN', 'CLERK', 'JUDGE', 'ADMIN', 'RESPONDENT', 'complainant', 'admin')) NOT NULL,
        full_name TEXT,
        phone TEXT,
        national_id_number TEXT,
        age INTEGER,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS complaints (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        category TEXT CHECK(category IN ('Civil', 'Criminal', 'Family', 'Property', 'Labor', 'Administrative', 'Other')) NOT NULL,
        court_name TEXT NOT NULL DEFAULT '',
        court_address TEXT NOT NULL DEFAULT '',
        court_jurisdiction TEXT NOT NULL DEFAULT '',
        case_number TEXT NOT NULL DEFAULT '',
        plaintiff_name TEXT,
        defendant_name TEXT,
        parties TEXT,
        hearing_date TEXT,
        description TEXT NOT NULL,
        priority TEXT CHECK(priority IN ('Low', 'Medium', 'High', 'Urgent')) NOT NULL,
        status TEXT CHECK(status IN (${statusListSql})) DEFAULT 'Pending Clerk Review',
        assignment_status TEXT CHECK(assignment_status IN ('Unassigned', 'Assigned to Judge', 'Assigned to Court')) DEFAULT 'Unassigned',
        assigned_judge TEXT,
        attachment_path TEXT,
        legal_representation TEXT,
        complainant_email TEXT,
        complainant_phone TEXT,
        complainant_country TEXT,
        complainant_region TEXT,
        complainant_woreda TEXT,
        complainant_kebele TEXT,
        complainant_nid_number TEXT,
        complainant_age INTEGER,
        respondent_phone TEXT,
        respondent_email TEXT,
        respondent_country TEXT,
        respondent_region TEXT,
        respondent_woreda TEXT,
        respondent_kebele TEXT,
        respondent_nid_number TEXT,
        complainant_language TEXT,
        respondent_language TEXT,
        complainant_national_id TEXT,
        respondent_national_id TEXT,
        clerk_language TEXT,
        judge_language TEXT,
        court_fee_required INTEGER DEFAULT 0,
        court_fee_amount DOUBLE PRECISION DEFAULT 0,
        court_fee_paid INTEGER DEFAULT 0,
        court_fee_receipt TEXT,
        court_fee_method TEXT,
        respondent_fee_receipt TEXT,
        fee_verified INTEGER DEFAULT 0,
        fee_rejection_reason TEXT,
        is_served INTEGER DEFAULT 0,
        formal_response TEXT,
        respondent_user_id INTEGER,
        respondent_attachment TEXT,
        respondent_attachment_name TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Column migrations for pre-existing Postgres tables
    const userMigrations = [
      'full_name TEXT',
      'phone TEXT',
      'national_id_number TEXT',
      'age INTEGER'
    ];
    for (const colDef of userMigrations) {
      await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ${colDef}`);
    }

    const complaintMigrations = [
      "court_address TEXT NOT NULL DEFAULT ''",
      "court_jurisdiction TEXT NOT NULL DEFAULT ''",
      'complainant_email TEXT',
      'complainant_phone TEXT', 'complainant_country TEXT', 'complainant_region TEXT', 'complainant_woreda TEXT',
      'complainant_kebele TEXT', 'complainant_nid_number TEXT', 'complainant_age INTEGER',
      'respondent_phone TEXT', 'respondent_email TEXT', 'respondent_country TEXT', 'respondent_region TEXT',
      'respondent_woreda TEXT', 'respondent_kebele TEXT', 'respondent_nid_number TEXT',
      'complainant_language TEXT', 'respondent_language TEXT', 'clerk_language TEXT', 'judge_language TEXT',
      'complainant_national_id TEXT', 'respondent_national_id TEXT',
      'court_fee_required INTEGER DEFAULT 0', 'court_fee_amount DOUBLE PRECISION DEFAULT 0',
      'court_fee_paid INTEGER DEFAULT 0', 'court_fee_method TEXT', 'court_fee_receipt TEXT', 'respondent_fee_receipt TEXT',
      'fee_verified INTEGER DEFAULT 0', 'fee_rejection_reason TEXT',
      'is_served INTEGER DEFAULT 0', 'formal_response TEXT', 'respondent_user_id INTEGER',
      'respondent_attachment TEXT', 'respondent_attachment_name TEXT',
      'updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP'
    ];
    for (const colDef of complaintMigrations) {
      await pool.query(`ALTER TABLE complaints ADD COLUMN IF NOT EXISTS ${colDef}`);
    }

    // Ensure status CHECK constraint allows 'Pending Clerk Review' & 'Verified / Sent to Respondent' on existing tables
    try {
      const checkRes = await pool.query(`
        SELECT c.conname, pg_get_constraintdef(c.oid) AS def
        FROM pg_constraint c
        JOIN pg_class t ON c.conrelid = t.oid
        WHERE t.relname = 'complaints' AND c.contype = 'c'
      `);
      for (const row of checkRes.rows) {
        if (row.def && row.def.includes('status') && (!row.def.includes('Pending Clerk Review') || !row.def.includes('Verified / Sent to Respondent') || !row.def.includes('Notice Sent'))) {
          await pool.query(`ALTER TABLE complaints DROP CONSTRAINT IF EXISTS "${row.conname}"`);
        }
      }
      const hasUpgraded = checkRes.rows.some(r => r.def && r.def.includes('Pending Clerk Review') && r.def.includes('Verified / Sent to Respondent') && r.def.includes('Notice Sent'));
      if (!hasUpgraded) {
        await pool.query(`ALTER TABLE complaints ADD CONSTRAINT complaints_status_check CHECK (status IN (${statusListSql}))`);
      }
    } catch (conErr) {
      console.warn('[Postgres] Status constraint check skipped:', conErr.message);
    }

    // Performance indexes
    await pool.query('CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users(LOWER(email))');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username))');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_complaints_user_id ON complaints(user_id)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_complaints_complainant_email ON complaints(complainant_email)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_complaints_respondent_email ON complaints(respondent_email)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_complaints_resp_email_norm ON complaints(LOWER(TRIM(respondent_email)))');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS remarks (
        id SERIAL PRIMARY KEY,
        complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        remark TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS court_sessions (
        id SERIAL PRIMARY KEY,
        complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
        session_number INTEGER NOT NULL,
        judge_name TEXT NOT NULL,
        session_date TEXT NOT NULL,
        session_time TEXT,
        courtroom TEXT,
        hearing_type TEXT CHECK(hearing_type IN ('Preliminary', 'Substantive', 'Interim', 'Final', 'Judgment')) NOT NULL,
        outcome TEXT,
        next_hearing_date TEXT,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS case_notes (
        id SERIAL PRIMARY KEY,
        complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
        author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        note_text TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS case_orders (
        id SERIAL PRIMARY KEY,
        complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
        order_date TEXT NOT NULL,
        order_type TEXT CHECK(order_type IN ('Interim', 'Final Judgment', 'Dismissal', 'Settlement', 'Appeal')) NOT NULL,
        judge_name TEXT NOT NULL,
        order_details TEXT NOT NULL,
        compensation_amount DOUBLE PRECISION,
        document_path TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS filed_complaints_log (
        id SERIAL PRIMARY KEY,
        complaint_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        filed_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS sms_logs (
        id SERIAL PRIMARY KEY,
        complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
        recipient_phone TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT DEFAULT 'sent',
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS telegram_links (
        phone_number TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        linked_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS in_app_notifications (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        recipient_id INTEGER,
        recipient_email TEXT,
        message TEXT NOT NULL,
        complaint_id INTEGER REFERENCES complaints(id) ON DELETE CASCADE,
        is_read INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query('ALTER TABLE in_app_notifications ADD COLUMN IF NOT EXISTS recipient_id INTEGER');
    await pool.query('ALTER TABLE in_app_notifications ADD COLUMN IF NOT EXISTS recipient_email TEXT');
    try { await pool.query('ALTER TABLE in_app_notifications ALTER COLUMN user_id DROP NOT NULL'); } catch (_) { }
    await pool.query('CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON in_app_notifications(user_id)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_notifications_recipient_id ON in_app_notifications(recipient_id)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_notifications_recipient_email ON in_app_notifications(LOWER(TRIM(recipient_email)))');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id SERIAL PRIMARY KEY,
        complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
        sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        sender_name TEXT NOT NULL,
        sender_role TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_chat_messages_complaint ON chat_messages(complaint_id, created_at)');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages(created_at DESC)');

    // Seed default accounts if users table is empty (concurrency-safe with ON CONFLICT DO NOTHING)
    const countRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM users');
    const existingCount = countRes.rows[0]?.cnt ?? 0;
    if (existingCount === 0) {
      for (const [uname, uemail, upass, urole] of DEFAULT_USERS) {
        await pool.query(
          'INSERT INTO users (username, email, password, role) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
          [uname, uemail, upass, urole]
        );
      }
      console.log('[Postgres] Seeded default accounts into empty users table.');
    }

    globalThis.__cmsDbInitialized = true;
    console.log('[Postgres] Schema, indexes, and singleton pool ready.');
  })().catch((err) => {
    globalThis.__cmsDbInitPromise = null;
    globalThis.__cmsDbInitialized = false;
    throw err;
  });

  return globalThis.__cmsDbInitPromise;
}

// ─────────────────────────────────────────────────────────
//  LOCAL SQLITE FALLBACK (ONLY WHEN DATABASE_URL IS NOT SET)
// ─────────────────────────────────────────────────────────
function _ensureSqliteMigrations(database) {
  const userCols = ['full_name TEXT', 'phone TEXT', 'national_id_number TEXT', 'age INTEGER'];
  for (const colDef of userCols) {
    try { database.run(`ALTER TABLE users ADD COLUMN ${colDef}`); } catch (_) { }
  }

  // Upgrade complaints table CHECK constraint if missing 'Pending Clerk Review' or 'Verified / Sent to Respondent'
  try {
    const tblRes = database.exec("SELECT sql FROM sqlite_master WHERE type='table' AND name='complaints'");
    const tblSql = (tblRes.length > 0 && tblRes[0].values.length > 0) ? String(tblRes[0].values[0][0] || '') : '';
    if (tblSql && !tblSql.includes('Pending Clerk Review')) {
      const statusListSql = ALLOWED_COMPLAINT_STATUSES.map(s => `'${s}'`).join(', ');
      const updatedSql = tblSql.replace(/status\s+TEXT\s+CHECK\s*\(\s*status\s+IN\s*\([^)]+\)\s*\)/i, `status TEXT CHECK(status IN (${statusListSql}))`);
      if (updatedSql !== tblSql) {
        const colInfo = database.exec('PRAGMA table_info(complaints)');
        const colsList = (colInfo.length > 0 ? colInfo[0].values.map(r => r[1]) : []).join(', ');
        database.run('PRAGMA foreign_keys = OFF;');
        database.run(updatedSql.replace(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`]?complaints["'`]?/i, 'CREATE TABLE complaints_v3'));
        database.run(`INSERT INTO complaints_v3 (${colsList}) SELECT ${colsList} FROM complaints`);
        database.run('DROP TABLE complaints');
        database.run('ALTER TABLE complaints_v3 RENAME TO complaints');
        database.run('PRAGMA foreign_keys = ON;');
      }
    }
  } catch (_) {
    try { database.run('PRAGMA foreign_keys = ON;'); } catch (__) { }
  }

  const newCols = [
    'complainant_email TEXT',
    'complainant_phone TEXT', 'complainant_country TEXT', 'complainant_region TEXT', 'complainant_woreda TEXT',
    'respondent_phone TEXT', 'respondent_email TEXT', 'respondent_country TEXT', 'respondent_region TEXT', 'respondent_woreda TEXT',
    'is_served INTEGER DEFAULT 0',
    'court_address TEXT NOT NULL DEFAULT ""',
    'court_fee_required INTEGER DEFAULT 0', 'court_fee_amount REAL', 'court_fee_paid INTEGER DEFAULT 0', 'court_fee_method TEXT', 'court_fee_receipt TEXT', 'respondent_fee_receipt TEXT',
    'fee_verified INTEGER DEFAULT 0', 'fee_rejection_reason TEXT',
    'complainant_kebele TEXT', 'respondent_kebele TEXT',
    'complainant_language TEXT', 'respondent_language TEXT', 'clerk_language TEXT', 'judge_language TEXT',
    'complainant_national_id TEXT', 'respondent_national_id TEXT', 'formal_response TEXT',
    'respondent_user_id INTEGER', 'respondent_attachment TEXT', 'respondent_attachment_name TEXT',
    'complainant_nid_number TEXT', 'respondent_nid_number TEXT', 'complainant_age INTEGER'
  ];
  for (const colDef of newCols) {
    try { database.run(`ALTER TABLE complaints ADD COLUMN ${colDef}`); } catch (_) { }
  }
  for (const notifCol of ['recipient_id INTEGER', 'recipient_email TEXT']) {
    try { database.run(`ALTER TABLE in_app_notifications ADD COLUMN ${notifCol}`); } catch (_) { }
  }
  try {
    database.run(`CREATE TABLE IF NOT EXISTS chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, complaint_id INTEGER NOT NULL, sender_id INTEGER NOT NULL, sender_name TEXT NOT NULL, sender_role TEXT NOT NULL, message TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  } catch (_) { }
}

function ensureSchema(database) {
  if (!database || USE_POSTGRES) return;
  try {
    const check = database.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='users'");
    if (check.length > 0 && check[0].values.length > 0) {
      _ensureSqliteMigrations(database);
      return;
    }
  } catch (_) { }

  const statusListSql = ALLOWED_COMPLAINT_STATUSES.map(s => `'${s}'`).join(', ');
  database.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT CHECK(role IN ('CITIZEN', 'CLERK', 'JUDGE', 'ADMIN', 'RESPONDENT', 'complainant', 'admin')) NOT NULL,
      full_name TEXT, phone TEXT, national_id_number TEXT, age INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  database.run(`
    CREATE TABLE IF NOT EXISTS complaints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      category TEXT CHECK(category IN ('Civil', 'Criminal', 'Family', 'Property', 'Labor', 'Administrative', 'Other')) NOT NULL,
      court_name TEXT NOT NULL DEFAULT '', court_address TEXT NOT NULL DEFAULT '',
      court_jurisdiction TEXT NOT NULL DEFAULT '', case_number TEXT NOT NULL DEFAULT '',
      plaintiff_name TEXT, defendant_name TEXT, parties TEXT, hearing_date TEXT,
      description TEXT NOT NULL,
      priority TEXT CHECK(priority IN ('Low', 'Medium', 'High', 'Urgent')) NOT NULL,
      status TEXT CHECK(status IN (${statusListSql})) DEFAULT 'Pending Clerk Review',
      assignment_status TEXT CHECK(assignment_status IN ('Unassigned', 'Assigned to Judge', 'Assigned to Court')) DEFAULT 'Unassigned',
      assigned_judge TEXT, attachment_path TEXT, legal_representation TEXT,
      complainant_email TEXT,
      complainant_phone TEXT, complainant_country TEXT, complainant_region TEXT, complainant_woreda TEXT, complainant_kebele TEXT, complainant_nid_number TEXT, complainant_age INTEGER,
      respondent_phone TEXT, respondent_email TEXT, respondent_country TEXT, respondent_region TEXT, respondent_woreda TEXT, respondent_kebele TEXT, respondent_nid_number TEXT,
      complainant_language TEXT, respondent_language TEXT, complainant_national_id TEXT, respondent_national_id TEXT,
      clerk_language TEXT, judge_language TEXT,
      court_fee_required INTEGER DEFAULT 0, court_fee_amount REAL DEFAULT 0, court_fee_paid INTEGER DEFAULT 0,
      court_fee_receipt TEXT, court_fee_method TEXT, respondent_fee_receipt TEXT,
      fee_verified INTEGER DEFAULT 0, fee_rejection_reason TEXT,
      is_served INTEGER DEFAULT 0, formal_response TEXT, respondent_user_id INTEGER,
      respondent_attachment TEXT, respondent_attachment_name TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  database.run(`CREATE TABLE IF NOT EXISTS remarks (id INTEGER PRIMARY KEY AUTOINCREMENT, complaint_id INTEGER NOT NULL, user_id INTEGER NOT NULL, remark TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  database.run(`CREATE TABLE IF NOT EXISTS court_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, complaint_id INTEGER NOT NULL, session_number INTEGER NOT NULL, judge_name TEXT NOT NULL, session_date TEXT NOT NULL, session_time TEXT, courtroom TEXT, hearing_type TEXT NOT NULL, outcome TEXT, next_hearing_date TEXT, notes TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  database.run(`CREATE TABLE IF NOT EXISTS case_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, complaint_id INTEGER NOT NULL, author_id INTEGER NOT NULL, note_text TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  database.run(`CREATE TABLE IF NOT EXISTS case_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, complaint_id INTEGER NOT NULL, order_date TEXT NOT NULL, order_type TEXT NOT NULL, judge_name TEXT NOT NULL, order_details TEXT NOT NULL, compensation_amount REAL, document_path TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  database.run(`CREATE TABLE IF NOT EXISTS filed_complaints_log (id INTEGER PRIMARY KEY AUTOINCREMENT, complaint_id INTEGER NOT NULL, user_id INTEGER NOT NULL, title TEXT NOT NULL, filed_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  database.run(`CREATE TABLE IF NOT EXISTS sms_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, complaint_id INTEGER NOT NULL, recipient_phone TEXT NOT NULL, message TEXT NOT NULL, status TEXT DEFAULT 'sent', created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  database.run(`CREATE TABLE IF NOT EXISTS telegram_links (phone_number TEXT PRIMARY KEY, chat_id TEXT NOT NULL, linked_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  database.run(`CREATE TABLE IF NOT EXISTS in_app_notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, recipient_id INTEGER, recipient_email TEXT, message TEXT NOT NULL, complaint_id INTEGER, is_read INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  database.run(`CREATE TABLE IF NOT EXISTS chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, complaint_id INTEGER NOT NULL, sender_id INTEGER NOT NULL, sender_name TEXT NOT NULL, sender_role TEXT NOT NULL, message TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);

  const cntRes = database.exec('SELECT COUNT(*) FROM users');
  const cnt = (cntRes.length > 0 && cntRes[0].values.length > 0) ? Number(cntRes[0].values[0][0]) : 0;
  if (cnt === 0) {
    for (const [uname, uemail, upass, urole] of DEFAULT_USERS) {
      database.run('INSERT OR IGNORE INTO users (username, email, password, role) VALUES (?, ?, ?, ?)', [uname, uemail, upass, urole]);
    }
  }
  _ensureSqliteMigrations(database);
}

async function getDb() {
  if (USE_POSTGRES) {
    await _ensurePostgresSchema();
    return _getPool();
  }
  if (IS_VERCEL) {
    const err = new Error('DATABASE_URL is not configured in Vercel Environment Variables.');
    err.code = 'DB_NOT_CONFIGURED';
    throw err;
  }

  if (db) {
    if (!schemaInitialized) {
      ensureSchema(db);
      schemaInitialized = true;
    }
    return db;
  }

  if (!DB_FILE) {
    DB_FILE = path.join(__dirname, '..', 'cms.db');
  }

  if (!SQL) {
    const initSqlJs = require('sql.js/dist/sql-asm-memory-growth.js');
    SQL = await initSqlJs();
  }

  if (fs.existsSync(DB_FILE)) {
    try {
      const fileBuffer = fs.readFileSync(DB_FILE);
      db = new SQL.Database(fileBuffer);
      ensureSchema(db);
      schemaInitialized = true;
      return db;
    } catch (e) {
      console.warn('[SQLite Fallback] Failed to load cms.db, creating fresh:', e.message);
    }
  }

  db = new SQL.Database();
  ensureSchema(db);
  schemaInitialized = true;
  return db;
}

// ─────────────────────────────────────────────────────────
//  UNIFIED QUERY API: run / get / all
// ─────────────────────────────────────────────────────────
async function run(sql, params = []) {
  if (USE_POSTGRES) {
    await _ensurePostgresSchema();
    const pool = _getPool();
    const pgSql = _toPgSql(sql);
    const res = await pool.query(pgSql, params);
    const id = (res.rows && res.rows[0] && res.rows[0].id !== undefined) ? res.rows[0].id : 0;
    return { id, changes: res.rowCount || 0 };
  }

  const database = await getDb();
  const sqlUpper = sql.trim().toUpperCase();
  database.run(sql, params);
  const result = database.exec('SELECT last_insert_rowid() as id, changes() as changes');
  const id = result.length > 0 ? result[0].values[0][0] : 0;
  const changes = result.length > 0 ? result[0].values[0][1] : 0;

  if (!pauseBackup && DB_FILE && /^(INSERT|UPDATE|DELETE|CREATE|ALTER)\b/i.test(sqlUpper)) {
    try {
      fs.writeFileSync(DB_FILE, Buffer.from(database.export()));
    } catch (e) {
      console.warn('[SQLite Fallback] Could not write DB file:', e.message);
    }
  }
  return { id, changes };
}

async function get(sql, params = []) {
  if (USE_POSTGRES) {
    await _ensurePostgresSchema();
    const pool = _getPool();
    const pgSql = _toPgSql(sql);
    const res = await pool.query(pgSql, params);
    return (res.rows && res.rows[0]) ? res.rows[0] : null;
  }

  const database = await getDb();
  const stmt = database.prepare(sql);
  stmt.bind(params);
  let row = null;
  if (stmt.step()) {
    const columns = stmt.getColumnNames();
    const values = stmt.get();
    row = {};
    columns.forEach((col, i) => { row[col] = values[i]; });
  }
  stmt.free();
  return row;
}

async function all(sql, params = []) {
  if (USE_POSTGRES) {
    await _ensurePostgresSchema();
    const pool = _getPool();
    const pgSql = _toPgSql(sql);
    const res = await pool.query(pgSql, params);
    return res.rows || [];
  }

  const database = await getDb();
  const stmt = database.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    const columns = stmt.getColumnNames();
    const values = stmt.get();
    const row = {};
    columns.forEach((col, i) => { row[col] = values[i]; });
    rows.push(row);
  }
  stmt.free();
  return rows;
}

// ─────────────────────────────────────────────────────────
//  ROLE-BASED & FILTERED COMPLAINT QUERIES
// ─────────────────────────────────────────────────────────
function _normalizeFilterValue(val) {
  if (val === undefined || val === null) return '';
  const s = String(val).trim();
  if (!s) return '';
  const lower = s.toLowerCase();
  if (lower === 'all' || lower === 'all statuses' || lower === 'all categories' || lower === 'all regions') {
    return '';
  }
  return s;
}

function normalizePhone10(val) {
  if (!val) return '';
  let digits = String(val).replace(/[^\d]/g, '');
  if (digits.startsWith('251') && digits.length >= 12) {
    digits = '0' + digits.slice(3);
  }
  if (digits.length === 9 && (digits.startsWith('9') || digits.startsWith('7'))) {
    digits = '0' + digits;
  }
  return digits;
}

function isRespondentPartyMatch(c, { userId, userEmail, userPhone, userNid, username } = {}) {
  if (!c) return false;
  const idStr = userId !== undefined && userId !== null ? String(userId) : '';
  if (idStr && (
    String(c.respondent_user_id || '') === idStr ||
    String(c.respondent_id || '') === idStr ||
    String(c.respondentId || '') === idStr
  )) {
    return true;
  }

  const emailNorm = userEmail ? String(userEmail).trim().toLowerCase() : '';
  const respEmail = (c.respondent_email || c.respondentEmail || '').trim().toLowerCase();
  if (emailNorm && respEmail && emailNorm === respEmail) return true;

  const userPhones = [userPhone, username]
    .map(normalizePhone10)
    .filter(p => p.length === 10);
  const compPhone = normalizePhone10(c.respondent_phone || c.respondentPhone || '');
  if (compPhone && userPhones.includes(compPhone)) return true;

  const uNid = userNid ? String(userNid).trim() : '';
  const cNid = (c.respondent_nid_number || '').trim();
  if (uNid && cNid && uNid === cNid) return true;

  return false;
}

function _matchesComplaintRoleAccess(c, { userId, userEmail, userPhone, userNid, role, assignedToMe, username }) {
  const upperRole = role ? String(role).toUpperCase().trim() : '';
  const isUnverifiedPending = c.status === 'Pending Clerk Review' || c.status === 'Submitted';

  // Admin & Registry Clerk: see all active cases (including Pending Clerk Review)
  if (upperRole === 'ADMIN' || upperRole === 'CLERK') {
    return true;
  }

  // Judge: sees verified/active cases only (Pending Clerk Review stays exclusively with Complainant & Clerk)
  if (upperRole === 'JUDGE') {
    if (isUnverifiedPending) return false;
    if (assignedToMe && String(assignedToMe) === 'true' && username) {
      return (c.assigned_judge || '').toLowerCase() === String(username).toLowerCase();
    }
    return true;
  }

  const emailNorm = userEmail ? String(userEmail).trim().toLowerCase() : '';
  const idStr = userId !== undefined && userId !== null ? String(userId) : '';

  // Respondent: sees matched cases once verified/served by clerk (never Pending Clerk Review / Submitted)
  if (upperRole === 'RESPONDENT') {
    if (isUnverifiedPending) return false;
    return isRespondentPartyMatch(c, { userId, userEmail, userPhone, userNid, username });
  }

  // Citizen / Complainant: sees their own complaints (including Pending Clerk Review)
  if (idStr || emailNorm) {
    const compIdMatch = Boolean(idStr && (
      String(c.user_id || '') === idStr ||
      String(c.complainant_id || '') === idStr ||
      String(c.complainantId || '') === idStr
    ));
    const compEmail = (c.complainant_email || c.email || '').trim().toLowerCase();
    const compEmailMatch = Boolean(emailNorm && compEmail && compEmail === emailNorm);
    return compIdMatch || compEmailMatch;
  }
  // Internal/unscoped server call (no role, userId, or email provided)
  if (!upperRole && !idStr && !emailNorm) return true;
  return false;
}

async function getAllComplaintsFromBlob(filters = {}) {
  const { userId, userEmail, userPhone, userNid, username, role, assignedToMe } = filters;
  const status = _normalizeFilterValue(filters.status);
  const category = _normalizeFilterValue(filters.category);
  const region = _normalizeFilterValue(filters.region);
  const search = filters.search ? String(filters.search).trim() : '';

  // Lightweight projection: omits heavy multi-MB base64 columns for fast dashboard list rendering
  let query = `
    SELECT
      c.id, c.user_id, c.title, c.category, c.court_name, c.court_address, c.court_jurisdiction,
      c.case_number, c.plaintiff_name, c.defendant_name, c.parties, c.hearing_date,
      c.description, c.priority, c.status, c.assignment_status, c.assigned_judge,
      c.complainant_phone, c.complainant_country, c.complainant_region, c.complainant_woreda,
      c.complainant_kebele, c.complainant_nid_number, c.complainant_age, c.complainant_language,
      c.respondent_phone, c.respondent_email, c.respondent_country, c.respondent_region,
      c.respondent_woreda, c.respondent_kebele, c.respondent_nid_number, c.respondent_language,
      c.clerk_language, c.judge_language, c.court_fee_required, c.court_fee_amount,
      c.court_fee_paid, c.court_fee_method, c.fee_verified, c.fee_rejection_reason,
      c.is_served, c.formal_response, c.respondent_user_id, c.respondent_attachment_name,
      c.created_at, c.updated_at,
      COALESCE(u.username, 'Anonymous') AS complainant_name,
      COALESCE(NULLIF(c.complainant_email, ''), u.email) AS complainant_email,
      CASE WHEN c.court_fee_receipt IS NOT NULL AND c.court_fee_receipt != '' THEN 1 ELSE 0 END AS has_fee_receipt,
      CASE WHEN c.attachment_path IS NOT NULL AND c.attachment_path != '' THEN 1 ELSE 0 END AS has_attachment
    FROM complaints c
    LEFT JOIN users u ON c.user_id = u.id
    WHERE c.status != 'Deleted'
  `;
  const params = [];
  if (status) { query += ' AND c.status = ?'; params.push(status); }
  if (category) { query += ' AND c.category = ?'; params.push(category); }
  if (region) { query += ' AND c.complainant_region = ?'; params.push(region); }
  if (search) {
    query += ' AND (c.title LIKE ? OR c.description LIKE ?)';
    params.push(`%${search}%`, `%${search}%`);
  }
  query += ' ORDER BY c.created_at DESC, c.id DESC';

  const rows = await all(query, params);
  return rows.filter(c => _matchesComplaintRoleAccess(c, { userId, userEmail, userPhone, userNid, role, assignedToMe, username }));
}

async function getComplaintFromBlob(complaintId) {
  if (!complaintId || !/^\d+$/.test(String(complaintId))) return null;
  const row = await get(
    `SELECT c.*, COALESCE(u.username, 'Anonymous') AS complainant_name, COALESCE(NULLIF(c.complainant_email, ''), u.email) AS complainant_email
     FROM complaints c
     LEFT JOIN users u ON c.user_id = u.id
     WHERE c.id = ? AND c.status != 'Deleted'`,
    [Number(complaintId)]
  );
  return row || null;
}

async function getFiledCount() {
  try {
    const row = await get('SELECT COUNT(*) AS val FROM filed_complaints_log');
    const logVal = row ? Number(row.val || 0) : 0;
    if (logVal > 0) return logVal;
  } catch (_) { }
  try {
    const row = await get("SELECT COUNT(*) AS val FROM complaints WHERE status != 'Deleted'");
    return row ? Number(row.val || 0) : 0;
  } catch (_) {
    return 0;
  }
}

async function getAttachmentBlob(complaintId, type) {
  if (!complaintId || !type || !/^\d+$/.test(String(complaintId))) return null;
  const allowedCols = {
    attachment: { col: 'attachment_path', nameCol: null },
    respondent_attachment: { col: 'respondent_attachment', nameCol: 'respondent_attachment_name' },
    complainant_national_id: { col: 'complainant_national_id', nameCol: null },
    respondent_national_id: { col: 'respondent_national_id', nameCol: null },
    court_fee_receipt: { col: 'court_fee_receipt', nameCol: null },
    respondent_fee_receipt: { col: 'respondent_fee_receipt', nameCol: null }
  };
  const cfg = allowedCols[type];
  if (!cfg) return null;
  const selectCols = cfg.nameCol ? `${cfg.col}, ${cfg.nameCol}` : cfg.col;
  const row = await get(`SELECT ${selectCols} FROM complaints WHERE id = ?`, [Number(complaintId)]);
  if (!row || !row[cfg.col]) return null;
  return {
    dataUri: row[cfg.col],
    filename: cfg.nameCol ? (row[cfg.nameCol] || '') : ''
  };
}

async function getTelegramChatIdByPhone(phone) {
  if (!phone) return null;
  const normalized = String(phone).trim();
  const row = await get('SELECT chat_id FROM telegram_links WHERE phone_number = ? LIMIT 1', [normalized]);
  return row ? row.chat_id : null;
}

// No-op hooks retained for API compatibility
async function incrementFiledCount() { }
async function syncComplaintToBlob() { }
async function deleteComplaintFromBlob() { }
async function syncUserToBlob() { }
async function ensureUsersRehydrated() { }
async function syncNotificationToBlob() { }
async function markNotificationReadInBlob() { }
async function ensureNotificationsRehydrated() { }
async function syncRemarkToBlob() { }
async function ensureRemarksRehydrated() { }
async function syncOrderToBlob() { }
async function ensureOrdersRehydrated() { }
async function syncSessionToBlob() { }
async function ensureSessionsRehydrated() { }
async function saveAttachmentBlob() { }
async function syncTelegramLinkToBlob() { }
async function forceBackup() { }

function getBlobStatus() {
  return {
    provider: USE_POSTGRES ? 'neon-postgres' : 'sqlite-local',
    configured: USE_POSTGRES || !IS_VERCEL,
    initialized: USE_POSTGRES ? Boolean(globalThis.__cmsDbInitialized) : Boolean(schemaInitialized),
    suspended: false
  };
}

async function initDatabase() {
  if (USE_POSTGRES && globalThis.__cmsDbInitialized) return;
  pauseBackup = true;
  try {
    if (USE_POSTGRES) {
      await _ensurePostgresSchema();
    } else if (IS_VERCEL) {
      const err = new Error('DATABASE_URL is not configured in Vercel Environment Variables. Please connect Neon PostgreSQL and redeploy.');
      err.code = 'DB_NOT_CONFIGURED';
      throw err;
    } else {
      const database = await getDb();
      ensureSchema(database);
      if (DB_FILE) {
        try { fs.writeFileSync(DB_FILE, Buffer.from(database.export())); } catch (_) { }
      }
    }
    console.log(`Database initialized successfully (${USE_POSTGRES ? 'Neon PostgreSQL' : 'Local SQLite'}).`);
  } finally {
    pauseBackup = false;
  }
}

module.exports = {
  getDb,
  run,
  get,
  all,
  initDatabase,
  ensureSchema,
  forceBackup,
  getFiledCount,
  incrementFiledCount,
  syncComplaintToBlob,
  deleteComplaintFromBlob,
  getAllComplaintsFromBlob,
  getComplaintFromBlob,
  syncTelegramLinkToBlob,
  getTelegramChatIdByPhone,
  syncUserToBlob,
  ensureUsersRehydrated,
  syncNotificationToBlob,
  markNotificationReadInBlob,
  ensureNotificationsRehydrated,
  syncRemarkToBlob,
  ensureRemarksRehydrated,
  syncOrderToBlob,
  ensureOrdersRehydrated,
  syncSessionToBlob,
  ensureSessionsRehydrated,
  saveAttachmentBlob,
  getAttachmentBlob,
  getBlobStatus,
  normalizePhone10,
  isRespondentPartyMatch,
  USE_POSTGRES
};
