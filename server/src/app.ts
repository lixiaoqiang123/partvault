import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { loadConfig, type AppConfig } from './config.js';
import { AppDatabase } from './db/connection.js';
import { initSchema } from './db/schema.js';
import { createAuditRouter } from './routes/audit.js';
import { createAuthRouter } from './routes/auth.js';
import { createCategoriesRouter } from './routes/categories.js';
import { createComponentsRouter } from './routes/components.js';
import { createDatasheetsRouter } from './routes/datasheets.js';
import { createImagesRouter } from './routes/images.js';
import { createMcpRouter } from './routes/mcp.js';
import { createSettingsRouter } from './routes/settings.js';
import { createTrashRouter } from './routes/trash.js';
import { createInvitesRouter, createUsersRouter } from './routes/users.js';
import { AuditService } from './services/audit.js';
import { AuthService } from './services/auth.js';
import { CategoryService } from './services/categories.js';
import { ComponentService } from './services/components.js';
import { DatasheetService } from './services/datasheets.js';
import { ExcelImportService } from './services/excel-import.js';
import { ImageService } from './services/images.js';
import { FileStorage } from './services/storage.js';

export interface AppInstance {
  app: express.Express;
  config: AppConfig;
  db: AppDatabase;
  services: {
    auth: AuthService;
    audit: AuditService;
    storage: FileStorage;
    categories: CategoryService;
    components: ComponentService;
    datasheets: DatasheetService;
    images: ImageService;
    excelImport: ExcelImportService;
  };
  close: () => void;
}

export function createApp(
  configOverrides: Partial<AppConfig> = {},
  options: { allowUnsafeFetchForTests?: boolean } = {},
): AppInstance {
  const config = loadConfig(configOverrides);
  const db = new AppDatabase(config.dbPath);
  let storage: FileStorage;
  let auth: AuthService;
  let audit: AuditService;
  let categories: CategoryService;
  let images: ImageService;
  let components: ComponentService;
  let datasheets: DatasheetService;
  let excelImport: ExcelImportService;
  try {
    initSchema(db);
    storage = new FileStorage(config);
    auth = new AuthService(db, config);
    audit = new AuditService(db, storage);
    categories = new CategoryService(db, audit);
    images = new ImageService(db, storage, audit, config, options.allowUnsafeFetchForTests);
    components = new ComponentService(db, categories, images, storage, audit);
    datasheets = new DatasheetService(db, storage, audit, config, options.allowUnsafeFetchForTests);
    excelImport = new ExcelImportService(db, components, images, audit);
  } catch (err) {
    try {
      db.close();
    } catch {
      // Ignore close cleanup error
    }
    throw err;
  }

  const app = express();
  app.set('trust proxy', config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: false, // Allows PDF.js worker blobs & inline canvas rendering cleanly on HTTP/HTTPS self-hosted servers
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/v1/health', (_req, res) => {
    res.json({ ok: true, service: 'partvault', initialized: auth.isInitialized() });
  });

  app.use('/api/v1/auth', createAuthRouter(auth, audit));
  app.use('/api/v1/users', createUsersRouter(auth, audit, storage));
  app.use('/api/v1/invites', createInvitesRouter(auth, audit));
  app.use('/api/v1/categories', createCategoriesRouter(auth, categories));
  app.use('/api/v1/components', createComponentsRouter(auth, components, datasheets, images, config));
  app.use('/api/v1/datasheets', createDatasheetsRouter(auth, datasheets));
  app.use('/api/v1/images', createImagesRouter(auth, images));
  app.use('/api/v1/audit', createAuditRouter(auth, audit));
  app.use('/api/v1/trash', createTrashRouter(auth, components, datasheets));
  app.use('/api/v1/settings', createSettingsRouter(auth, datasheets, excelImport, config));

  // Remote Streamable HTTP MCP Endpoint
  app.use('/mcp', createMcpRouter({ auth, categories, components, datasheets, images }));

  // Serve compiled frontend if present
  if (fs.existsSync(config.webDistDir)) {
    app.use(express.static(config.webDistDir, { index: false }));
    app.get(/^(?!\/api\/|\/mcp).*/, (_req, res) => {
      res.sendFile(path.join(config.webDistDir, 'index.html'));
    });
  }

  // Unified error handler (including multer file size errors)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? '上传文件体积超出限制' : `文件上传失败: ${err.message}`;
      res.status(400).json({ error: msg });
      return;
    }
    const message = err instanceof Error ? err.message : '服务器内部错误';
    res.status(500).json({ error: message });
  });

  return {
    app,
    config,
    db,
    services: { auth, audit, storage, categories, components, datasheets, images, excelImport },
    close: () => db.close(),
  };
}
