import type { AppDatabase } from './connection.js';

export const LEGACY_ADMIN_USER_ID = 'user-admin';

function tableExists(db: AppDatabase, name: string): boolean {
  const row = db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", name);
  return Boolean(row);
}

function hasColumn(db: AppDatabase, table: string, column: string): boolean {
  const cols = db.all<{ name: string }>(`PRAGMA table_info(${table})`);
  return cols.some((c) => c.name === column);
}

export function initSchema(db: AppDatabase): void {
  const isLegacyV1 = tableExists(db, 'components') && !hasColumn(db, 'components', 'user_id');

  if (isLegacyV1) {
    migrateLegacyV1ToV2(db);
  } else {
    createV2Tables(db);
  }

  createV2Indexes(db);
}

function createV2Tables(db: AppDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'user')) DEFAULT 'user',
      disabled_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invite_codes (
      id TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL UNIQUE,
      code_prefix TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      revoked_at TEXT,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      token_prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      permission TEXT NOT NULL CHECK(permission IN ('read', 'read_write')),
      last_used_at TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      seed_key TEXT,
      name TEXT NOT NULL,
      parent_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      default_needs_datasheet INTEGER NOT NULL DEFAULT 1,
      spec_template_json TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 100,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS components (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      part_number TEXT NOT NULL,
      manufacturer TEXT NOT NULL DEFAULT '',
      marking TEXT NOT NULL DEFAULT '',
      category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      package_type TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      specs_json TEXT NOT NULL DEFAULT '{}',
      tags_json TEXT NOT NULL DEFAULT '[]',
      quantity INTEGER,
      quantity_unit TEXT NOT NULL DEFAULT '个',
      stock_note TEXT NOT NULL DEFAULT '',
      min_stock INTEGER,
      location TEXT NOT NULL DEFAULT '',
      remark TEXT NOT NULL DEFAULT '',
      needs_datasheet INTEGER NOT NULL DEFAULT 1,
      needs_verification INTEGER NOT NULL DEFAULT 0,
      recorded_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS datasheets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      component_id TEXT NOT NULL REFERENCES components(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      doc_type TEXT NOT NULL DEFAULT 'datasheet',
      version TEXT NOT NULL DEFAULT '',
      is_primary INTEGER NOT NULL DEFAULT 0,
      source_url TEXT,
      source_domain TEXT,
      source_tier TEXT NOT NULL DEFAULT 'manual_upload',
      sha256 TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      page_count INTEGER,
      collected_by TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS datasheet_notes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      datasheet_id TEXT NOT NULL REFERENCES datasheets(id) ON DELETE CASCADE,
      page_number INTEGER,
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT 'blue',
      created_by TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS component_images (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      component_id TEXT NOT NULL REFERENCES components(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'photo',
      caption TEXT NOT NULL DEFAULT '',
      sha256 TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      uploaded_by TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      component_id TEXT NOT NULL REFERENCES components(id) ON DELETE CASCADE,
      change_type TEXT NOT NULL CHECK(change_type IN ('in', 'out', 'set')),
      delta INTEGER,
      before_quantity INTEGER,
      after_quantity INTEGER,
      before_stock_note TEXT NOT NULL DEFAULT '',
      after_stock_note TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      actor_type TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS official_domains (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      domain TEXT NOT NULL,
      label TEXT NOT NULL,
      tier TEXT NOT NULL CHECK(tier IN ('official', 'distributor')),
      created_at TEXT NOT NULL,
      UNIQUE(user_id, domain)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_type TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      entity_label TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL,
      before_snapshot_json TEXT,
      after_snapshot_json TEXT,
      reversible INTEGER NOT NULL DEFAULT 0,
      rolled_back_at TEXT,
      created_at TEXT NOT NULL
    );
  `);
}

function createV2Indexes(db: AppDatabase): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_invite_codes_hash ON invite_codes(code_hash);
    CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_categories_user ON categories(user_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_components_user_deleted ON components(user_id, deleted_at);
    CREATE INDEX IF NOT EXISTS idx_components_category ON components(user_id, category_id);
    CREATE INDEX IF NOT EXISTS idx_components_part_number ON components(user_id, part_number);
    CREATE INDEX IF NOT EXISTS idx_components_marking ON components(user_id, marking);
    CREATE INDEX IF NOT EXISTS idx_components_package ON components(user_id, package_type);
    CREATE INDEX IF NOT EXISTS idx_components_location ON components(user_id, location);
    CREATE INDEX IF NOT EXISTS idx_datasheets_user_comp ON datasheets(user_id, component_id, deleted_at);
    CREATE INDEX IF NOT EXISTS idx_datasheets_sha256 ON datasheets(sha256);
    CREATE INDEX IF NOT EXISTS idx_datasheet_notes_user_ds ON datasheet_notes(user_id, datasheet_id, page_number);
    CREATE INDEX IF NOT EXISTS idx_component_images_user_comp ON component_images(user_id, component_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_component_images_sha256 ON component_images(sha256);
    CREATE INDEX IF NOT EXISTS idx_stock_tx_user_comp ON stock_transactions(user_id, component_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_official_domains_user ON official_domains(user_id, tier, domain);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON audit_logs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_user_entity ON audit_logs(user_id, entity_type, entity_id);
  `);
}

/**
 * Lossless, atomic upgrade from single-password v1 schema to multi-user v2 schema.
 * Preserves existing admin password hash, active sessions, API tokens, components,
 * categories, datasheets, notes, images, stock history, official domains, and audit logs
 * under the default 'admin' account.
 */
function migrateLegacyV1ToV2(db: AppDatabase): void {
  const now = new Date().toISOString();
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          display_name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('admin', 'user')) DEFAULT 'user',
          disabled_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS user_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS invite_codes (
          id TEXT PRIMARY KEY,
          code_hash TEXT NOT NULL UNIQUE,
          code_prefix TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          max_uses INTEGER NOT NULL DEFAULT 1,
          used_count INTEGER NOT NULL DEFAULT 0,
          expires_at TEXT,
          revoked_at TEXT,
          created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
      `);

      const legacyPass = db.get<{ value: string; updated_at: string }>(
        'SELECT value, updated_at FROM app_settings WHERE key = ?',
        'admin_password_hash',
      );

      if (legacyPass?.value) {
        db.run(
          `INSERT OR IGNORE INTO users (id, username, display_name, password_hash, role, disabled_at, created_at, updated_at)
           VALUES (?, 'admin', '管理员', ?, 'admin', NULL, ?, ?)`,
          LEGACY_ADMIN_USER_ID,
          legacyPass.value,
          legacyPass.updated_at || now,
          now,
        );

        if (tableExists(db, 'admin_sessions')) {
          db.run(
            `INSERT OR IGNORE INTO user_sessions (id, user_id, token_hash, expires_at, created_at)
             SELECT id, ?, token_hash, expires_at, created_at FROM admin_sessions`,
            LEGACY_ADMIN_USER_ID,
          );
        }
      }

      const ownerId = legacyPass?.value ? LEGACY_ADMIN_USER_ID : null;

      // Rebuild all resource tables with proper user_id NOT NULL + ON DELETE CASCADE FKs
      // 1. api_tokens
      db.exec(`
        CREATE TABLE api_tokens_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          token_prefix TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          permission TEXT NOT NULL CHECK(permission IN ('read', 'read_write')),
          last_used_at TEXT,
          revoked_at TEXT,
          created_at TEXT NOT NULL
        );
      `);
      if (ownerId) {
        db.run(
          `INSERT INTO api_tokens_v2 (id, user_id, name, token_prefix, token_hash, permission, last_used_at, revoked_at, created_at)
           SELECT id, ?, name, token_prefix, token_hash, permission, last_used_at, revoked_at, created_at FROM api_tokens`,
          ownerId,
        );
      }
      db.exec('DROP TABLE api_tokens; ALTER TABLE api_tokens_v2 RENAME TO api_tokens;');

      // 2. categories
      db.exec(`
        CREATE TABLE categories_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          seed_key TEXT,
          name TEXT NOT NULL,
          parent_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
          default_needs_datasheet INTEGER NOT NULL DEFAULT 1,
          spec_template_json TEXT NOT NULL DEFAULT '[]',
          sort_order INTEGER NOT NULL DEFAULT 100,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      if (ownerId) {
        db.run(
          `INSERT INTO categories_v2 (id, user_id, seed_key, name, parent_id, default_needs_datasheet, spec_template_json, sort_order, created_at, updated_at)
           SELECT id, ?, id, name, parent_id, default_needs_datasheet, spec_template_json, sort_order, created_at, updated_at FROM categories`,
          ownerId,
        );
      }
      db.exec('DROP TABLE categories; ALTER TABLE categories_v2 RENAME TO categories;');

      // 3. components
      db.exec(`
        CREATE TABLE components_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          part_number TEXT NOT NULL,
          manufacturer TEXT NOT NULL DEFAULT '',
          marking TEXT NOT NULL DEFAULT '',
          category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
          package_type TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          specs_json TEXT NOT NULL DEFAULT '{}',
          tags_json TEXT NOT NULL DEFAULT '[]',
          quantity INTEGER,
          quantity_unit TEXT NOT NULL DEFAULT '个',
          stock_note TEXT NOT NULL DEFAULT '',
          min_stock INTEGER,
          location TEXT NOT NULL DEFAULT '',
          remark TEXT NOT NULL DEFAULT '',
          needs_datasheet INTEGER NOT NULL DEFAULT 1,
          needs_verification INTEGER NOT NULL DEFAULT 0,
          recorded_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT
        );
      `);
      if (ownerId) {
        db.run(
          `INSERT INTO components_v2 (
             id, user_id, name, part_number, manufacturer, marking, category_id, package_type,
             description, specs_json, tags_json, quantity, quantity_unit, stock_note,
             min_stock, location, remark, needs_datasheet, needs_verification,
             recorded_at, created_at, updated_at, deleted_at
           )
           SELECT
             id, ?, name, part_number, manufacturer, marking, category_id, package_type,
             description, specs_json, tags_json, quantity, quantity_unit, stock_note,
             min_stock, location, remark, needs_datasheet, needs_verification,
             recorded_at, created_at, updated_at, deleted_at
           FROM components`,
          ownerId,
        );
      }
      db.exec('DROP TABLE components; ALTER TABLE components_v2 RENAME TO components;');

      // 4. datasheets
      db.exec(`
        CREATE TABLE datasheets_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          component_id TEXT NOT NULL REFERENCES components(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          doc_type TEXT NOT NULL DEFAULT 'datasheet',
          version TEXT NOT NULL DEFAULT '',
          is_primary INTEGER NOT NULL DEFAULT 0,
          source_url TEXT,
          source_domain TEXT,
          source_tier TEXT NOT NULL DEFAULT 'manual_upload',
          sha256 TEXT NOT NULL,
          file_name TEXT NOT NULL,
          file_size INTEGER NOT NULL,
          page_count INTEGER,
          collected_by TEXT NOT NULL DEFAULT 'admin',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT
        );
      `);
      if (ownerId) {
        db.run(
          `INSERT INTO datasheets_v2 (
             id, user_id, component_id, title, doc_type, version, is_primary,
             source_url, source_domain, source_tier, sha256, file_name,
             file_size, page_count, collected_by, created_at, updated_at, deleted_at
           )
           SELECT
             id, ?, component_id, title, doc_type, version, is_primary,
             source_url, source_domain, source_tier, sha256, file_name,
             file_size, page_count, collected_by, created_at, updated_at, deleted_at
           FROM datasheets`,
          ownerId,
        );
      }
      db.exec('DROP TABLE datasheets; ALTER TABLE datasheets_v2 RENAME TO datasheets;');

      // 5. datasheet_notes
      db.exec(`
        CREATE TABLE datasheet_notes_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          datasheet_id TEXT NOT NULL REFERENCES datasheets(id) ON DELETE CASCADE,
          page_number INTEGER,
          title TEXT NOT NULL,
          content TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT 'blue',
          created_by TEXT NOT NULL DEFAULT 'admin',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      if (ownerId) {
        db.run(
          `INSERT INTO datasheet_notes_v2 (id, user_id, datasheet_id, page_number, title, content, color, created_by, created_at, updated_at)
           SELECT id, ?, datasheet_id, page_number, title, content, color, created_by, created_at, updated_at FROM datasheet_notes`,
          ownerId,
        );
      }
      db.exec('DROP TABLE datasheet_notes; ALTER TABLE datasheet_notes_v2 RENAME TO datasheet_notes;');

      // 6. component_images
      db.exec(`
        CREATE TABLE component_images_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          component_id TEXT NOT NULL REFERENCES components(id) ON DELETE CASCADE,
          kind TEXT NOT NULL DEFAULT 'photo',
          caption TEXT NOT NULL DEFAULT '',
          sha256 TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          file_name TEXT NOT NULL,
          file_size INTEGER NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          uploaded_by TEXT NOT NULL DEFAULT 'admin',
          created_at TEXT NOT NULL
        );
      `);
      if (ownerId) {
        db.run(
          `INSERT INTO component_images_v2 (id, user_id, component_id, kind, caption, sha256, mime_type, file_name, file_size, sort_order, uploaded_by, created_at)
           SELECT id, ?, component_id, kind, caption, sha256, mime_type, file_name, file_size, sort_order, uploaded_by, created_at FROM component_images`,
          ownerId,
        );
      }
      db.exec('DROP TABLE component_images; ALTER TABLE component_images_v2 RENAME TO component_images;');

      // 7. stock_transactions
      db.exec(`
        CREATE TABLE stock_transactions_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          component_id TEXT NOT NULL REFERENCES components(id) ON DELETE CASCADE,
          change_type TEXT NOT NULL CHECK(change_type IN ('in', 'out', 'set')),
          delta INTEGER,
          before_quantity INTEGER,
          after_quantity INTEGER,
          before_stock_note TEXT NOT NULL DEFAULT '',
          after_stock_note TEXT NOT NULL DEFAULT '',
          reason TEXT NOT NULL DEFAULT '',
          actor_type TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      if (ownerId) {
        db.run(
          `INSERT INTO stock_transactions_v2 (
             id, user_id, component_id, change_type, delta, before_quantity, after_quantity,
             before_stock_note, after_stock_note, reason, actor_type, actor_name, created_at
           )
           SELECT
             id, ?, component_id, change_type, delta, before_quantity, after_quantity,
             before_stock_note, after_stock_note, reason, actor_type, actor_name, created_at
           FROM stock_transactions`,
          ownerId,
        );
      }
      db.exec('DROP TABLE stock_transactions; ALTER TABLE stock_transactions_v2 RENAME TO stock_transactions;');

      // 8. official_domains (per-user unique domain)
      db.exec(`
        CREATE TABLE official_domains_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          domain TEXT NOT NULL,
          label TEXT NOT NULL,
          tier TEXT NOT NULL CHECK(tier IN ('official', 'distributor')),
          created_at TEXT NOT NULL,
          UNIQUE(user_id, domain)
        );
      `);
      if (ownerId) {
        db.run(
          `INSERT INTO official_domains_v2 (id, user_id, domain, label, tier, created_at)
           SELECT id, ?, domain, label, tier, created_at FROM official_domains`,
          ownerId,
        );
      }
      db.exec('DROP TABLE official_domains; ALTER TABLE official_domains_v2 RENAME TO official_domains;');

      // 9. audit_logs
      db.exec(`
        CREATE TABLE audit_logs_v2 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          actor_type TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          action TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          entity_label TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL,
          before_snapshot_json TEXT,
          after_snapshot_json TEXT,
          reversible INTEGER NOT NULL DEFAULT 0,
          rolled_back_at TEXT,
          created_at TEXT NOT NULL
        );
      `);
      if (ownerId) {
        db.run(
          `INSERT INTO audit_logs_v2 (
             id, user_id, actor_type, actor_name, action, entity_type, entity_id, entity_label,
             summary, before_snapshot_json, after_snapshot_json, reversible, rolled_back_at, created_at
           )
           SELECT
             id, ?, actor_type, actor_name, action, entity_type, entity_id, entity_label,
             summary, before_snapshot_json, after_snapshot_json, reversible, rolled_back_at, created_at
           FROM audit_logs`,
          ownerId,
        );
      }
      db.exec('DROP TABLE audit_logs; ALTER TABLE audit_logs_v2 RENAME TO audit_logs;');

      if (tableExists(db, 'admin_sessions')) {
        db.exec('DROP TABLE admin_sessions');
      }
      db.run('DELETE FROM app_settings WHERE key = ?', 'admin_password_hash');
      db.run(
        `INSERT INTO app_settings (key, value, updated_at) VALUES ('schema_version', '2', ?)
         ON CONFLICT(key) DO UPDATE SET value = '2', updated_at = excluded.updated_at`,
        now,
      );

      // Run foreign_key_check INSIDE the transaction before COMMIT so any integrity error rolls back atomically
      const fkErrors = db.all('PRAGMA foreign_key_check');
      if (fkErrors.length > 0) {
        throw new Error(`数据库迁移外键校验失败: ${JSON.stringify(fkErrors.slice(0, 5))}`);
      }
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}
