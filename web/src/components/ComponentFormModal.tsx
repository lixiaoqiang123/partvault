import React, { useMemo, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import type { Category, ComponentItem } from '@partvault/shared';
import { api, formatStockDisplay } from '../api/client';

interface ComponentFormModalProps {
  categories: Category[];
  initial?: ComponentItem | null;
  defaultCategoryId?: string | null;
  onClose: () => void;
  onSaved: (item: ComponentItem) => void;
}

export const ComponentFormModal: React.FC<ComponentFormModalProps> = ({
  categories,
  initial,
  defaultCategoryId,
  onClose,
  onSaved,
}) => {
  const isEdit = Boolean(initial);
  const [name, setName] = useState(initial?.name ?? '');
  const [partNumber, setPartNumber] = useState(initial?.partNumber ?? '');
  const [manufacturer, setManufacturer] = useState(initial?.manufacturer ?? '');
  const [marking, setMarking] = useState(initial?.marking ?? '');
  const [categoryId, setCategoryId] = useState<string>(initial?.categoryId ?? defaultCategoryId ?? '');
  const [packageType, setPackageType] = useState(initial?.packageType ?? '');
  const [quantity, setQuantity] = useState<string>(
    initial ? (initial.quantity === null ? '' : String(initial.quantity)) : '1',
  );
  const [quantityUnit, setQuantityUnit] = useState(initial?.quantityUnit ?? '个');
  const [stockNote, setStockNote] = useState(initial?.stockNote ?? '');
  const [minStock, setMinStock] = useState<string>(
    initial?.minStock !== null && initial?.minStock !== undefined ? String(initial.minStock) : '',
  );
  const [location, setLocation] = useState(initial?.location ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [remark, setRemark] = useState(initial?.remark ?? '');
  const [tagsText, setTagsText] = useState((initial?.tags ?? []).join(', '));
  const [needsDatasheet, setNeedsDatasheet] = useState<boolean>(() => {
    if (initial) return initial.needsDatasheet;
    if (defaultCategoryId) {
      const cat = categories.find((c) => c.id === defaultCategoryId);
      if (cat) return cat.defaultNeedsDatasheet;
    }
    return true;
  });
  const [needsVerification, setNeedsVerification] = useState<boolean>(initial?.needsVerification ?? false);

  const [specPairs, setSpecPairs] = useState<Array<{ key: string; value: string }>>(() => {
    const entries = Object.entries(initial?.specs ?? {});
    return entries.length > 0 ? entries.map(([key, value]) => ({ key, value })) : [];
  });

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const selectedCategory = useMemo(() => categories.find((c) => c.id === categoryId) ?? null, [categories, categoryId]);

  const sortedCategories = useMemo(() => {
    const roots = categories.filter((c) => !c.parentId);
    const out: Array<{ cat: Category; depth: number }> = [];
    for (const r of roots) {
      out.push({ cat: r, depth: 0 });
      for (const child of categories.filter((c) => c.parentId === r.id)) {
        out.push({ cat: child, depth: 1 });
      }
    }
    const seen = new Set(out.map((x) => x.cat.id));
    for (const rest of categories) {
      if (!seen.has(rest.id)) out.push({ cat: rest, depth: 0 });
    }
    return out;
  }, [categories]);

  function handleCategoryChange(nextId: string) {
    setCategoryId(nextId);
    if (!isEdit) {
      const cat = categories.find((c) => c.id === nextId);
      if (cat) {
        setNeedsDatasheet(cat.defaultNeedsDatasheet);
      }
    }
  }

  function addSpecKey(key = '') {
    if (key && specPairs.some((p) => p.key === key)) return;
    setSpecPairs((prev) => [...prev, { key, value: '' }]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!name.trim() || !partNumber.trim()) {
      setError('元件名称和型号/规格为必填项');
      return;
    }

    const specs: Record<string, string> = {};
    for (const p of specPairs) {
      if (p.key.trim() && p.value.trim()) {
        specs[p.key.trim()] = p.value.trim();
      }
    }
    const tags = tagsText
      .split(/[,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    const basePayload = {
      name: name.trim(),
      partNumber: partNumber.trim(),
      manufacturer: manufacturer.trim(),
      marking: marking.trim(),
      categoryId: categoryId || null,
      packageType: packageType.trim(),
      description: description.trim(),
      specs,
      tags,
      minStock: minStock.trim() === '' ? null : Number(minStock),
      location: location.trim(),
      remark: remark.trim(),
      needsDatasheet,
      needsVerification,
    };

    const createPayload = {
      ...basePayload,
      quantity: quantity.trim() === '' ? null : Number(quantity),
      quantityUnit: quantityUnit.trim() || '个',
      stockNote: stockNote.trim(),
    };

    setSaving(true);
    try {
      const saved = isEdit && initial
        ? await api.updateComponent(initial.id, basePayload)
        : await api.createComponent(createPayload);
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-[var(--overlay-scrim)] flex items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div
        className="pv-card w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[var(--border-color)] flex items-center justify-between shrink-0">
          <h3 className="text-base font-semibold text-[var(--ink-primary)]">
            {isEdit ? '编辑元件信息' : '新增元件'}
          </h3>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--ink-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">元件类型/名称 *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如：LDO 稳压芯片、贴片电容、压缩弹簧"
                className="pv-input w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">型号 / 核心规格 *</label>
              <input
                type="text"
                required
                value={partNumber}
                onChange={(e) => setPartNumber(e.target.value)}
                placeholder="如：XC6206P332MR 或 100nF X7R 50V"
                className="pv-input w-full px-3 py-2 text-sm font-mono-tech"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">分类</label>
              <select
                value={categoryId}
                onChange={(e) => handleCategoryChange(e.target.value)}
                className="pv-input w-full px-3 py-2 text-sm"
              >
                <option value="">未分类</option>
                {sortedCategories.map(({ cat, depth }) => (
                  <option key={cat.id} value={cat.id}>
                    {depth > 0 ? `└ ${cat.name}` : cat.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">封装 / 尺寸形态</label>
              <input
                type="text"
                value={packageType}
                onChange={(e) => setPackageType(e.target.value)}
                placeholder="如：SOT-23、0603、QFN-48、TO-92 直插"
                className="pv-input w-full px-3 py-2 text-sm font-mono-tech"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">制造商 / 原厂</label>
              <input
                type="text"
                value={manufacturer}
                onChange={(e) => setManufacturer(e.target.value)}
                placeholder="如：STMicroelectronics、TI、WCH、乐鑫"
                className="pv-input w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">表面丝印（Marking）</label>
              <input
                type="text"
                value={marking}
                onChange={(e) => setMarking(e.target.value)}
                placeholder="如：A19T、1AM、C55、B3A（可直接按丝印搜索）"
                className="pv-input w-full px-3 py-2 text-sm font-mono-tech"
              />
            </div>
          </div>

          {/* Stock & Location */}
          <div className="p-3.5 rounded-lg bg-[var(--bg-subtle)] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--ink-secondary)]">库存与存放位置</span>
              {isEdit && initial && (
                <span className="text-[11px] text-[var(--ink-muted)]">
                  当前库存：<strong className="font-mono-tech text-[var(--ink-primary)]">{formatStockDisplay(initial)}</strong>（如需增减请用「调库存」以记入流水）
                </span>
              )}
            </div>
            {isEdit ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-[var(--ink-muted)] mb-1">低库存预警线</label>
                  <input
                    type="number"
                    min={0}
                    value={minStock}
                    onChange={(e) => setMinStock(e.target.value)}
                    placeholder="不预警留空"
                    className="pv-input w-full px-2.5 py-1.5 text-sm font-mono-tech"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--ink-muted)] mb-1">存放库位</label>
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="如：A-03、电解电容包"
                    className="pv-input w-full px-2.5 py-1.5 text-sm"
                  />
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] text-[var(--ink-muted)] mb-1">库存数量（留空可仅用说明）</label>
                    <input
                      type="number"
                      min={0}
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      placeholder="数量"
                      className="pv-input w-full px-2.5 py-1.5 text-sm font-mono-tech"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--ink-muted)] mb-1">单位</label>
                    <input
                      type="text"
                      value={quantityUnit}
                      onChange={(e) => setQuantityUnit(e.target.value)}
                      placeholder="个/条/套"
                      className="pv-input w-full px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--ink-muted)] mb-1">低库存预警线</label>
                    <input
                      type="number"
                      min={0}
                      value={minStock}
                      onChange={(e) => setMinStock(e.target.value)}
                      placeholder="不预警留空"
                      className="pv-input w-full px-2.5 py-1.5 text-sm font-mono-tech"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--ink-muted)] mb-1">存放库位</label>
                    <input
                      type="text"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      placeholder="如：A-03、电解电容包"
                      className="pv-input w-full px-2.5 py-1.5 text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--ink-muted)] mb-1">特殊数量说明（可选）</label>
                  <input
                    type="text"
                    value={stockNote}
                    onChange={(e) => setStockNote(e.target.value)}
                    placeholder="例如：齐全、每色10，共40"
                    className="pv-input w-full px-2.5 py-1.5 text-sm"
                  />
                </div>
              </>
            )}
          </div>

          {/* Flexible Specs */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-[var(--ink-secondary)]">结构化规格参数</label>
              <button
                type="button"
                onClick={() => addSpecKey('')}
                className="text-xs text-[var(--accent)] hover:underline flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> 添加参数项
              </button>
            </div>
            {selectedCategory && selectedCategory.specTemplate.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[var(--ink-muted)]">常用模板：</span>
                {selectedCategory.specTemplate.map((tpl) => {
                  const exists = specPairs.some((p) => p.key === tpl);
                  return (
                    <button
                      key={tpl}
                      type="button"
                      disabled={exists}
                      onClick={() => addSpecKey(tpl)}
                      className={`text-[11px] px-2 py-0.5 rounded border transition-colors ${
                        exists
                          ? 'border-[var(--border-color)] text-[var(--ink-muted)] opacity-50'
                          : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                      }`}
                    >
                      + {tpl}
                    </button>
                  );
                })}
              </div>
            )}
            {specPairs.length > 0 && (
              <div className="space-y-2">
                {specPairs.map((pair, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={pair.key}
                      onChange={(e) =>
                        setSpecPairs((prev) => prev.map((p, i) => (i === idx ? { ...p, key: e.target.value } : p)))
                      }
                      placeholder="参数名（如 耐压）"
                      className="pv-input w-36 sm:w-44 px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      value={pair.value}
                      onChange={(e) =>
                        setSpecPairs((prev) => prev.map((p, i) => (i === idx ? { ...p, value: e.target.value } : p)))
                      }
                      placeholder="参数值（如 30V）"
                      className="pv-input flex-1 px-2.5 py-1.5 text-xs font-mono-tech"
                    />
                    <button
                      type="button"
                      onClick={() => setSpecPairs((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1.5 rounded text-[var(--ink-muted)] hover:text-[var(--danger-ink)] hover:bg-[var(--bg-hover)]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">标签（空格或逗号分隔）</label>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="如：3.3V, 常用, 贴片"
                className="pv-input w-full px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">备注</label>
              <input
                type="text"
                value={remark}
                onChange={(e) => setRemark(e.target.value)}
                placeholder="来源、注意事项或待核实说明"
                className="pv-input w-full px-3 py-1.5 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">功能简述</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简要描述用途、特点或引脚特性"
              className="pv-input w-full px-3 py-2 text-sm resize-y"
            />
          </div>

          <div className="flex flex-wrap items-center gap-5 pt-1">
            <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={needsDatasheet}
                onChange={(e) => setNeedsDatasheet(e.target.checked)}
                className="rounded accent-[var(--accent)]"
              />
              需要收集官方数据手册（未收集时在“缺手册”列表提醒）
            </label>
            <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={needsVerification}
                onChange={(e) => setNeedsVerification(e.target.checked)}
                className="rounded accent-[var(--accent)]"
              />
              标记为「待核实型号」
            </label>
          </div>

          {error && <div className="text-xs px-3 py-2 rounded bg-[var(--danger-bg)] text-[var(--danger-ink)]">{error}</div>}

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-color)]">
            <button type="button" onClick={onClose} className="pv-btn-ghost px-4 py-2 text-sm">
              取消
            </button>
            <button type="submit" disabled={saving} className="pv-btn-primary px-5 py-2 text-sm">
              {saving ? '保存中...' : isEdit ? '保存修改' : '创建元件'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
