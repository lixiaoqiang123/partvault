import React, { useState } from 'react';
import { Minus, Plus, SlidersHorizontal, X } from 'lucide-react';
import type { ComponentItem } from '@partvault/shared';
import { api, formatStockDisplay } from '../api/client';

interface StockAdjustModalProps {
  component: ComponentItem;
  onClose: () => void;
  onUpdated: (updated: ComponentItem) => void;
}

export const StockAdjustModal: React.FC<StockAdjustModalProps> = ({ component, onClose, onUpdated }) => {
  const [changeType, setChangeType] = useState<'in' | 'out' | 'set'>('out');
  const [amount, setAmount] = useState<string>(component.quantity === null ? '' : '1');
  const [quantityUnit, setQuantityUnit] = useState(component.quantityUnit || '个');
  const [stockNote, setStockNote] = useState(component.stockNote || '');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const parsedAmount = amount.trim() === '' ? null : Number(amount);
      if (changeType !== 'set' && (parsedAmount === null || !Number.isInteger(parsedAmount) || parsedAmount <= 0)) {
        setError('请输入大于 0 的整数数量');
        setSaving(false);
        return;
      }
      if (changeType === 'set' && parsedAmount !== null && (!Number.isInteger(parsedAmount) || parsedAmount < 0)) {
        setError('库存数量不能为负数');
        setSaving(false);
        return;
      }
      const updated = await api.adjustStock(component.id, {
        changeType,
        amount: parsedAmount,
        quantityUnit: changeType === 'set' ? quantityUnit : undefined,
        stockNote: changeType === 'set' ? stockNote : undefined,
        reason,
      });
      onUpdated(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '库存调整失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="pv-card w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 mb-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">调整库存</h3>
            <p className="text-xs text-[var(--ink-muted)] truncate mt-0.5">
              {component.name} · <span className="font-mono-tech">{component.partNumber}</span>
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--ink-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mb-4 px-3 py-2 rounded-lg bg-[var(--bg-subtle)] flex items-center justify-between text-xs">
          <span className="text-[var(--ink-secondary)]">当前库存</span>
          <span className="font-mono-tech text-sm font-semibold text-[var(--ink-primary)]">
            {formatStockDisplay(component)}
          </span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => {
                setChangeType('out');
                setAmount('1');
              }}
              className={`py-2 px-2 rounded-md text-xs font-medium border flex items-center justify-center gap-1.5 ${
                changeType === 'out'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <Minus className="w-3.5 h-3.5" /> 领用出库
            </button>
            <button
              type="button"
              onClick={() => {
                setChangeType('in');
                setAmount('10');
              }}
              className={`py-2 px-2 rounded-md text-xs font-medium border flex items-center justify-center gap-1.5 ${
                changeType === 'in'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <Plus className="w-3.5 h-3.5" /> 补充入库
            </button>
            <button
              type="button"
              onClick={() => {
                setChangeType('set');
                setAmount(component.quantity !== null ? String(component.quantity) : '');
              }}
              className={`py-2 px-2 rounded-md text-xs font-medium border flex items-center justify-center gap-1.5 ${
                changeType === 'set'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" /> 盘点设为
            </button>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">
              {changeType === 'in' ? '入库数量' : changeType === 'out' ? '出库数量' : '盘点后数量（留空可仅用下方文字说明，如“齐全”）'}
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={changeType === 'set' ? 0 : 1}
                step={1}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={changeType === 'set' ? '整数或留空' : '请输入数量'}
                className="pv-input flex-1 px-3 py-2 text-sm font-mono-tech"
                autoFocus
              />
              {changeType !== 'set' && (
                <div className="flex items-center gap-1">
                  {[1, 5, 10, 50].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setAmount(String(n))}
                      className="pv-btn-ghost px-2 py-2 text-xs font-mono-tech"
                    >
                      {n}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {changeType === 'set' && (
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">单位</label>
                <input
                  type="text"
                  value={quantityUnit}
                  onChange={(e) => setQuantityUnit(e.target.value)}
                  placeholder="个/条/套"
                  className="pv-input w-full px-2.5 py-1.5 text-sm"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">特殊数量说明</label>
                <input
                  type="text"
                  value={stockNote}
                  onChange={(e) => setStockNote(e.target.value)}
                  placeholder="如：齐全、每色10，共40"
                  className="pv-input w-full px-2.5 py-1.5 text-sm"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-[var(--ink-secondary)] mb-1">变动原因（可选）</label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="例如：焊接电源板领用、淘宝补货入库"
              className="pv-input w-full px-3 py-2 text-sm"
            />
          </div>

          {error && <div className="text-xs px-3 py-2 rounded bg-[var(--danger-bg)] text-[var(--danger-ink)]">{error}</div>}

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="pv-btn-ghost px-4 py-2 text-sm">
              取消
            </button>
            <button type="submit" disabled={saving} className="pv-btn-primary px-4 py-2 text-sm">
              {saving ? '保存中...' : '确认调整'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
