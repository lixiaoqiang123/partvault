import type { AppDatabase } from './connection.js';

export function initSchema(db: AppDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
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
      domain TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      tier TEXT NOT NULL CHECK(tier IN ('official', 'distributor')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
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

    CREATE INDEX IF NOT EXISTS idx_components_deleted ON components(deleted_at);
    CREATE INDEX IF NOT EXISTS idx_components_category ON components(category_id);
    CREATE INDEX IF NOT EXISTS idx_components_part_number ON components(part_number);
    CREATE INDEX IF NOT EXISTS idx_components_marking ON components(marking);
    CREATE INDEX IF NOT EXISTS idx_components_package ON components(package_type);
    CREATE INDEX IF NOT EXISTS idx_components_location ON components(location);
    CREATE INDEX IF NOT EXISTS idx_datasheets_component ON datasheets(component_id, deleted_at);
    CREATE INDEX IF NOT EXISTS idx_datasheets_sha256 ON datasheets(sha256);
    CREATE INDEX IF NOT EXISTS idx_datasheet_notes_ds ON datasheet_notes(datasheet_id, page_number);
    CREATE INDEX IF NOT EXISTS idx_component_images_comp ON component_images(component_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_component_images_sha256 ON component_images(sha256);
    CREATE INDEX IF NOT EXISTS idx_stock_tx_comp ON stock_transactions(component_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions(expires_at);
  `);
}
