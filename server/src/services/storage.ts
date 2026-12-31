import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/connection.js';

export class FileStorage {
  constructor(private readonly config: AppConfig) {
    fs.mkdirSync(config.datasheetsDir, { recursive: true });
    fs.mkdirSync(config.imagesDir, { recursive: true });
  }

  public sha256(buf: Buffer): string {
    return crypto.createHash('sha256').update(buf).digest('hex');
  }

  public datasheetPath(sha256: string): string {
    const safe = sha256.replace(/[^a-f0-9]/gi, '');
    return path.join(this.config.datasheetsDir, `${safe}.pdf`);
  }

  public imagePath(sha256: string, ext: string): string {
    const safe = sha256.replace(/[^a-f0-9]/gi, '');
    const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
    return path.join(this.config.imagesDir, `${safe}.${cleanExt}`);
  }

  public saveDatasheet(buf: Buffer): { sha256: string; filePath: string; fileSize: number } {
    const sha256 = this.sha256(buf);
    const filePath = this.datasheetPath(sha256);
    if (!fs.existsSync(filePath)) {
      const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, filePath);
    }
    return { sha256, filePath, fileSize: buf.length };
  }

  public saveImage(buf: Buffer, ext: string): { sha256: string; filePath: string; fileSize: number; ext: string } {
    const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png';
    const sha256 = this.sha256(buf);
    const filePath = this.imagePath(sha256, cleanExt);
    if (!fs.existsSync(filePath)) {
      const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, filePath);
    }
    return { sha256, filePath, fileSize: buf.length, ext: cleanExt };
  }

  public resolveImagePath(sha256: string, mimeType: string): string | null {
    const ext = mimeToExt(mimeType);
    const candidate = this.imagePath(sha256, ext);
    if (fs.existsSync(candidate)) return candidate;
    // Fallback scan for matching sha256 prefix
    const safe = sha256.replace(/[^a-f0-9]/gi, '');
    for (const fallbackExt of ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp']) {
      const p = this.imagePath(safe, fallbackExt);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  public cleanupOrphanDatasheet(db: AppDatabase, sha256: string): void {
    const ref = db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM datasheets WHERE sha256 = ?', sha256);
    if ((ref?.cnt ?? 0) > 0) return;
    const filePath = this.datasheetPath(sha256);
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
    }
  }

  public cleanupOrphanImage(db: AppDatabase, sha256: string, mimeType: string): void {
    const ref = db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM component_images WHERE sha256 = ?', sha256);
    if ((ref?.cnt ?? 0) > 0) return;
    // Keep deduplicated disk blob alive only while a reversible, un-rolled-back image.delete audit entry
    // whose parent component still exists can restore it
    const auditRef = db.get<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM audit_logs a
       WHERE a.action = 'image.delete'
         AND a.reversible = 1
         AND a.rolled_back_at IS NULL
         AND a.before_snapshot_json IS NOT NULL
         AND json_extract(a.before_snapshot_json, '$.sha256') = ?
         AND EXISTS (
           SELECT 1 FROM components c
           WHERE c.id = json_extract(a.before_snapshot_json, '$.component_id')
             AND c.user_id = a.user_id
         )`,
      sha256,
    );
    if ((auditRef?.cnt ?? 0) > 0) return;
    const p = this.resolveImagePath(sha256, mimeType);
    if (p && fs.existsSync(p)) {
      fs.rmSync(p, { force: true });
    }
  }
}

export function mimeToExt(mime: string): string {
  const m = mime.toLowerCase().split(';')[0].trim();
  if (m === 'image/jpeg' || m === 'image/jpg') return 'jpg';
  if (m === 'image/png') return 'png';
  if (m === 'image/webp') return 'webp';
  if (m === 'image/gif') return 'gif';
  if (m === 'image/bmp') return 'bmp';
  return 'png';
}

export function detectImageMime(buf: Buffer): { mimeType: string; ext: string } | null {
  if (buf.length < 12) return null;
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  // GIF
  if (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a') {
    return { mimeType: 'image/gif', ext: 'gif' };
  }
  // WEBP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  // BMP
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return { mimeType: 'image/bmp', ext: 'bmp' };
  }
  return null;
}
