import type {
  ApiToken,
  AuditLog,
  AuthActorInfo,
  Category,
  ComponentDetail,
  ComponentImage,
  ComponentItem,
  Datasheet,
  DatasheetNote,
  DocType,
  ExcelImportPreview,
  ImageKind,
  InventorySummary,
  InviteCode,
  NoteColor,
  OfficialDomain,
  TokenPermission,
  UserAccount,
  UserRole,
} from '@partvault/shared';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
  }
}

let onUnauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorizedHandler = fn;
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });

  if (res.status === 401 && !url.startsWith('/api/v1/auth/')) {
    onUnauthorizedHandler?.();
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = typeof data === 'object' && data && 'error' in data ? String(data.error) : `请求失败 (${res.status})`;
    const code = typeof data === 'object' && data && 'code' in data ? String(data.code) : undefined;
    throw new ApiError(msg, res.status, code);
  }
  return data as T;
}

export const api = {
  // Auth
  authStatus: () =>
    request<{ initialized: boolean; authenticated: boolean; actor: AuthActorInfo | null }>('/api/v1/auth/status'),
  setupAdmin: (body: { username?: string; displayName?: string; password: string }) =>
    request<{ ok: boolean; user: UserAccount }>('/api/v1/auth/setup', { method: 'POST', body: JSON.stringify(body) }),
  login: (username: string, password: string) =>
    request<{ ok: boolean; user: UserAccount }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  register: (body: { inviteCode: string; username: string; displayName?: string; password: string }) =>
    request<{ ok: boolean; user: UserAccount }>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => request<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/v1/auth/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  listTokens: () => request<{ items: ApiToken[] }>('/api/v1/auth/tokens'),
  createToken: (name: string, permission: TokenPermission) =>
    request<{ token: ApiToken; plainToken: string }>('/api/v1/auth/tokens', {
      method: 'POST',
      body: JSON.stringify({ name, permission }),
    }),
  revokeToken: (id: string) => request<{ ok: boolean }>(`/api/v1/auth/tokens/${id}`, { method: 'DELETE' }),

  // Admin: Users & Invite Codes
  listUsers: () => request<{ items: UserAccount[] }>('/api/v1/users'),
  createUser: (body: { username: string; displayName?: string; password: string; role?: UserRole }) =>
    request<UserAccount>('/api/v1/users', { method: 'POST', body: JSON.stringify(body) }),
  updateUser: (id: string, body: { displayName?: string; role?: UserRole; disabled?: boolean }) =>
    request<UserAccount>(`/api/v1/users/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  resetUserPassword: (id: string, newPassword: string) =>
    request<{ ok: boolean; user: UserAccount }>(`/api/v1/users/${id}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    }),
  deleteUser: (id: string) => request<{ ok: boolean }>(`/api/v1/users/${id}`, { method: 'DELETE' }),
  listInvites: () => request<{ items: InviteCode[] }>('/api/v1/invites'),
  createInvite: (body: { note?: string; maxUses?: number; expiresInDays?: number | null }) =>
    request<{ invite: InviteCode; plainCode: string }>('/api/v1/invites', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeInvite: (id: string) => request<{ ok: boolean }>(`/api/v1/invites/${id}`, { method: 'DELETE' }),

  // Summary & Facets
  getSummary: () => request<InventorySummary>('/api/v1/components/summary'),
  getFacets: () => request<{ packages: string[]; locations: string[]; tags: string[]; specKeys: string[] }>('/api/v1/components/facets'),

  // Categories
  listCategories: () => request<{ items: Category[] }>('/api/v1/categories'),
  createCategory: (body: { name: string; parentId?: string | null; defaultNeedsDatasheet?: boolean; specTemplate?: string[]; sortOrder?: number }) =>
    request<Category>('/api/v1/categories', { method: 'POST', body: JSON.stringify(body) }),
  updateCategory: (id: string, body: Partial<{ name: string; parentId: string | null; defaultNeedsDatasheet: boolean; specTemplate: string[]; sortOrder: number }>) =>
    request<Category>(`/api/v1/categories/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteCategory: (id: string) => request<{ ok: boolean }>(`/api/v1/categories/${id}`, { method: 'DELETE' }),

  // Components
  listComponents: (
    params: Record<string, string | number | boolean | undefined>,
    init?: Pick<RequestInit, 'signal'>,
  ) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '' && v !== false) {
        sp.set(k, String(v));
      }
    }
    const qs = sp.toString();
    return request<{ items: ComponentItem[]; total: number }>(`/api/v1/components${qs ? `?${qs}` : ''}`, init);
  },
  getComponent: (id: string) => request<ComponentDetail>(`/api/v1/components/${id}`),
  createComponent: (body: Record<string, unknown>) =>
    request<ComponentItem>('/api/v1/components', { method: 'POST', body: JSON.stringify(body) }),
  updateComponent: (id: string, body: Record<string, unknown>) =>
    request<ComponentItem>(`/api/v1/components/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  adjustStock: (
    id: string,
    body: { changeType: 'in' | 'out' | 'set'; amount?: number | null; quantityUnit?: string; stockNote?: string; reason?: string },
  ) => request<ComponentItem>(`/api/v1/components/${id}/stock`, { method: 'POST', body: JSON.stringify(body) }),
  deleteComponent: (id: string) => request<{ ok: boolean }>(`/api/v1/components/${id}`, { method: 'DELETE' }),

  // Datasheets
  listDatasheets: (componentId: string) => request<{ items: Datasheet[] }>(`/api/v1/components/${componentId}/datasheets`),
  uploadDatasheet: (
    componentId: string,
    file: File,
    meta: { title?: string; docType?: DocType; version?: string; sourceUrl?: string; isPrimary?: boolean },
  ) => {
    const fd = new FormData();
    fd.append('file', file);
    if (meta.title) fd.append('title', meta.title);
    if (meta.docType) fd.append('docType', meta.docType);
    if (meta.version) fd.append('version', meta.version);
    if (meta.sourceUrl) fd.append('sourceUrl', meta.sourceUrl);
    if (meta.isPrimary !== undefined) fd.append('isPrimary', String(meta.isPrimary));
    return request<Datasheet>(`/api/v1/components/${componentId}/datasheets/upload`, { method: 'POST', body: fd });
  },
  fetchDatasheetUrl: (
    componentId: string,
    body: { url: string; title?: string; docType?: DocType; version?: string; isPrimary?: boolean },
  ) => request<Datasheet>(`/api/v1/components/${componentId}/datasheets/fetch-url`, { method: 'POST', body: JSON.stringify(body) }),
  updateDatasheet: (id: string, body: Partial<{ title: string; docType: DocType; version: string; isPrimary: boolean; sourceUrl: string | null }>) =>
    request<Datasheet>(`/api/v1/datasheets/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteDatasheet: (id: string) => request<{ ok: boolean }>(`/api/v1/datasheets/${id}`, { method: 'DELETE' }),
  datasheetFileUrl: (id: string, download = false) => `/api/v1/datasheets/${id}/file${download ? '?download=1' : ''}`,

  // Datasheet Notes & Bookmarks
  listDatasheetNotes: (datasheetId: string) => request<{ items: DatasheetNote[] }>(`/api/v1/datasheets/${datasheetId}/notes`),
  createDatasheetNote: (
    datasheetId: string,
    body: { pageNumber?: number | null; title: string; content?: string; color?: NoteColor },
  ) => request<DatasheetNote>(`/api/v1/datasheets/${datasheetId}/notes`, { method: 'POST', body: JSON.stringify(body) }),
  updateDatasheetNote: (
    noteId: string,
    body: Partial<{ pageNumber: number | null; title: string; content: string; color: NoteColor }>,
  ) => request<DatasheetNote>(`/api/v1/datasheets/notes/${noteId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteDatasheetNote: (noteId: string) => request<{ ok: boolean }>(`/api/v1/datasheets/notes/${noteId}`, { method: 'DELETE' }),

  // Images
  listImages: (componentId: string) => request<{ items: ComponentImage[] }>(`/api/v1/components/${componentId}/images`),
  uploadImage: (componentId: string, file: File, meta: { kind?: ImageKind; caption?: string }) => {
    const fd = new FormData();
    fd.append('file', file);
    if (meta.kind) fd.append('kind', meta.kind);
    if (meta.caption) fd.append('caption', meta.caption);
    return request<ComponentImage>(`/api/v1/components/${componentId}/images`, { method: 'POST', body: fd });
  },
  deleteImage: (id: string) => request<{ ok: boolean }>(`/api/v1/images/${id}`, { method: 'DELETE' }),
  imageFileUrl: (id: string) => `/api/v1/images/${id}/file`,

  // Audit & Rollback
  listAuditLogs: (
    params: Record<string, string | number | undefined>,
    init?: Pick<RequestInit, 'signal'>,
  ) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') sp.set(k, String(v));
    }
    const qs = sp.toString();
    return request<{ items: AuditLog[]; total: number }>(`/api/v1/audit${qs ? `?${qs}` : ''}`, init);
  },
  rollbackAudit: (id: string) => request<{ ok: boolean; log: AuditLog }>(`/api/v1/audit/${id}/rollback`, { method: 'POST' }),

  // Trash
  listTrash: () =>
    request<{
      components: ComponentItem[];
      datasheets: Array<Datasheet & { componentName: string; componentPartNumber: string }>;
    }>('/api/v1/trash'),
  restoreComponent: (id: string) => request<ComponentItem>(`/api/v1/trash/components/${id}/restore`, { method: 'POST' }),
  purgeComponent: (id: string) => request<{ ok: boolean }>(`/api/v1/trash/components/${id}`, { method: 'DELETE' }),
  restoreDatasheet: (id: string) => request<Datasheet>(`/api/v1/trash/datasheets/${id}/restore`, { method: 'POST' }),
  purgeDatasheet: (id: string) => request<{ ok: boolean }>(`/api/v1/trash/datasheets/${id}`, { method: 'DELETE' }),

  // Settings & Excel Migration
  listDomains: () => request<{ items: OfficialDomain[] }>('/api/v1/settings/domains'),
  addDomain: (body: { domain: string; label: string; tier: 'official' | 'distributor' }) =>
    request<OfficialDomain>('/api/v1/settings/domains', { method: 'POST', body: JSON.stringify(body) }),
  deleteDomain: (id: string) => request<{ ok: boolean }>(`/api/v1/settings/domains/${id}`, { method: 'DELETE' }),
  getSkillDoc: () => request<{ content: string }>('/api/v1/settings/skill'),
  downloadExcelTemplate: async (empty = false): Promise<{ blob: Blob; fileName: string }> => {
    const url = `/api/v1/settings/excel-import/template${empty ? '?empty=1' : ''}`;
    const res = await fetch(url, { credentials: 'include' });
    if (res.status === 401) {
      onUnauthorizedHandler?.();
    }
    if (!res.ok) {
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json') ? await res.json() : await res.text();
      const msg = typeof data === 'object' && data && 'error' in data ? String(data.error) : `下载模板失败 (${res.status})`;
      throw new ApiError(msg, res.status);
    }
    const blob = await res.blob();
    const defaultName = empty ? 'PartVault-元器件导入空白模板.xlsx' : 'PartVault-元器件导入模板.xlsx';
    return { blob, fileName: defaultName };
  },
  previewExcelImport: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<ExcelImportPreview>('/api/v1/settings/excel-import/preview', { method: 'POST', body: fd });
  },
  commitExcelImport: (file: File, skipDuplicates: boolean) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('skipDuplicates', String(skipDuplicates));
    return request<{ imported: number; skipped: number; imagesAttached: number; warnings: string[] }>(
      '/api/v1/settings/excel-import/commit',
      { method: 'POST', body: fd },
    );
  },
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return iso;
  }
}

export function formatStockDisplay(item: Pick<ComponentItem, 'quantity' | 'quantityUnit' | 'stockNote'>): string {
  if (item.stockNote && item.quantity === null) return item.stockNote;
  if (item.stockNote && item.quantity !== null) return `${item.quantity} ${item.quantityUnit}（${item.stockNote}）`;
  if (item.quantity === null) return '未计数';
  return `${item.quantity} ${item.quantityUnit}`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below for restricted / non-HTTPS contexts
    }
  }
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}
