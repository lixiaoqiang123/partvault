import { z } from 'zod';

export const DOC_TYPES = ['datasheet', 'reference_manual', 'errata', 'app_note', 'other'] as const;
export type DocType = (typeof DOC_TYPES)[number];

export const SOURCE_TIERS = ['official', 'distributor', 'unverified', 'manual_upload'] as const;
export type SourceTier = (typeof SOURCE_TIERS)[number];

export const IMAGE_KINDS = ['photo', 'label', 'order_screenshot', 'pinout', 'other'] as const;
export type ImageKind = (typeof IMAGE_KINDS)[number];

export const TOKEN_PERMISSIONS = ['read', 'read_write'] as const;
export type TokenPermission = (typeof TOKEN_PERMISSIONS)[number];

export const USER_ROLES = ['admin', 'user'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export interface AuthActorInfo {
  type: 'user' | 'agent';
  userId: string;
  username: string;
  role: UserRole;
  name: string;
  permission: TokenPermission;
}

export interface UserAccount {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  disabledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InviteCode {
  id: string;
  codePrefix: string;
  note: string;
  maxUses: number;
  usedCount: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdBy: string | null;
  createdByName?: string | null;
  createdAt: string;
}

export const NOTE_COLORS = ['blue', 'amber', 'emerald', 'rose', 'slate'] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  datasheet: '主数据手册',
  reference_manual: '参考手册',
  errata: '勘误表',
  app_note: '应用笔记',
  other: '其他文档',
};

export const SOURCE_TIER_LABELS: Record<SourceTier, string> = {
  official: '原厂官网',
  distributor: '可信分销商',
  unverified: '待确认来源',
  manual_upload: '手动上传',
};

export const IMAGE_KIND_LABELS: Record<ImageKind, string> = {
  photo: '实物照片',
  label: '包装/标签照',
  order_screenshot: '订单截图',
  pinout: '引脚/尺寸图',
  other: '其他图片',
};

export interface Category {
  id: string;
  name: string;
  parentId: string | null;
  defaultNeedsDatasheet: boolean;
  specTemplate: string[];
  sortOrder: number;
  componentCount?: number;
}

export interface ComponentItem {
  id: string;
  name: string;
  partNumber: string;
  manufacturer: string;
  marking: string;
  categoryId: string | null;
  categoryName?: string | null;
  packageType: string;
  description: string;
  specs: Record<string, string>;
  tags: string[];
  quantity: number | null;
  quantityUnit: string;
  stockNote: string;
  minStock: number | null;
  location: string;
  remark: string;
  needsDatasheet: boolean;
  needsVerification: boolean;
  recordedAt: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  isLowStock: boolean;
  datasheetCount: number;
  imageCount: number;
  primaryImageId: string | null;
}

export interface Datasheet {
  id: string;
  componentId: string;
  title: string;
  docType: DocType;
  version: string;
  isPrimary: boolean;
  sourceUrl: string | null;
  sourceDomain: string | null;
  sourceTier: SourceTier;
  sha256: string;
  fileName: string;
  fileSize: number;
  pageCount: number | null;
  collectedBy: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  noteCount?: number;
}

export interface DatasheetNote {
  id: string;
  datasheetId: string;
  pageNumber: number | null;
  title: string;
  content: string;
  color: NoteColor;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ComponentImage {
  id: string;
  componentId: string;
  kind: ImageKind;
  caption: string;
  sha256: string;
  mimeType: string;
  fileName: string;
  fileSize: number;
  sortOrder: number;
  uploadedBy: string;
  createdAt: string;
}

export interface StockTransaction {
  id: string;
  componentId: string;
  changeType: 'in' | 'out' | 'set';
  delta: number | null;
  beforeQuantity: number | null;
  afterQuantity: number | null;
  beforeStockNote: string;
  afterStockNote: string;
  reason: string;
  actorType: 'user' | 'admin' | 'agent' | 'system';
  actorName: string;
  createdAt: string;
}

export interface ComponentDetail extends ComponentItem {
  datasheets: Datasheet[];
  images: ComponentImage[];
  recentTransactions: StockTransaction[];
}

export interface AuditLog {
  id: string;
  actorType: 'user' | 'admin' | 'agent' | 'system';
  actorName: string;
  action: string;
  entityType: 'component' | 'datasheet' | 'datasheet_note' | 'image' | 'category' | 'settings' | 'batch' | 'user' | 'invite';
  entityId: string;
  entityLabel: string;
  summary: string;
  beforeSnapshot: unknown | null;
  afterSnapshot: unknown | null;
  reversible: boolean;
  rolledBackAt: string | null;
  createdAt: string;
}

export interface OfficialDomain {
  id: string;
  domain: string;
  label: string;
  tier: 'official' | 'distributor';
  createdAt: string;
}

export interface ApiToken {
  id: string;
  name: string;
  tokenPrefix: string;
  permission: TokenPermission;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface InventorySummary {
  totalComponents: number;
  lowStockCount: number;
  missingDatasheetCount: number;
  needsVerificationCount: number;
  totalDatasheets: number;
  totalImages: number;
  trashCount: number;
}

export interface ExcelPreviewRow {
  rowIndex: number;
  serial: string;
  name: string;
  partNumber: string;
  manufacturer: string;
  packageType: string;
  marking: string;
  categoryName: string;
  quantity: number | null;
  quantityUnit: string;
  stockNote: string;
  location: string;
  remark: string;
  recordedAt: string;
  needsDatasheet: boolean;
  needsVerification: boolean;
  imageRef: string | null;
  imageFound: boolean;
  duplicateMatchId: string | null;
}

export interface ExcelImportPreview {
  sheetName: string;
  photoSheetName: string | null;
  totalRows: number;
  uniqueImagesFound: number;
  linkedRowsCount: number;
  duplicateCount: number;
  warnings: string[];
  rows: ExcelPreviewRow[];
}

export const componentCreateSchema = z.object({
  name: z.string().trim().min(1, '元件名称不能为空').max(200),
  partNumber: z.string().trim().min(1, '型号/规格不能为空').max(300),
  manufacturer: z.string().trim().max(200).optional().default(''),
  marking: z.string().trim().max(120).optional().default(''),
  categoryId: z.string().trim().nullable().optional().default(null),
  packageType: z.string().trim().max(120).optional().default(''),
  description: z.string().trim().max(2000).optional().default(''),
  specs: z.record(z.string(), z.string()).optional().default({}),
  tags: z.array(z.string().trim().min(1).max(60)).optional().default([]),
  quantity: z.number().int().min(0).nullable().optional().default(0),
  quantityUnit: z.string().trim().min(1).max(20).optional().default('个'),
  stockNote: z.string().trim().max(200).optional().default(''),
  minStock: z.number().int().min(0).nullable().optional().default(null),
  location: z.string().trim().max(200).optional().default(''),
  remark: z.string().trim().max(2000).optional().default(''),
  needsDatasheet: z.boolean().optional(),
  needsVerification: z.boolean().optional().default(false),
  recordedAt: z.string().trim().max(40).optional(),
});

// Stock fields (quantity/quantityUnit/stockNote) must go through POST /components/:id/stock so transactions stay consistent
export const componentUpdateSchema = componentCreateSchema
  .omit({ quantity: true, quantityUnit: true, stockNote: true })
  .partial();

export const stockAdjustSchema = z.object({
  changeType: z.enum(['in', 'out', 'set']),
  amount: z.number().int().min(0).nullable().optional(),
  quantityUnit: z.string().trim().min(1).max(20).optional(),
  stockNote: z.string().trim().max(200).optional(),
  reason: z.string().trim().max(500).optional().default(''),
});

export const datasheetFetchUrlSchema = z.object({
  url: z.string().trim().url('请输入有效的 URL'),
  title: z.string().trim().max(300).optional(),
  docType: z.enum(DOC_TYPES).optional().default('datasheet'),
  version: z.string().trim().max(100).optional().default(''),
  isPrimary: z.boolean().optional(),
});

export const datasheetUpdateSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  docType: z.enum(DOC_TYPES).optional(),
  version: z.string().trim().max(100).optional(),
  isPrimary: z.boolean().optional(),
  sourceUrl: z.string().trim().url().nullable().optional(),
});

export const datasheetNoteCreateSchema = z.object({
  pageNumber: z.number().int().min(1).nullable().optional().default(null),
  title: z.string().trim().min(1, '标题不能为空').max(200),
  content: z.string().trim().max(5000).optional().default(''),
  color: z.enum(NOTE_COLORS).optional().default('blue'),
});

export const datasheetNoteUpdateSchema = datasheetNoteCreateSchema.partial();

export const categoryCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  parentId: z.string().trim().nullable().optional().default(null),
  defaultNeedsDatasheet: z.boolean().optional().default(true),
  specTemplate: z.array(z.string().trim().min(1).max(60)).optional().default([]),
  sortOrder: z.number().int().optional().default(100),
});

export const categoryUpdateSchema = categoryCreateSchema.partial();

export const officialDomainCreateSchema = z.object({
  domain: z.string().trim().min(3).max(200),
  label: z.string().trim().min(1).max(120),
  tier: z.enum(['official', 'distributor']).default('official'),
});

export const tokenCreateSchema = z.object({
  name: z.string().trim().min(1, '名称不能为空').max(80),
  permission: z.enum(TOKEN_PERMISSIONS).default('read_write'),
});

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, '用户名至少 2 个字符')
  .max(32, '用户名不能超过 32 个字符')
  .regex(/^[a-z0-9][a-z0-9._-]*$/, '用户名仅支持小写字母、数字、点、下划线和连字符，且须以字母或数字开头');

export const userCreateSchema = z.object({
  username: usernameSchema,
  displayName: z.string().trim().min(1, '显示名称不能为空').max(60).optional(),
  password: z.string().min(6, '密码长度至少为 6 位').max(200, '密码长度不能超过 200 位'),
  role: z.enum(USER_ROLES).optional().default('user'),
});

export const userUpdateSchema = z.object({
  displayName: z.string().trim().min(1, '显示名称不能为空').max(60).optional(),
  role: z.enum(USER_ROLES).optional(),
  disabled: z.boolean().optional(),
});

export const userResetPasswordSchema = z.object({
  newPassword: z.string().min(6, '新密码长度至少为 6 位').max(200, '密码长度不能超过 200 位'),
});

export const inviteCreateSchema = z.object({
  note: z.string().trim().max(120).optional().default(''),
  maxUses: z.number().int().min(1, '可用次数至少为 1').max(100, '单次最多 100 次').optional().default(1),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional().default(7),
});

export const registerWithInviteSchema = z.object({
  inviteCode: z.string().trim().min(4, '请输入有效的邀请码').max(100),
  username: usernameSchema,
  displayName: z.string().trim().max(60).optional(),
  password: z.string().min(6, '密码长度至少为 6 位').max(200, '密码长度不能超过 200 位'),
});
