import React, { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  FolderTree,
  Globe,
  KeyRound,
  Lock,
  Plus,
  Shield,
  ShieldCheck,
  Ticket,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  ApiToken,
  AuthActorInfo,
  Category,
  ExcelImportPreview,
  InviteCode,
  OfficialDomain,
  TokenPermission,
  UserAccount,
  UserRole,
} from '@partvault/shared';
import { api, copyTextToClipboard, formatDateTime } from '../api/client';

type SettingsTab = 'agents' | 'excel' | 'categories' | 'domains' | 'accounts' | 'security';

interface SettingsPageProps {
  actor: AuthActorInfo | null;
  categories: Category[];
  onDataChanged: () => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ actor, categories, onDataChanged }) => {
  const isAdmin = actor?.role === 'admin';
  const [tab, setTab] = useState<SettingsTab>('agents');

  // Agent Tokens & Skill
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [tokenName, setTokenName] = useState('');
  const [tokenPerm, setTokenPerm] = useState<TokenPermission>('read_write');
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [skillContent, setSkillContent] = useState('');

  // Excel Migration
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [excelPreview, setExcelPreview] = useState<ExcelImportPreview | null>(null);
  const [excelLoading, setExcelLoading] = useState(false);
  const [excelCommitting, setExcelCommitting] = useState(false);
  const [templateDownloading, setTemplateDownloading] = useState<'sample' | 'empty' | null>(null);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [excelResult, setExcelResult] = useState<{ imported: number; skipped: number; imagesAttached: number; warnings: string[] } | null>(null);
  const [excelError, setExcelError] = useState('');

  // Domains
  const [domains, setDomains] = useState<OfficialDomain[]>([]);
  const [domDomain, setDomDomain] = useState('');
  const [domLabel, setDomLabel] = useState('');
  const [domTier, setDomTier] = useState<'official' | 'distributor'>('official');

  // Category creation
  const [catName, setCatName] = useState('');
  const [catParent, setCatParent] = useState('');
  const [catNeedsDs, setCatNeedsDs] = useState(true);
  const [catTemplates, setCatTemplates] = useState('');

  // Security
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [passMsg, setPassMsg] = useState('');
  const [passErr, setPassErr] = useState('');

  // Admin: Users & Invites
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [invites, setInvites] = useState<InviteCode[]>([]);
  const [accountErr, setAccountErr] = useState('');
  const [accountMsg, setAccountMsg] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newUserPass, setNewUserPass] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('user');
  const [creatingUser, setCreatingUser] = useState(false);

  const [resetTargetId, setResetTargetId] = useState<string | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [resettingPassword, setResettingPassword] = useState(false);

  const [inviteNote, setInviteNote] = useState('');
  const [inviteMaxUses, setInviteMaxUses] = useState(1);
  const [inviteExpireDays, setInviteExpireDays] = useState<string>('7');
  const [newlyCreatedInvite, setNewlyCreatedInvite] = useState<string | null>(null);

  const loadTokens = useCallback(async () => {
    const res = await api.listTokens();
    setTokens(res.items);
  }, []);

  const loadDomains = useCallback(async () => {
    const res = await api.listDomains();
    setDomains(res.items);
  }, []);

  const loadAccountsAndInvites = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const [uRes, iRes] = await Promise.all([api.listUsers(), api.listInvites()]);
      setUsers(uRes.items);
      setInvites(iRes.items);
    } catch (err) {
      setAccountErr(err instanceof Error ? err.message : '加载账号与邀请码失败');
    }
  }, [isAdmin]);

  useEffect(() => {
    loadTokens();
    loadDomains();
    api.getSkillDoc().then((r) => setSkillContent(r.content)).catch(() => {});
  }, [loadTokens, loadDomains]);

  useEffect(() => {
    if (isAdmin && tab === 'accounts') {
      void loadAccountsAndInvites();
    }
  }, [isAdmin, tab, loadAccountsAndInvites]);

  function copyText(key: string, text: string) {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 1800);
    });
  }

  async function handleCreateToken(e: React.FormEvent) {
    e.preventDefault();
    if (!tokenName.trim()) return;
    const res = await api.createToken(tokenName.trim(), tokenPerm);
    setNewlyCreatedToken(res.plainToken);
    setTokenName('');
    await loadTokens();
  }

  async function handleRevokeToken(id: string) {
    if (!window.confirm('确定吊销该智能体密钥？吊销后使用该密钥的智能体将立刻无法访问。')) return;
    await api.revokeToken(id);
    await loadTokens();
  }

  async function handleDownloadExcelTemplate(empty: boolean) {
    setTemplateDownloading(empty ? 'empty' : 'sample');
    setExcelError('');
    try {
      const { blob, fileName } = await api.downloadExcelTemplate(empty);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setExcelError(err instanceof Error ? err.message : '下载模板失败');
    } finally {
      setTemplateDownloading(null);
    }
  }

  async function handleExcelSelected(file: File | null) {
    setExcelFile(file);
    setExcelPreview(null);
    setExcelResult(null);
    setExcelError('');
    if (!file) return;
    setExcelLoading(true);
    try {
      const preview = await api.previewExcelImport(file);
      setExcelPreview(preview);
    } catch (err) {
      setExcelError(err instanceof Error ? err.message : 'Excel 解析失败');
    } finally {
      setExcelLoading(false);
    }
  }

  async function handleCommitExcel() {
    if (!excelFile) return;
    setExcelCommitting(true);
    setExcelError('');
    try {
      const res = await api.commitExcelImport(excelFile, skipDuplicates);
      setExcelResult(res);
      onDataChanged();
      // Refresh preview to reflect newly imported duplicates
      const updatedPreview = await api.previewExcelImport(excelFile);
      setExcelPreview(updatedPreview);
    } catch (err) {
      setExcelError(err instanceof Error ? err.message : '迁移导入失败');
    } finally {
      setExcelCommitting(false);
    }
  }

  async function handleAddDomain(e: React.FormEvent) {
    e.preventDefault();
    if (!domDomain.trim() || !domLabel.trim()) return;
    try {
      await api.addDomain({ domain: domDomain.trim(), label: domLabel.trim(), tier: domTier });
      setDomDomain('');
      setDomLabel('');
      await loadDomains();
    } catch (err) {
      alert(err instanceof Error ? err.message : '添加失败');
    }
  }

  async function handleAddCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!catName.trim()) return;
    try {
      await api.createCategory({
        name: catName.trim(),
        parentId: catParent || null,
        defaultNeedsDatasheet: catNeedsDs,
        specTemplate: catTemplates
          .split(/[,，\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setCatName('');
      setCatTemplates('');
      onDataChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : '创建分类失败');
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPassMsg('');
    setPassErr('');
    if (newPass.length < 6) {
      setPassErr('新密码长度至少 6 位');
      return;
    }
    if (newPass !== confirmPass) {
      setPassErr('两次输入的新密码不一致');
      return;
    }
    try {
      await api.changePassword(curPass, newPass);
      setCurPass('');
      setNewPass('');
      setConfirmPass('');
      setPassMsg('登录密码已更新，其他设备的旧登录会话已自动失效。');
    } catch (err) {
      setPassErr(err instanceof Error ? err.message : '修改密码失败');
    }
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setAccountErr('');
    setAccountMsg('');
    const cleanUser = newUsername.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(cleanUser)) {
      setAccountErr('用户名需为 2-32 位小写字母、数字、点、下划线或连字符，且以字母或数字开头');
      return;
    }
    if (newUserPass.length < 6) {
      setAccountErr('初始密码至少需要 6 位');
      return;
    }
    setCreatingUser(true);
    try {
      const created = await api.createUser({
        username: cleanUser,
        displayName: newDisplayName.trim() || undefined,
        password: newUserPass,
        role: newUserRole,
      });
      setNewUsername('');
      setNewDisplayName('');
      setNewUserPass('');
      setNewUserRole('user');
      setAccountMsg(`已创建账号「${created.displayName} (@${created.username})」，并已自动初始化独立分类树与官方域名表。`);
      await loadAccountsAndInvites();
    } catch (err) {
      setAccountErr(err instanceof Error ? err.message : '创建账号失败');
    } finally {
      setCreatingUser(false);
    }
  }

  async function handleToggleUserDisabled(user: UserAccount) {
    setAccountErr('');
    setAccountMsg('');
    const willDisable = !user.disabledAt;
    if (willDisable && !window.confirm(`确定禁用账号「${user.displayName} (@${user.username})」？禁用后该账号的网页会话和全部 MCP 密钥将立即失效。`)) {
      return;
    }
    try {
      await api.updateUser(user.id, { disabled: willDisable });
      setAccountMsg(willDisable ? `已禁用账号 @${user.username}` : `已重新启用账号 @${user.username}`);
      await loadAccountsAndInvites();
    } catch (err) {
      setAccountErr(err instanceof Error ? err.message : '更新账号状态失败');
    }
  }

  async function handleToggleUserRole(user: UserAccount) {
    setAccountErr('');
    setAccountMsg('');
    const nextRole: UserRole = user.role === 'admin' ? 'user' : 'admin';
    if (!window.confirm(`确定将账号 @${user.username} 角色调整为「${nextRole === 'admin' ? '管理员' : '普通用户'}」？`)) {
      return;
    }
    try {
      await api.updateUser(user.id, { role: nextRole });
      setAccountMsg(`已更新账号 @${user.username} 角色为${nextRole === 'admin' ? '管理员' : '普通用户'}`);
      await loadAccountsAndInvites();
    } catch (err) {
      setAccountErr(err instanceof Error ? err.message : '更新账号角色失败');
    }
  }

  async function handleResetUserPassword(e: React.FormEvent, user: UserAccount) {
    e.preventDefault();
    setAccountErr('');
    setAccountMsg('');
    if (resetPasswordVal.length < 6) {
      setAccountErr('新密码长度至少 6 位');
      return;
    }
    setResettingPassword(true);
    try {
      await api.resetUserPassword(user.id, resetPasswordVal);
      setResetTargetId(null);
      setResetPasswordVal('');
      setAccountMsg(`已重置账号 @${user.username} 的登录密码，其旧登录会话已失效。`);
    } catch (err) {
      setAccountErr(err instanceof Error ? err.message : '重置密码失败');
    } finally {
      setResettingPassword(false);
    }
  }

  async function handleDeleteUser(user: UserAccount) {
    setAccountErr('');
    setAccountMsg('');
    if (
      !window.confirm(
        `确定永久删除账号「${user.displayName} (@${user.username})」？\n\n该账号下的全部元件、数据手册记录、图片记录、书签、操作日志和 MCP 密钥将被彻底清除且不可恢复！（其他账号的数据不受影响）`,
      )
    ) {
      return;
    }
    try {
      await api.deleteUser(user.id);
      setAccountMsg(`已彻底删除账号 @${user.username} 及其全部隔离数据。`);
      await loadAccountsAndInvites();
    } catch (err) {
      setAccountErr(err instanceof Error ? err.message : '删除账号失败');
    }
  }

  async function handleCreateInvite(e: React.FormEvent) {
    e.preventDefault();
    setAccountErr('');
    setAccountMsg('');
    try {
      const expiresInDays = inviteExpireDays === 'never' ? null : Number(inviteExpireDays);
      const res = await api.createInvite({
        note: inviteNote.trim(),
        maxUses: Math.max(1, Number(inviteMaxUses) || 1),
        expiresInDays,
      });
      setNewlyCreatedInvite(res.plainCode);
      setInviteNote('');
      setInviteMaxUses(1);
      await loadAccountsAndInvites();
    } catch (err) {
      setAccountErr(err instanceof Error ? err.message : '生成邀请码失败');
    }
  }

  async function handleRevokeInvite(inv: InviteCode) {
    if (!window.confirm(`确定吊销邀请码「${inv.codePrefix}••••」？吊销后无法再用于注册。`)) return;
    setAccountErr('');
    try {
      await api.revokeInvite(inv.id);
      await loadAccountsAndInvites();
    } catch (err) {
      setAccountErr(err instanceof Error ? err.message : '吊销邀请码失败');
    }
  }

  const origin = window.location.origin;
  const mcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        partvault: {
          url: `${origin}/mcp`,
          headers: {
            Authorization: `Bearer ${newlyCreatedToken || '<在此填入你生成的 pv_xxx 密钥>'}`,
          },
        },
      },
    },
    null,
    2,
  );

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'agents', label: '智能体接入 & 密钥', icon: <Bot className="w-4 h-4" /> },
    { id: 'excel', label: 'Excel 数据迁移', icon: <FileSpreadsheet className="w-4 h-4" /> },
    { id: 'categories', label: '分类与参数模板', icon: <FolderTree className="w-4 h-4" /> },
    { id: 'domains', label: '官方来源域名', icon: <Globe className="w-4 h-4" /> },
    ...(isAdmin ? [{ id: 'accounts' as const, label: '账号与邀请码', icon: <Users className="w-4 h-4" /> }] : []),
    { id: 'security', label: '密码安全', icon: <KeyRound className="w-4 h-4" /> },
  ];

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="px-4 pt-3 border-b border-[var(--border-color)] bg-[var(--bg-surface)] shrink-0">
        <h2 className="text-base font-semibold text-[var(--ink-primary)] mb-2.5">系统设置</h2>
        <div className="flex items-center gap-1 overflow-x-auto">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-2 text-xs font-medium flex items-center gap-1.5 border-b-2 shrink-0 transition-colors ${
                tab === t.id
                  ? 'border-[var(--accent)] text-[var(--accent-ink)]'
                  : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-4 sm:p-6">
        <div className="max-w-4xl mx-auto space-y-5">
          {/* TAB 1: AGENTS & TOKENS */}
          {tab === 'agents' && (
            <>
              <div className="pv-card p-5 space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--ink-primary)]">智能体访问密钥（API / MCP Token）</h3>
                  <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                    为每个外部智能体（如 Antigravity、Claude Code、Cursor、OpenClaw）生成独立密钥，操作日志会按密钥名称准确区分操作者，随时可单独吊销。
                  </p>
                  {actor && (
                    <div className="mt-2 px-3 py-1.5 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--text-muted)] text-xs flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)]" />
                      <span>
                        账号数据隔离：此处生成的密钥仅绑定当前账号 <strong className="font-mono-tech text-[var(--text)]">@{actor.username}</strong>，通过 MCP / API 只能访问本账号自己的元件与手册数据。
                      </span>
                    </div>
                  )}
                </div>

                <form onSubmit={handleCreateToken} className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    required
                    value={tokenName}
                    onChange={(e) => setTokenName(e.target.value)}
                    placeholder="密钥名称（如：Antigravity、OpenClaw、Claude）"
                    className="pv-input flex-1 min-w-[200px] px-3 py-2 text-sm"
                  />
                  <select
                    value={tokenPerm}
                    onChange={(e) => setTokenPerm(e.target.value as TokenPermission)}
                    className="pv-input px-3 py-2 text-sm"
                  >
                    <option value="read_write">读写权限（增改元件、调库存、收手册）</option>
                    <option value="read">仅只读权限（仅搜索与查阅）</option>
                  </select>
                  <button type="submit" className="pv-btn-primary px-4 py-2 text-sm flex items-center gap-1.5">
                    <Plus className="w-4 h-4" /> 生成密钥
                  </button>
                </form>

                {newlyCreatedToken && (
                  <div className="p-3.5 rounded-lg bg-[var(--ok-bg)] text-[var(--ok-ink)] space-y-2">
                    <div className="text-xs font-semibold">新密钥已生成（仅展示这一次，请立刻复制保存）：</div>
                    <div className="flex items-center gap-2">
                      <code className="font-mono-tech text-xs px-2.5 py-1.5 rounded bg-[var(--bg-surface)] text-[var(--ink-primary)] flex-1 break-all border border-[var(--border-color)]">
                        {newlyCreatedToken}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyText('new-token', newlyCreatedToken)}
                        className="pv-btn-primary px-3 py-1.5 text-xs flex items-center gap-1 shrink-0"
                      >
                        {copiedId === 'new-token' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedId === 'new-token' ? '已复制' : '复制密钥'}
                      </button>
                    </div>
                  </div>
                )}

                <div className="divide-y divide-[var(--border-color)] border border-[var(--border-color)] rounded-lg overflow-hidden">
                  {tokens.length === 0 ? (
                    <div className="p-4 text-xs text-center text-[var(--ink-muted)]">尚未生成智能体密钥</div>
                  ) : (
                    tokens.map((tk) => (
                      <div key={tk.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs bg-[var(--bg-surface)]">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-sm text-[var(--ink-primary)]">{tk.name}</span>
                            <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">{tk.tokenPrefix}••••</span>
                            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                              {tk.permission === 'read_write' ? '读写' : '只读'}
                            </span>
                            {tk.revokedAt && (
                              <span className="px-1.5 py-0.5 rounded bg-[var(--danger-bg)] text-[var(--danger-ink)]">已吊销</span>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">
                            创建于 {formatDateTime(tk.createdAt)} · 最近使用：{tk.lastUsedAt ? formatDateTime(tk.lastUsedAt) : '尚未使用'}
                          </div>
                        </div>
                        {!tk.revokedAt && (
                          <button
                            type="button"
                            onClick={() => handleRevokeToken(tk.id)}
                            className="pv-btn-ghost px-2.5 py-1 text-xs text-[var(--danger-ink)]"
                          >
                            吊销
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="pv-card p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--ink-primary)]">一键复制 MCP 远程连接配置</h3>
                    <p className="text-xs text-[var(--ink-muted)]">支持 Streamable HTTP MCP 协议，贴到你的智能体 MCP 配置文件即可直接连接。</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText('mcp-cfg', mcpConfigJson)}
                    className="pv-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1"
                  >
                    {copiedId === 'mcp-cfg' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedId === 'mcp-cfg' ? '已复制' : '复制 JSON'}
                  </button>
                </div>
                <pre className="p-3.5 rounded-lg bg-[var(--bg-subtle)] font-mono-tech text-xs overflow-auto text-[var(--ink-primary)]">
                  {mcpConfigJson}
                </pre>
              </div>

              <div className="pv-card p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--ink-primary)]">智能体官方手册收集规范（SKILL.md）</h3>
                    <p className="text-xs text-[var(--ink-muted)]">将该规范交给你的外部智能体，约束其优先检索原厂官网 PDF、验证型号封装并回传书签。</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyText('skill', skillContent)}
                      className="pv-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1"
                    >
                      {copiedId === 'skill' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      复制
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const blob = new Blob([skillContent], { type: 'text/markdown;charset=utf-8' });
                        const a = document.createElement('a');
                        a.href = URL.createObjectURL(blob);
                        a.download = 'SKILL.md';
                        a.click();
                      }}
                      className="pv-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1"
                    >
                      <Download className="w-3.5 h-3.5" /> 下载 SKILL.md
                    </button>
                  </div>
                </div>
                <pre className="p-3.5 rounded-lg bg-[var(--bg-subtle)] font-mono-tech text-[11px] max-h-72 overflow-auto whitespace-pre-wrap text-[var(--ink-secondary)]">
                  {skillContent}
                </pre>
              </div>
            </>
          )}

          {/* TAB 2: EXCEL MIGRATION */}
          {tab === 'excel' && (
            <div className="pv-card p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Excel 批量导入 / 迁移（支持含照片大图）</h3>
                <p className="text-xs text-[var(--ink-muted)] mt-1 leading-relaxed">
                  可先下载标准 <code className="font-mono-tech">.xlsx</code> 导入模板按列填写（亦完全兼容原有{' '}
                  <code className="font-mono-tech">元器件库</code> + <code className="font-mono-tech">照片大图</code> 8 列双表结构）：自动解析厂商、封装、丝印、分类、库位、待确认标记、带单位或特殊数量（如{' '}
                  <code className="font-mono-tech">5条</code> / <code className="font-mono-tech">齐全</code> /{' '}
                  <code className="font-mono-tech">每色10，共40</code>），并自动提取超链接关联的内嵌大图去重入库。
                </p>
              </div>

              <div className="p-3.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-color)] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--ink-primary)]">第一步：下载标准导入模板 (.xlsx)</div>
                    <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">
                      内含 <code className="font-mono-tech">元器件库</code>、<code className="font-mono-tech">照片大图</code> 与{' '}
                      <code className="font-mono-tech">填写说明</code>（自动附带当前账号可用分类名称一览；含示例版导入前请删除或替换示例行）。
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={templateDownloading !== null}
                      onClick={() => handleDownloadExcelTemplate(false)}
                      className="pv-btn-primary px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {templateDownloading === 'sample' ? '正在生成...' : '下载模板（含示例）'}
                    </button>
                    <button
                      type="button"
                      disabled={templateDownloading !== null}
                      onClick={() => handleDownloadExcelTemplate(true)}
                      className="pv-btn-ghost px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {templateDownloading === 'empty' ? '正在生成...' : '下载空白模板'}
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-secondary)] pt-2 border-t border-[var(--border-color)]">
                  <span className="text-[var(--ink-muted)]">模板列说明：</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-medium">元件*</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-medium">型号/规格*</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border-color)] text-[var(--ink-secondary)]">厂商</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border-color)] text-[var(--ink-secondary)]">封装</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border-color)] text-[var(--ink-secondary)]">丝印</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border-color)] text-[var(--ink-secondary)]">分类（留空自动识别）</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border-color)] text-[var(--ink-secondary)]">数量</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border-color)] text-[var(--ink-secondary)]">库位</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border-color)] text-[var(--ink-secondary)]">备注</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border-color)] text-[var(--ink-secondary)]">记录日期</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border-color)] text-[var(--ink-secondary)]">照片（超链接到照片大图）</span>
                </div>
              </div>

              <label className="flex flex-col items-center justify-center border border-dashed border-[var(--border-strong)] rounded-lg py-7 px-4 cursor-pointer hover:border-[var(--accent)] hover:bg-[var(--surface-2)] transition-colors">
                <FileSpreadsheet className="w-7 h-7 text-[var(--text-muted)] mb-2" />
                <span className="text-sm font-medium text-[var(--ink-primary)]">
                  {excelFile ? excelFile.name : '第二步：点击选择填写好的 .xlsx 元器件库存表'}
                </span>
                <span className="text-xs text-[var(--ink-muted)] mt-1">先解析预览每一行与关联照片数量，确认无误后再写入数据库</span>
                <input
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={(e) => {
                    const selected = e.target.files?.[0] ?? null;
                    e.target.value = '';
                    void handleExcelSelected(selected);
                  }}
                />
              </label>

              {excelLoading && <div className="text-xs text-[var(--ink-muted)] text-center py-4">正在解析工作表与内嵌照片...</div>}
              {excelError && <div className="text-xs px-3 py-2 rounded bg-[var(--danger-bg)] text-[var(--danger-ink)]">{excelError}</div>}

              {excelResult && (
                <div className="p-3.5 rounded-lg bg-[var(--ok-bg)] text-[var(--ok-ink)] text-xs space-y-1">
                  <div className="font-semibold">
                    迁移完成：成功导入 {excelResult.imported} 个元件，跳过重复 {excelResult.skipped} 个，关联图片 {excelResult.imagesAttached} 次！
                  </div>
                  {excelResult.warnings.length > 0 && (
                    <div className="text-[11px] opacity-90">提示：{excelResult.warnings.slice(0, 5).join('；')}</div>
                  )}
                </div>
              )}

              {excelPreview && (
                <div className="space-y-3 pt-2 border-t border-[var(--border-color)]">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                    <div className="p-2.5 rounded bg-[var(--bg-subtle)]">
                      <div className="text-[var(--ink-muted)]">解析元件数</div>
                      <div className="font-mono-tech text-base font-semibold text-[var(--ink-primary)] mt-0.5">{excelPreview.totalRows}</div>
                    </div>
                    <div className="p-2.5 rounded bg-[var(--bg-subtle)]">
                      <div className="text-[var(--ink-muted)]">提取去重原图</div>
                      <div className="font-mono-tech text-base font-semibold text-[var(--ink-primary)] mt-0.5">{excelPreview.uniqueImagesFound} 张</div>
                    </div>
                    <div className="p-2.5 rounded bg-[var(--bg-subtle)]">
                      <div className="text-[var(--ink-muted)]">已匹配到图的行</div>
                      <div className="font-mono-tech text-base font-semibold text-[var(--ok-ink)] mt-0.5">{excelPreview.linkedRowsCount} 行</div>
                    </div>
                    <div className="p-2.5 rounded bg-[var(--bg-subtle)]">
                      <div className="text-[var(--ink-muted)]">库中已存在重复</div>
                      <div className="font-mono-tech text-base font-semibold text-[var(--warn-ink)] mt-0.5">{excelPreview.duplicateCount} 行</div>
                    </div>
                  </div>

                  {excelPreview.warnings.length > 0 && (
                    <div className="p-3 rounded bg-[var(--warn-bg)] text-[var(--warn-ink)] text-xs space-y-1">
                      <div className="font-medium">解析提示 ({excelPreview.warnings.length})：</div>
                      {excelPreview.warnings.slice(0, 6).map((w, i) => (
                        <div key={i}>· {w}</div>
                      ))}
                    </div>
                  )}

                  {excelPreview.totalRows === 0 ? (
                    <div className="p-4 rounded-lg bg-[var(--bg-subtle)] text-xs text-[var(--ink-muted)] text-center">
                      当前工作表「{excelPreview.sheetName}」未解析到有效元件行（除表头外为空），请按模板填写「元件」或「型号/规格」后重新上传。
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={skipDuplicates}
                            onChange={(e) => setSkipDuplicates(e.target.checked)}
                            className="rounded accent-[var(--accent)]"
                          />
                          自动跳过库中已存在的同名同型号元件（防止重复导入）
                        </label>
                        <button
                          type="button"
                          disabled={excelCommitting}
                          onClick={handleCommitExcel}
                          className="pv-btn-primary px-4 py-2 text-xs"
                        >
                          {excelCommitting ? '正在写入数据库与图片...' : '确认迁移导入'}
                        </button>
                      </div>

                      <div className="border border-[var(--border-color)] rounded-lg overflow-auto max-h-80">
                        <table className="w-full text-left text-xs border-collapse">
                          <thead className="bg-[var(--bg-subtle)] sticky top-0 text-[11px] text-[var(--ink-secondary)]">
                            <tr>
                              <th className="py-2 px-2.5">#</th>
                              <th className="py-2 px-2.5">元件 / 型号</th>
                              <th className="py-2 px-2.5">分类 / 库位</th>
                              <th className="py-2 px-2.5">数量</th>
                              <th className="py-2 px-2.5">丝印 / 状态</th>
                              <th className="py-2 px-2.5">照片匹配</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-color)]">
                            {excelPreview.rows.map((r) => (
                              <tr key={r.rowIndex} className={r.duplicateMatchId ? 'opacity-60' : ''}>
                                <td className="py-1.5 px-2.5 font-mono-tech text-[var(--ink-muted)]">{r.serial || r.rowIndex}</td>
                                <td className="py-1.5 px-2.5">
                                  <div className="font-medium text-[var(--ink-primary)]">{r.name}</div>
                                  <div className="font-mono-tech text-[11px] text-[var(--ink-secondary)]">
                                    {[r.partNumber, r.packageType, r.manufacturer].filter(Boolean).join(' · ')}
                                  </div>
                                </td>
                                <td className="py-1.5 px-2.5 text-[var(--ink-secondary)]">
                                  <div>{r.categoryName}</div>
                                  {r.location && (
                                    <div className="font-mono-tech text-[11px] text-[var(--ink-muted)]">{r.location}</div>
                                  )}
                                </td>
                                <td className="py-1.5 px-2.5 font-mono-tech">
                                  {r.stockNote
                                    ? r.quantity !== null
                                      ? `${r.quantity}${r.quantityUnit} (${r.stockNote})`
                                      : r.stockNote
                                    : `${r.quantity ?? 0} ${r.quantityUnit}`}
                                </td>
                                <td className="py-1.5 px-2.5 space-x-1">
                                  {r.marking && <span className="font-mono-tech px-1 rounded pv-badge-neutral">{r.marking}</span>}
                                  {r.needsVerification && <span className="px-1 rounded pv-badge-warning">待核实</span>}
                                  {r.duplicateMatchId && <span className="px-1 rounded pv-badge-neutral">已存在</span>}
                                </td>
                                <td className="py-1.5 px-2.5">
                                  {r.imageFound ? (
                                    <span className="text-[var(--ok-ink)]">✓ {r.imageRef}</span>
                                  ) : r.imageRef ? (
                                    <span className="text-[var(--warn-ink)]">未找到图</span>
                                  ) : (
                                    <span className="text-[var(--ink-muted)]">-</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: CATEGORIES */}
          {tab === 'categories' && (
            <div className="pv-card p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">分类树与默认规格参数模板</h3>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                  为每个分类配置是否默认需要官方数据手册（例如机械紧固件设为否），以及新建元件时的一键参数模板。
                </p>
              </div>

              <form onSubmit={handleAddCategory} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-3.5 rounded-lg bg-[var(--bg-subtle)]">
                <input
                  type="text"
                  required
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="新分类名称"
                  className="pv-input px-3 py-1.5 text-sm"
                />
                <select value={catParent} onChange={(e) => setCatParent(e.target.value)} className="pv-input px-3 py-1.5 text-sm">
                  <option value="">作为一级主分类</option>
                  {categories
                    .filter((c) => !c.parentId)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        归属于：{c.name}
                      </option>
                    ))}
                </select>
                <input
                  type="text"
                  value={catTemplates}
                  onChange={(e) => setCatTemplates(e.target.value)}
                  placeholder="推荐规格参数模板（逗号分隔，如：耐压, 容值, 精度）"
                  className="pv-input sm:col-span-2 px-3 py-1.5 text-xs"
                />
                <div className="sm:col-span-2 flex items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)]">
                    <input
                      type="checkbox"
                      checked={catNeedsDs}
                      onChange={(e) => setCatNeedsDs(e.target.checked)}
                      className="rounded accent-[var(--accent)]"
                    />
                    该分类下的元件默认需要收集官方数据手册
                  </label>
                  <button type="submit" className="pv-btn-primary px-4 py-1.5 text-xs">
                    添加分类
                  </button>
                </div>
              </form>

              <div className="divide-y divide-[var(--border-color)] border border-[var(--border-color)] rounded-lg overflow-hidden">
                {categories.map((c) => (
                  <div key={c.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs bg-[var(--bg-surface)]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`font-medium ${c.parentId ? 'pl-4 text-[var(--ink-secondary)]' : 'text-[var(--ink-primary)]'}`}>
                          {c.parentId ? `└ ${c.name}` : c.name}
                        </span>
                        <span className="font-mono-tech text-[11px] text-[var(--ink-muted)]">({c.componentCount ?? 0})</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-muted)]">
                          {c.defaultNeedsDatasheet ? '需手册' : '免手册'}
                        </span>
                      </div>
                      {c.specTemplate.length > 0 && (
                        <div className="text-[11px] text-[var(--ink-muted)] mt-0.5 pl-0">
                          参数模板：{c.specTemplate.join(' / ')}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm(`删除分类「${c.name}」？（其下元件不会删除，仅变为未分类）`)) return;
                        await api.deleteCategory(c.id);
                        onDataChanged();
                      }}
                      className="p-1.5 rounded text-[var(--ink-muted)] hover:text-[var(--danger-ink)]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 4: OFFICIAL DOMAINS */}
          {tab === 'domains' && (
            <div className="pv-card p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">官方原厂与可信分销商域名表</h3>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                  数据手册通过 URL 入库或登记官方来源链接时，系统自动匹配该表（含子域名）并标注「原厂官网」或「可信分销商」信任徽章；未登记的域名仍可入库，但会标为「待确认来源」。
                </p>
              </div>

              <form onSubmit={handleAddDomain} className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  required
                  value={domDomain}
                  onChange={(e) => setDomDomain(e.target.value)}
                  placeholder="主域名（如：ti.com、wch.cn）"
                  className="pv-input px-3 py-1.5 text-xs font-mono-tech w-48"
                />
                <input
                  type="text"
                  required
                  value={domLabel}
                  onChange={(e) => setDomLabel(e.target.value)}
                  placeholder="厂商/平台名称（如：沁恒微电子）"
                  className="pv-input flex-1 min-w-[160px] px-3 py-1.5 text-xs"
                />
                <select
                  value={domTier}
                  onChange={(e) => setDomTier(e.target.value as 'official' | 'distributor')}
                  className="pv-input px-2.5 py-1.5 text-xs"
                >
                  <option value="official">原厂官网</option>
                  <option value="distributor">可信分销商</option>
                </select>
                <button type="submit" className="pv-btn-primary px-3.5 py-1.5 text-xs">
                  添加域名
                </button>
              </form>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[460px] overflow-y-auto">
                {domains.map((d) => (
                  <div
                    key={d.id}
                    className="px-3 py-2 rounded-md border border-[var(--border-color)] flex items-center justify-between gap-2 text-xs bg-[var(--bg-surface)]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <ShieldCheck className={`w-3.5 h-3.5 shrink-0 ${d.tier === 'official' ? 'text-[var(--text)]' : 'text-[var(--text-muted)]'}`} />
                        <span className="font-mono-tech font-medium text-[var(--text)] truncate">{d.domain}</span>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] truncate pl-5">{d.label}</div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteDomain(d.id);
                        await loadDomains();
                      }}
                      className="p-1 text-[var(--ink-muted)] hover:text-[var(--danger-ink)] shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 5: ACCOUNTS & INVITE CODES (ADMIN ONLY) */}
          {tab === 'accounts' && isAdmin && (
            <>
              <div className="px-4 py-3 rounded-lg bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)] text-xs flex items-start gap-2">
                <Shield className="w-4 h-4 shrink-0 mt-0.5 text-[var(--text)]" />
                <div>
                  <div className="font-semibold text-[var(--text)]">多账号严格数据隔离</div>
                  <div className="mt-0.5">
                    管理员仅负责开设/管理账号与注册邀请码。每个账号的元件库存、分类、官方域名、数据手册、操作日志及 MCP 密钥均严格按账号隔离，管理员在工作台也只能查看自己账号下的数据。
                  </div>
                </div>
              </div>

              {accountErr && (
                <div className="text-xs px-3.5 py-2.5 rounded-md bg-[var(--danger-bg)] text-[var(--danger-ink)]">
                  {accountErr}
                </div>
              )}
              {accountMsg && (
                <div className="text-xs px-3.5 py-2.5 rounded-md bg-[var(--ok-bg)] text-[var(--ok-ink)]">
                  {accountMsg}
                </div>
              )}

              <div className="pv-card p-5 space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text)] flex items-center gap-1.5">
                    <UserPlus className="w-4 h-4 text-[var(--text-muted)]" /> 账号管理 (<span className="pv-tabular">{users.length}</span>)
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                    直接为成员开设新账号，或管理现有账号的角色、启用状态与密码重置。禁用账号会立即使该账号的网页会话与全部 MCP 密钥失效。
                  </p>
                </div>

                <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 p-3.5 rounded-lg bg-[var(--bg-subtle)]">
                  <input
                    type="text"
                    required
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    placeholder="用户名（如 zhangsan）"
                    className="pv-input px-3 py-1.5 text-xs font-mono-tech"
                  />
                  <input
                    type="text"
                    value={newDisplayName}
                    onChange={(e) => setNewDisplayName(e.target.value)}
                    placeholder="显示名称（选填）"
                    className="pv-input px-3 py-1.5 text-xs"
                  />
                  <input
                    type="password"
                    required
                    value={newUserPass}
                    onChange={(e) => setNewUserPass(e.target.value)}
                    placeholder="初始密码（至少 6 位）"
                    className="pv-input px-3 py-1.5 text-xs"
                  />
                  <select
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value as UserRole)}
                    className="pv-input px-2.5 py-1.5 text-xs"
                  >
                    <option value="user">普通用户</option>
                    <option value="admin">管理员</option>
                  </select>
                  <button
                    type="submit"
                    disabled={creatingUser}
                    className="pv-btn-primary px-3 py-1.5 text-xs flex items-center justify-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> {creatingUser ? '创建中...' : '创建账号'}
                  </button>
                </form>

                <div className="divide-y divide-[var(--border-color)] border border-[var(--border-color)] rounded-lg overflow-hidden">
                  {users.map((u) => {
                    const isSelf = u.id === actor?.userId;
                    const isDisabled = Boolean(u.disabledAt);
                    return (
                      <div key={u.id} className="px-4 py-3 bg-[var(--bg-surface)] space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-medium text-sm text-[var(--ink-primary)]">{u.displayName}</span>
                              <span className="font-mono-tech text-xs text-[var(--ink-secondary)]">@{u.username}</span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[11px] pv-badge-neutral ${
                                  u.role === 'admin' ? 'text-[var(--text)] font-medium' : ''
                                }`}
                              >
                                {u.role === 'admin' ? '管理员' : '普通用户'}
                              </span>
                              {isSelf && (
                                <span className="px-1.5 py-0.5 rounded text-[11px] pv-badge-neutral text-[var(--text)]">
                                  当前登录
                                </span>
                              )}
                              {isDisabled && (
                                <span className="px-1.5 py-0.5 rounded text-[11px] bg-[var(--danger-bg)] text-[var(--danger-ink)]">
                                  已禁用
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">
                              创建于 {formatDateTime(u.createdAt)}
                              {u.disabledAt ? ` · 禁用于 ${formatDateTime(u.disabledAt)}` : ''}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {!isSelf && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setResetTargetId(resetTargetId === u.id ? null : u.id);
                                    setResetPasswordVal('');
                                  }}
                                  className="pv-btn-ghost px-2.5 py-1 text-xs"
                                >
                                  重置密码
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleToggleUserRole(u)}
                                  className="pv-btn-ghost px-2.5 py-1 text-xs"
                                >
                                  {u.role === 'admin' ? '降为普通用户' : '设为管理员'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleToggleUserDisabled(u)}
                                  className={`pv-btn-ghost px-2.5 py-1 text-xs flex items-center gap-1 ${
                                    isDisabled ? 'text-[var(--ok-ink)]' : 'text-[var(--warn-ink)]'
                                  }`}
                                >
                                  {isDisabled ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Ban className="w-3.5 h-3.5" />}
                                  {isDisabled ? '启用' : '禁用'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteUser(u)}
                                  className="pv-btn-ghost px-2 py-1 text-xs text-[var(--danger-ink)] flex items-center gap-1"
                                  title="彻底删除账号及其全部数据"
                                >
                                  <Trash2 className="w-3.5 h-3.5" /> 删除
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {resetTargetId === u.id && (
                          <form
                            onSubmit={(e) => handleResetUserPassword(e, u)}
                            className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-color)]"
                          >
                            <input
                              type="password"
                              required
                              autoFocus
                              value={resetPasswordVal}
                              onChange={(e) => setResetPasswordVal(e.target.value)}
                              placeholder={`为 @${u.username} 设置新密码（至少 6 位）`}
                              className="pv-input flex-1 min-w-[200px] px-3 py-1.5 text-xs"
                            />
                            <button
                              type="submit"
                              disabled={resettingPassword}
                              className="pv-btn-primary px-3 py-1.5 text-xs"
                            >
                              {resettingPassword ? '重置中...' : '确认重置'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setResetTargetId(null);
                                setResetPasswordVal('');
                              }}
                              className="pv-btn-ghost px-2.5 py-1.5 text-xs"
                            >
                              取消
                            </button>
                          </form>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="pv-card p-5 space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text)] flex items-center gap-1.5">
                    <Ticket className="w-4 h-4 text-[var(--text-muted)]" /> 注册邀请码
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                    生成单次或多次使用的注册邀请码发给成员，成员可在登录页切换到「邀请码注册」自助开通独立账号。
                  </p>
                </div>

                <form onSubmit={handleCreateInvite} className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={inviteNote}
                    onChange={(e) => setInviteNote(e.target.value)}
                    placeholder="备注（如：发给硬件组新同学）"
                    className="pv-input flex-1 min-w-[180px] px-3 py-1.5 text-xs"
                  />
                  <div className="flex items-center gap-1.5 text-xs text-[var(--ink-secondary)]">
                    <span>可用次数</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={inviteMaxUses}
                      onChange={(e) => setInviteMaxUses(Number(e.target.value))}
                      className="pv-input w-20 px-2.5 py-1.5 text-xs font-mono-tech"
                    />
                  </div>
                  <select
                    value={inviteExpireDays}
                    onChange={(e) => setInviteExpireDays(e.target.value)}
                    className="pv-input px-2.5 py-1.5 text-xs"
                  >
                    <option value="1">1 天后过期</option>
                    <option value="7">7 天后过期</option>
                    <option value="30">30 天后过期</option>
                    <option value="never">永不过期</option>
                  </select>
                  <button type="submit" className="pv-btn-primary px-3.5 py-1.5 text-xs flex items-center gap-1">
                    <Plus className="w-3.5 h-3.5" /> 生成邀请码
                  </button>
                </form>

                {newlyCreatedInvite && (
                  <div className="p-3.5 rounded-lg bg-[var(--ok-bg)] text-[var(--ok-ink)] space-y-2">
                    <div className="text-xs font-semibold">新邀请码已生成（仅完整展示这一次，请立刻复制发送）：</div>
                    <div className="flex items-center gap-2">
                      <code className="font-mono-tech text-xs px-2.5 py-1.5 rounded bg-[var(--bg-surface)] text-[var(--ink-primary)] flex-1 break-all border border-[var(--border-color)]">
                        {newlyCreatedInvite}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyText('new-invite', newlyCreatedInvite)}
                        className="pv-btn-primary px-3 py-1.5 text-xs flex items-center gap-1 shrink-0"
                      >
                        {copiedId === 'new-invite' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedId === 'new-invite' ? '已复制' : '复制邀请码'}
                      </button>
                    </div>
                  </div>
                )}

                <div className="divide-y divide-[var(--border-color)] border border-[var(--border-color)] rounded-lg overflow-hidden">
                  {invites.length === 0 ? (
                    <div className="p-4 text-xs text-center text-[var(--ink-muted)]">尚未生成注册邀请码</div>
                  ) : (
                    invites.map((inv) => {
                      const expired = Boolean(inv.expiresAt && new Date(inv.expiresAt).getTime() <= Date.now());
                      const exhausted = inv.usedCount >= inv.maxUses;
                      const active = !inv.revokedAt && !expired && !exhausted;
                      return (
                        <div key={inv.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs bg-[var(--bg-surface)]">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono-tech font-medium text-[var(--ink-primary)]">{inv.codePrefix}••••</span>
                              {inv.note && <span className="text-[var(--ink-secondary)]">{inv.note}</span>}
                              <span className="font-mono-tech px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                                已用 {inv.usedCount} / {inv.maxUses}
                              </span>
                              {inv.revokedAt ? (
                                <span className="px-1.5 py-0.5 rounded bg-[var(--danger-bg)] text-[var(--danger-ink)]">已吊销</span>
                              ) : exhausted ? (
                                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-muted)]">已用完</span>
                              ) : expired ? (
                                <span className="px-1.5 py-0.5 rounded bg-[var(--warn-bg)] text-[var(--warn-ink)]">已过期</span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded bg-[var(--ok-bg)] text-[var(--ok-ink)]">可用</span>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">
                              创建于 {formatDateTime(inv.createdAt)} · 有效期：{inv.expiresAt ? formatDateTime(inv.expiresAt) : '永不过期'}
                            </div>
                          </div>
                          {active && (
                            <button
                              type="button"
                              onClick={() => handleRevokeInvite(inv)}
                              className="pv-btn-ghost px-2.5 py-1 text-xs text-[var(--danger-ink)]"
                            >
                              吊销
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </>
          )}

          {/* TAB 6: PASSWORD SECURITY */}
          {tab === 'security' && (
            <div className="pv-card p-5 max-w-md space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                  修改登录密码{actor ? `（@${actor.username}）` : ''}
                </h3>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                  修改密码后，本账号在其他设备的网页登录会话会立即退出，但已签发的智能体 API Token 不受影响。
                </p>
              </div>
              <form onSubmit={handleChangePassword} className="space-y-3">
                <div>
                  <label className="block text-xs text-[var(--ink-secondary)] mb-1">当前密码</label>
                  <input
                    type="password"
                    required
                    value={curPass}
                    onChange={(e) => setCurPass(e.target.value)}
                    className="pv-input w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--ink-secondary)] mb-1">新密码（至少 6 位）</label>
                  <input
                    type="password"
                    required
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    className="pv-input w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--ink-secondary)] mb-1">确认新密码</label>
                  <input
                    type="password"
                    required
                    value={confirmPass}
                    onChange={(e) => setConfirmPass(e.target.value)}
                    className="pv-input w-full px-3 py-2 text-sm"
                  />
                </div>
                {passErr && <div className="text-xs px-3 py-2 rounded bg-[var(--danger-bg)] text-[var(--danger-ink)]">{passErr}</div>}
                {passMsg && <div className="text-xs px-3 py-2 rounded bg-[var(--ok-bg)] text-[var(--ok-ink)]">{passMsg}</div>}
                <button type="submit" className="pv-btn-primary px-4 py-2 text-sm">
                  更新密码
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
