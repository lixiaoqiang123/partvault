import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  FolderTree,
  Globe,
  KeyRound,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type {
  ApiToken,
  Category,
  ExcelImportPreview,
  OfficialDomain,
  TokenPermission,
} from '@partvault/shared';
import { api, formatDateTime } from '../api/client';

type SettingsTab = 'agents' | 'excel' | 'categories' | 'domains' | 'security';

interface SettingsPageProps {
  categories: Category[];
  onDataChanged: () => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ categories, onDataChanged }) => {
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

  const loadTokens = useCallback(async () => {
    const res = await api.listTokens();
    setTokens(res.items);
  }, []);

  const loadDomains = useCallback(async () => {
    const res = await api.listDomains();
    setDomains(res.items);
  }, []);

  useEffect(() => {
    loadTokens();
    loadDomains();
    api.getSkillDoc().then((r) => setSkillContent(r.content)).catch(() => {});
  }, [loadTokens, loadDomains]);

  function copyText(key: string, text: string) {
    navigator.clipboard.writeText(text).then(() => {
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
      setPassMsg('主密码已更新，其他设备的旧登录会话已自动失效。');
    } catch (err) {
      setPassErr(err instanceof Error ? err.message : '修改密码失败');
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
    { id: 'security', label: '主密码安全', icon: <KeyRound className="w-4 h-4" /> },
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
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">现有元器件库存 Excel（含照片大图）一键迁移</h3>
                <p className="text-xs text-[var(--ink-muted)] mt-1 leading-relaxed">
                  专为你的双表结构（<code className="font-mono-tech">元器件库</code> + <code className="font-mono-tech">照片大图</code> 超链接锚点）设计：自动解析型号、封装、丝印、待确认标记、带单位或特殊数量（如 <code className="font-mono-tech">5条</code> / <code className="font-mono-tech">齐全</code> / <code className="font-mono-tech">每色10，共40</code>），并自动提取全部内嵌大图去重入库。
                </p>
              </div>

              <label className="flex flex-col items-center justify-center border border-dashed border-[var(--border-strong)] rounded-lg py-7 px-4 cursor-pointer hover:border-[var(--accent)] hover:bg-[var(--bg-subtle)] transition-colors">
                <FileSpreadsheet className="w-7 h-7 text-[var(--accent)] mb-2" />
                <span className="text-sm font-medium text-[var(--ink-primary)]">
                  {excelFile ? excelFile.name : '点击选择 .xlsx 元器件库存表'}
                </span>
                <span className="text-xs text-[var(--ink-muted)] mt-1">先解析预览每一行与关联照片数量，确认无误后再写入数据库</span>
                <input
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={(e) => handleExcelSelected(e.target.files?.[0] ?? null)}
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
                          <th className="py-2 px-2.5">自动分类</th>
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
                                {r.partNumber} {r.packageType ? `· ${r.packageType}` : ''}
                              </div>
                            </td>
                            <td className="py-1.5 px-2.5 text-[var(--ink-secondary)]">{r.categoryName}</td>
                            <td className="py-1.5 px-2.5 font-mono-tech">
                              {r.stockNote
                                ? r.quantity !== null
                                  ? `${r.quantity}${r.quantityUnit} (${r.stockNote})`
                                  : r.stockNote
                                : `${r.quantity ?? 0} ${r.quantityUnit}`}
                            </td>
                            <td className="py-1.5 px-2.5 space-x-1">
                              {r.marking && <span className="font-mono-tech px-1 rounded bg-[var(--accent-soft)] text-[var(--accent-ink)]">{r.marking}</span>}
                              {r.needsVerification && <span className="px-1 rounded bg-[var(--warn-bg)] text-[var(--warn-ink)]">待核实</span>}
                              {r.duplicateMatchId && <span className="px-1 rounded bg-[var(--bg-subtle)] text-[var(--ink-muted)]">已存在</span>}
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
                        <ShieldCheck className={`w-3.5 h-3.5 shrink-0 ${d.tier === 'official' ? 'text-[var(--ok-ink)]' : 'text-[var(--accent)]'}`} />
                        <span className="font-mono-tech font-medium text-[var(--ink-primary)] truncate">{d.domain}</span>
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)] truncate pl-5">{d.label}</div>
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

          {/* TAB 5: PASSWORD SECURITY */}
          {tab === 'security' && (
            <div className="pv-card p-5 max-w-md space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">修改管理员登录主密码</h3>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                  修改主密码后，其他设备的网页登录会话会立即退出，但已签发的智能体 API Token 不受影响。
                </p>
              </div>
              <form onSubmit={handleChangePassword} className="space-y-3">
                <div>
                  <label className="block text-xs text-[var(--ink-secondary)] mb-1">当前主密码</label>
                  <input
                    type="password"
                    required
                    value={curPass}
                    onChange={(e) => setCurPass(e.target.value)}
                    className="pv-input w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--ink-secondary)] mb-1">新主密码（至少 6 位）</label>
                  <input
                    type="password"
                    required
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    className="pv-input w-full px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--ink-secondary)] mb-1">确认新主密码</label>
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
                  更新主密码
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
