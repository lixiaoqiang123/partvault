import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface AppConfig {
  port: number;
  dataDir: string;
  dbPath: string;
  datasheetsDir: string;
  imagesDir: string;
  webDistDir: string;
  skillFilePath: string;
  initialAdminUsername: string;
  initialAdminPassword: string;
  cookieSecure: 'auto' | 'true' | 'false';
  trustProxy: boolean | number | string;
  maxDatasheetBytes: number;
  maxImageBytes: number;
  maxExcelBytes: number;
}

export function parseTrustProxy(raw: boolean | number | string | undefined): boolean | number | string {
  if (raw === undefined) return false;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 0 ? raw : false;
  }
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') return false;
  if (lower === 'true' || lower === 'on' || lower === 'yes') return true;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const repoRoot = path.resolve(__dirname, '..', '..');
  const dataDir = path.resolve(overrides.dataDir ?? process.env.DATA_DIR ?? path.join(repoRoot, 'data'));
  const port = overrides.port ?? Number(process.env.PORT || 3080);
  const cookieSecureRaw = (overrides.cookieSecure ?? process.env.COOKIE_SECURE ?? 'auto').toLowerCase();
  const cookieSecure: 'auto' | 'true' | 'false' =
    cookieSecureRaw === 'true' || cookieSecureRaw === 'false' ? cookieSecureRaw : 'auto';
  const trustProxy = parseTrustProxy(overrides.trustProxy ?? process.env.TRUST_PROXY);

  const maxDatasheetMb = Number(process.env.MAX_DATASHEET_MB || 60);
  const maxImageMb = Number(process.env.MAX_IMAGE_MB || 20);
  const maxExcelMb = Number(process.env.MAX_EXCEL_MB || 100);

  return {
    port,
    dataDir,
    dbPath: overrides.dbPath ?? path.join(dataDir, 'partvault.db'),
    datasheetsDir: overrides.datasheetsDir ?? path.join(dataDir, 'datasheets'),
    imagesDir: overrides.imagesDir ?? path.join(dataDir, 'images'),
    webDistDir: overrides.webDistDir ?? path.join(repoRoot, 'web', 'dist'),
    skillFilePath: overrides.skillFilePath ?? path.join(repoRoot, 'SKILL.md'),
    initialAdminUsername: overrides.initialAdminUsername ?? (process.env.INITIAL_ADMIN_USERNAME ?? 'admin'),
    initialAdminPassword: overrides.initialAdminPassword ?? (process.env.INITIAL_ADMIN_PASSWORD ?? ''),
    cookieSecure,
    trustProxy,
    maxDatasheetBytes: overrides.maxDatasheetBytes ?? maxDatasheetMb * 1024 * 1024,
    maxImageBytes: overrides.maxImageBytes ?? maxImageMb * 1024 * 1024,
    maxExcelBytes: overrides.maxExcelBytes ?? maxExcelMb * 1024 * 1024,
  };
}
