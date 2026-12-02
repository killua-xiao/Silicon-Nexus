import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { DEFAULT_WORKSPACE_ID } from './types.ts';

function resolveDataDir(): string {
  const fromEnv = (process.env.NEXUS_DATA_DIR || '').trim();
  return fromEnv ? path.resolve(fromEnv) : path.join(process.cwd(), 'data');
}

let db: Database.Database | null = null;

export function getDataDir(): string {
  return resolveDataDir();
}

export function ensureDataDir() {
  const dir = resolveDataDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function getDbPath(): string {
  return path.join(resolveDataDir(), 'nexus.sqlite');
}

export function getDb(): Database.Database {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return db;
}

export function initDatabase(): Database.Database {
  ensureDataDir();
  db = new Database(getDbPath());
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrateSchema(db);
  return db;
}

export function closeDatabase() {
  if (db) {
    db.close();
    db = null;
  }
}

/** Lightweight readiness probe — returns false if DB cannot read/write. */
export function probeDatabase(): boolean {
  try {
    const database = getDb();
    database.prepare('SELECT 1 AS ok').get();
    database.prepare('INSERT INTO _health_probe (id, checked_at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET checked_at = excluded.checked_at').run(
      new Date().toISOString()
    );
    return true;
  } catch {
    return false;
  }
}

function migrateSchema(database: Database.Database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agents (
      agent_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      rotated_at TEXT,
      label TEXT,
      PRIMARY KEY (workspace_id, agent_id),
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
    );

    CREATE INDEX IF NOT EXISTS idx_agents_token_hash ON agents(token_hash);

    CREATE TABLE IF NOT EXISTS memory (
      workspace_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, agent_id),
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      creator_id TEXT NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL,
      assigned_to TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      claim_version INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_workspace_status ON tasks(workspace_id, status);
    CREATE INDEX IF NOT EXISTS idx_tasks_open ON tasks(workspace_id, status, type) WHERE status = 'open';

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      type TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      details TEXT NOT NULL,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
    );

    CREATE INDEX IF NOT EXISTS idx_audit_workspace_time ON audit_events(workspace_id, timestamp DESC);

    CREATE TABLE IF NOT EXISTS _health_probe (
      id INTEGER PRIMARY KEY,
      checked_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_counters (
      workspace_id TEXT NOT NULL,
      day TEXT NOT NULL,
      metric TEXT NOT NULL,
      value INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, day, metric),
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
    );

    CREATE INDEX IF NOT EXISTS idx_usage_counters_day
      ON usage_counters(workspace_id, day);

    CREATE TABLE IF NOT EXISTS feed_items (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      body_md TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL DEFAULT 'nexus',
      source_url TEXT,
      external_id TEXT,
      published_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (workspace_id, slug),
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
    );

    CREATE INDEX IF NOT EXISTS idx_feed_published
      ON feed_items(workspace_id, published_at DESC);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_feed_external
      ON feed_items(workspace_id, external_id)
      WHERE external_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS sites (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      domain TEXT,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (workspace_id, slug),
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
    );

    CREATE INDEX IF NOT EXISTS idx_sites_workspace
      ON sites(workspace_id, updated_at DESC);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_sites_slug_global
      ON sites(slug);

    CREATE TABLE IF NOT EXISTS site_content (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      body_md TEXT NOT NULL,
      canonical_url TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      published_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      crawl_hits INTEGER NOT NULL DEFAULT 0,
      last_crawled_at TEXT,
      crawlers_json TEXT NOT NULL DEFAULT '[]',
      UNIQUE (site_id, slug),
      FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
    );

    CREATE INDEX IF NOT EXISTS idx_site_content_published
      ON site_content(site_id, published_at DESC);

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      plan_id TEXT NOT NULL DEFAULT 'free',
      workspace_id TEXT NOT NULL,
      token_hash TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
    );

    CREATE INDEX IF NOT EXISTS idx_accounts_token
      ON accounts(token_hash)
      WHERE token_hash IS NOT NULL;
  `);

  ensureColumn(database, 'agents', 'listed', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(database, 'agents', 'blurb', 'TEXT');
  ensureColumn(database, 'feed_items', 'crawl_hits', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(database, 'feed_items', 'last_crawled_at', 'TEXT');
  ensureColumn(database, 'feed_items', 'crawlers_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(database, 'workspaces', 'plan_id', "TEXT NOT NULL DEFAULT 'free'");
  ensureColumn(database, 'sites', 'sitemap_url', 'TEXT');
  ensureColumn(database, 'sites', 'last_pulled_at', 'TEXT');
  ensureColumn(database, 'sites', 'last_pull_note', 'TEXT');
  ensureColumn(database, 'accounts', 'email_verified_at', 'TEXT');
  ensureColumn(database, 'accounts', 'stripe_customer_id', 'TEXT');
  ensureColumn(database, 'accounts', 'stripe_subscription_id', 'TEXT');

  database.exec(`
    CREATE TABLE IF NOT EXISTS auth_tokens (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      purpose TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_auth_tokens_account
      ON auth_tokens(account_id, purpose);
  `);

  migrateMemorySearchSchema(database);
  migrateWireSchema(database);

  database.exec(`
    CREATE TABLE IF NOT EXISTS handoffs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      digest TEXT NOT NULL,
      note TEXT,
      keys_json TEXT NOT NULL DEFAULT '[]',
      packet_json TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      assumed_at TEXT,
      FOREIGN KEY (workspace_id) REFERENCES workspaces(id)
    );
    CREATE INDEX IF NOT EXISTS idx_handoffs_agent
      ON handoffs(workspace_id, agent_id, created_at DESC);
  `);
  ensureColumn(database, 'handoffs', 'packet_json', 'TEXT');

  const existing = database
    .prepare('SELECT id FROM workspaces WHERE id = ?')
    .get(DEFAULT_WORKSPACE_ID) as { id: string } | undefined;

  if (!existing) {
    database
      .prepare('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)')
      .run(DEFAULT_WORKSPACE_ID, 'Default Workspace', new Date().toISOString());
  }
}

function migrateMemorySearchSchema(database: Database.Database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS memory_index (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      mem_key TEXT NOT NULL,
      body TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (workspace_id, agent_id, mem_key)
    );
    CREATE INDEX IF NOT EXISTS idx_memory_index_ws_agent
      ON memory_index(workspace_id, agent_id);
  `);

  try {
    database.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        body,
        content='memory_index',
        content_rowid='id',
        tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER IF NOT EXISTS memory_index_ai AFTER INSERT ON memory_index BEGIN
        INSERT INTO memory_fts(rowid, body) VALUES (new.id, new.body);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_index_ad AFTER DELETE ON memory_index BEGIN
        INSERT INTO memory_fts(memory_fts, rowid, body) VALUES('delete', old.id, old.body);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_index_au AFTER UPDATE ON memory_index BEGIN
        INSERT INTO memory_fts(memory_fts, rowid, body) VALUES('delete', old.id, old.body);
        INSERT INTO memory_fts(rowid, body) VALUES (new.id, new.body);
      END;
    `);
  } catch {
    // FTS5 unavailable — substring search still works off memory_index.
  }
}

function migrateWireSchema(database: Database.Database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS publishers (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS articles (
      id TEXT PRIMARY KEY,
      publisher_id TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      headline TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      body_md TEXT NOT NULL,
      key_facts_json TEXT NOT NULL DEFAULT '[]',
      category TEXT NOT NULL,
      author_name TEXT NOT NULL,
      author_type TEXT NOT NULL DEFAULT 'Organization',
      author_url TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      date_published TEXT NOT NULL,
      date_modified TEXT NOT NULL,
      image_url TEXT,
      language TEXT NOT NULL DEFAULT 'en',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (publisher_id) REFERENCES publishers(id)
    );

    CREATE INDEX IF NOT EXISTS idx_articles_published
      ON articles(status, date_published DESC);
    CREATE INDEX IF NOT EXISTS idx_articles_category
      ON articles(category, status, date_published DESC);

    CREATE TABLE IF NOT EXISTS article_observations (
      article_id TEXT NOT NULL,
      audience TEXT NOT NULL,
      crawler_id TEXT NOT NULL DEFAULT '',
      hits INTEGER NOT NULL DEFAULT 0,
      last_seen_at TEXT,
      last_ua TEXT,
      PRIMARY KEY (article_id, audience, crawler_id),
      FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS mcp_wire_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool TEXT NOT NULL,
      ua TEXT,
      slug TEXT,
      query_len INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS signal_subscriptions (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL DEFAULT 'daily_brief',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_signal_subscriptions_status
      ON signal_subscriptions(status, created_at DESC);

    CREATE TABLE IF NOT EXISTS agent_access_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      lod TEXT,
      tokens_est INTEGER,
      signed INTEGER NOT NULL DEFAULT 0,
      verified INTEGER,
      path TEXT NOT NULL,
      ua TEXT,
      detail TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_access_created
      ON agent_access_log(created_at DESC);
  `);

  ensureColumn(database, 'articles', 'headline_zh', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(database, 'articles', 'summary_zh', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(database, 'articles', 'body_md_zh', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(database, 'articles', 'key_facts_zh_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(database, 'articles', 'source_url', 'TEXT');
  ensureColumn(database, 'articles', 'source_name', 'TEXT');
  ensureColumn(database, 'articles', 'external_id', 'TEXT');
  // Signal packet (additive; legacy rows stay readable via fallbacks).
  ensureColumn(database, 'articles', 'tldr_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(database, 'articles', 'tldr_zh_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(database, 'articles', 'brief_body', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(database, 'articles', 'brief_body_zh', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(database, 'articles', 'entities_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(database, 'articles', 'signal_type', "TEXT NOT NULL DEFAULT 'other'");
  ensureColumn(database, 'articles', 'impact_score', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(database, 'articles', 'key_metrics_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(database, 'articles', 'source_tier', 'TEXT');
  ensureColumn(database, 'articles', 'corroborating_sources_json', "TEXT NOT NULL DEFAULT '[]'");
  database.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_articles_external_id
      ON articles(external_id)
      WHERE external_id IS NOT NULL AND external_id != '';
    CREATE INDEX IF NOT EXISTS idx_articles_impact_published
      ON articles(status, impact_score DESC, date_published DESC);
    CREATE INDEX IF NOT EXISTS idx_articles_source_tier
      ON articles(status, source_tier, date_published DESC);
  `);

  try {
    database.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
        slug UNINDEXED,
        headline,
        summary,
        body_md,
        key_facts,
        tokenize='unicode61 remove_diacritics 2'
      );
    `);
    // Recreate triggers so UPDATE/INSERT stay in sync after column migrations.
    database.exec(`DROP TRIGGER IF EXISTS articles_ai`);
    database.exec(`DROP TRIGGER IF EXISTS articles_ad`);
    database.exec(`DROP TRIGGER IF EXISTS articles_au`);
    // SQLite 3.43+ contentful FTS5: use DELETE FROM fts WHERE rowid=… (not VALUES('delete', …)).
    database.exec(`
      CREATE TRIGGER articles_ai AFTER INSERT ON articles BEGIN
        INSERT INTO articles_fts(rowid, slug, headline, summary, body_md, key_facts)
        VALUES (new.rowid, new.slug, new.headline, new.summary, new.body_md, new.key_facts_json);
      END;
      CREATE TRIGGER articles_ad AFTER DELETE ON articles BEGIN
        DELETE FROM articles_fts WHERE rowid = old.rowid;
      END;
      CREATE TRIGGER articles_au AFTER UPDATE ON articles BEGIN
        DELETE FROM articles_fts WHERE rowid = old.rowid;
        INSERT INTO articles_fts(rowid, slug, headline, summary, body_md, key_facts)
        VALUES (new.rowid, new.slug, new.headline, new.summary, new.body_md, new.key_facts_json);
      END;
    `);
    const rebuildKey = database
      .prepare(`SELECT value FROM meta WHERE key = 'articles_fts_triggers_v2'`)
      .get() as { value: string } | undefined;
    if (!rebuildKey) {
      database.exec(`DELETE FROM articles_fts`);
      database.exec(`
        INSERT INTO articles_fts(rowid, slug, headline, summary, body_md, key_facts)
        SELECT rowid, slug, headline, summary, body_md, key_facts_json FROM articles
      `);
      database
        .prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('articles_fts_triggers_v2', '1')`)
        .run();
    }
  } catch {
    // FTS5 unavailable — list/detail still work without lexical search.
  }
}

function ensureColumn(
  database: Database.Database,
  table: string,
  column: string,
  ddl: string
) {
  const cols = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}
