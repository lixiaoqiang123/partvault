import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  Bookmark,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FilePlus2,
  ListTree,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  DOC_TYPE_LABELS,
  NOTE_COLORS,
  SOURCE_TIER_LABELS,
  type Datasheet,
  type DatasheetNote,
  type NoteColor,
} from '@partvault/shared';
import { api, formatBytes } from '../api/client';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface OutlineItem {
  title: string;
  pageNumber: number | null;
  children: OutlineItem[];
}

interface SearchHit {
  page: number;
  count: number;
}

interface DatasheetReaderProps {
  datasheets: Datasheet[];
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onOpenUpload: () => void;
  onDatasheetsChanged: () => void;
}

const COLOR_STYLES: Record<NoteColor, string> = {
  blue: 'border-l-blue-500 bg-blue-500/8',
  amber: 'border-l-amber-500 bg-amber-500/10',
  emerald: 'border-l-emerald-500 bg-emerald-500/10',
  rose: 'border-l-rose-500 bg-rose-500/10',
  slate: 'border-l-slate-400 bg-slate-500/8',
};

const COLOR_DOTS: Record<NoteColor, string> = {
  blue: 'bg-blue-500',
  amber: 'bg-amber-500',
  emerald: 'bg-emerald-500',
  rose: 'bg-rose-500',
  slate: 'bg-slate-400',
};

export const DatasheetReader: React.FC<DatasheetReaderProps> = ({
  datasheets,
  fullscreen,
  onToggleFullscreen,
  onOpenUpload,
  onDatasheetsChanged,
}) => {
  const [activeId, setActiveId] = useState<string>(() => datasheets[0]?.id ?? '');
  const activeDs = datasheets.find((d) => d.id === activeId) ?? datasheets[0] ?? null;

  useEffect(() => {
    if (datasheets.length > 0 && !datasheets.some((d) => d.id === activeId)) {
      setActiveId(datasheets[0].id);
    }
  }, [datasheets, activeId]);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [manualScale, setManualScale] = useState<number>(1.15);
  const [renderedScale, setRenderedScale] = useState<number>(1.15);
  const [fitWidth, setFitWidth] = useState<boolean>(true);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState('');

  // Outline TOC
  const [showOutline, setShowOutline] = useState(false);
  const [outline, setOutline] = useState<OutlineItem[]>([]);

  // In-page search (input state decoupled from committed highlight query to avoid redrawing PDF per keystroke)
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeSearchQuery, setActiveSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [hitIdx, setHitIdx] = useState(0);
  const pageTextCacheRef = useRef<Map<number, string>>(new Map());
  const searchSeqRef = useRef(0);

  // Bookmarks & Notes
  const [showNotes, setShowNotes] = useState(true);
  const [notes, setNotes] = useState<DatasheetNote[]>([]);
  const [noteFormOpen, setNoteFormOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<DatasheetNote | null>(null);
  const [notePage, setNotePage] = useState<string>('');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteColor, setNoteColor] = useState<NoteColor>('blue');
  const [savingNote, setSavingNote] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const highlightCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const renderSeqRef = useRef(0);
  const lastStageWidthRef = useRef(0);
  const lastRenderedRef = useRef<{ page: pdfjsLib.PDFPageProxy; viewport: pdfjsLib.PageViewport; dpr: number } | null>(null);

  const loadNotes = useCallback(async (dsId: string) => {
    try {
      const res = await api.listDatasheetNotes(dsId);
      setNotes(res.items);
    } catch {
      setNotes([]);
    }
  }, []);

  // Load PDF document whenever active datasheet changes
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    // Invalidate any in-flight page render or full-document search from the previous datasheet
    renderSeqRef.current += 1;
    searchSeqRef.current += 1;
    lastRenderedRef.current = null;
    if (renderTaskRef.current) {
      try {
        renderTaskRef.current.cancel();
      } catch {
        // Ignore cancellation
      }
      renderTaskRef.current = null;
    }

    setPdfDoc(null);
    setNumPages(0);
    setPageNum(1);
    setPageInput('1');
    setOutline([]);
    setSearchHits([]);
    setHitIdx(0);
    setActiveSearchQuery('');
    setSearching(false);
    pageTextCacheRef.current.clear();
    setPdfError('');

    if (!activeDs) {
      setNotes([]);
      return;
    }

    loadNotes(activeDs.id);
    setLoadingPdf(true);

    const task = pdfjsLib.getDocument({
      url: api.datasheetFileUrl(activeDs.id),
      withCredentials: true,
    });

    task.promise
      .then(async (doc) => {
        if (cancelled) {
          doc.destroy().catch(() => {});
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setLoadingPdf(false);

        try {
          const rawOutline = await doc.getOutline();
          if (!cancelled && rawOutline && rawOutline.length > 0) {
            const resolved = await resolveOutlineItems(doc, rawOutline);
            if (!cancelled) setOutline(resolved);
          }
        } catch {
          // Some PDFs lack valid outline trees
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadingPdf(false);
          setPdfError(err instanceof Error ? err.message : 'PDF 加载失败');
        }
      });

    return () => {
      cancelled = true;
      task.destroy().catch(() => {});
      loadedDoc?.destroy().catch(() => {});
    };
  }, [activeDs?.id, loadNotes]);

  // Draw lightweight search highlights onto the overlay canvas without re-rendering PDF base layer
  const drawSearchHighlights = useCallback(
    async (queryText: string, expectedSeq?: number) => {
      const hlCanvas = highlightCanvasRef.current;
      const rendered = lastRenderedRef.current;
      if (!hlCanvas || !rendered) return;

      const { page, viewport, dpr } = rendered;
      hlCanvas.width = Math.floor(viewport.width * dpr);
      hlCanvas.height = Math.floor(viewport.height * dpr);
      hlCanvas.style.width = `${Math.floor(viewport.width)}px`;
      hlCanvas.style.height = `${Math.floor(viewport.height)}px`;

      const hlCtx = hlCanvas.getContext('2d');
      if (!hlCtx) return;
      hlCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      hlCtx.clearRect(0, 0, viewport.width, viewport.height);

      const q = queryText.trim().toLowerCase();
      if (!q) return;

      try {
        const textContent = await page.getTextContent();
        if (expectedSeq !== undefined && renderSeqRef.current !== expectedSeq) return;
        hlCtx.fillStyle = 'rgba(250, 204, 21, 0.42)';
        hlCtx.strokeStyle = 'rgba(202, 138, 4, 0.7)';
        hlCtx.lineWidth = 1;
        for (const item of textContent.items) {
          if (!('str' in item) || !item.str) continue;
          if (item.str.toLowerCase().includes(q)) {
            const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
            const fontHeight = Math.hypot(tx[2], tx[3]) || 12;
            const width = Math.max((item.width || 10) * viewport.scale, 12);
            const x = tx[4];
            const y = tx[5] - fontHeight;
            hlCtx.fillRect(x, y, width, fontHeight * 1.15);
            hlCtx.strokeRect(x, y, width, fontHeight * 1.15);
          }
        }
      } catch {
        // Highlight overlay failure should never break PDF viewing
      }
    },
    [],
  );

  const activeSearchQueryRef = useRef(activeSearchQuery);
  activeSearchQueryRef.current = activeSearchQuery;

  // Render active page base canvas (strictly sequenced to prevent concurrent canvas corruption)
  const renderCurrentPage = useCallback(async () => {
    if (!pdfDoc || !canvasRef.current || !stageRef.current) return;
    const mySeq = ++renderSeqRef.current;

    if (renderTaskRef.current) {
      try {
        renderTaskRef.current.cancel();
      } catch {
        // Ignore cancellation
      }
      renderTaskRef.current = null;
    }

    try {
      lastStageWidthRef.current = Math.round(stageRef.current.offsetWidth);
      const page = await pdfDoc.getPage(pageNum);
      if (renderSeqRef.current !== mySeq || !canvasRef.current || !stageRef.current) return;

      const unscaledViewport = page.getViewport({ scale: 1 });
      lastStageWidthRef.current = Math.round(stageRef.current.offsetWidth);
      const stageWidth = Math.max(stageRef.current.clientWidth - 36, 280);
      const effectiveScale = fitWidth ? Math.min(Math.max(stageWidth / unscaledViewport.width, 0.5), 2.5) : manualScale;
      setRenderedScale(Number(effectiveScale.toFixed(2)));

      const viewport = page.getViewport({ scale: effectiveScale });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const renderTask = page.render({ canvasContext: ctx, viewport });
      renderTaskRef.current = renderTask;
      await renderTask.promise;
      if (renderSeqRef.current !== mySeq) return;
      renderTaskRef.current = null;

      lastRenderedRef.current = { page, viewport, dpr };
      setPdfError('');
      await drawSearchHighlights(activeSearchQueryRef.current, mySeq);
    } catch (err) {
      if (renderSeqRef.current !== mySeq) return;
      if (err instanceof Error && err.name === 'RenderingCancelledException') return;
      setPdfError(err instanceof Error ? `页面渲染失败：${err.message}` : 'PDF 页面渲染失败');
    }
  }, [pdfDoc, pageNum, manualScale, fitWidth, drawSearchHighlights]);

  useEffect(() => {
    renderCurrentPage();
  }, [renderCurrentPage]);

  // Redraw only the highlight overlay when committed search term changes
  useEffect(() => {
    drawSearchHighlights(activeSearchQuery, renderSeqRef.current);
  }, [activeSearchQuery, drawSearchHighlights]);

  // Re-fit when stage container width changes (fullscreen toggle, outline/notes sidebar toggle, window resize)
  useEffect(() => {
    if (!fitWidth || !pdfDoc) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRerender = () => {
      const nextWidth = Math.round(stageEl.offsetWidth);
      if (nextWidth <= 0 || Math.abs(nextWidth - lastStageWidthRef.current) < 2) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const latestWidth = Math.round(stageEl.offsetWidth);
        if (latestWidth <= 0 || Math.abs(latestWidth - lastStageWidthRef.current) < 2) return;
        void renderCurrentPage();
      }, 100);
    };

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        scheduleRerender();
      });
      observer.observe(stageEl);
      return () => {
        if (timer) clearTimeout(timer);
        observer.disconnect();
      };
    }

    window.addEventListener('resize', scheduleRerender);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('resize', scheduleRerender);
    };
  }, [fitWidth, pdfDoc, renderCurrentPage]);

  function goToPage(target: number) {
    if (!numPages) return;
    const clamped = Math.min(Math.max(1, target), numPages);
    setPageNum(clamped);
    setPageInput(String(clamped));
    stageRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function runInPageSearch(e?: React.FormEvent) {
    e?.preventDefault();
    const mySearchSeq = ++searchSeqRef.current;
    const rawQ = searchQuery.trim();
    const q = rawQ.toLowerCase();
    setActiveSearchQuery(rawQ);
    if (!pdfDoc || !q) {
      setSearchHits([]);
      setHitIdx(0);
      return;
    }
    const targetDoc = pdfDoc;
    setSearching(true);
    try {
      const hits: SearchHit[] = [];
      for (let p = 1; p <= targetDoc.numPages; p += 1) {
        if (searchSeqRef.current !== mySearchSeq) return;
        let text = pageTextCacheRef.current.get(p);
        if (text === undefined) {
          const page = await targetDoc.getPage(p);
          if (searchSeqRef.current !== mySearchSeq) return;
          const content = await page.getTextContent();
          if (searchSeqRef.current !== mySearchSeq) return;
          text = content.items
            .map((item) => ('str' in item ? item.str : ''))
            .join(' ')
            .toLowerCase();
          pageTextCacheRef.current.set(p, text);
        }
        let idx = 0;
        let count = 0;
        while ((idx = text.indexOf(q, idx)) !== -1) {
          count += 1;
          idx += q.length;
        }
        if (count > 0) hits.push({ page: p, count });
      }
      if (searchSeqRef.current !== mySearchSeq) return;
      setSearchHits(hits);
      setHitIdx(0);
      if (hits.length > 0) {
        goToPage(hits[0].page);
      }
    } finally {
      if (searchSeqRef.current === mySearchSeq) {
        setSearching(false);
      }
    }
  }

  function stepSearchHit(dir: 1 | -1) {
    if (searchHits.length === 0) return;
    const next = (hitIdx + dir + searchHits.length) % searchHits.length;
    setHitIdx(next);
    goToPage(searchHits[next].page);
  }

  function openNewNoteForm(forCurrentPage: boolean) {
    setEditingNote(null);
    setNotePage(forCurrentPage ? String(pageNum) : '');
    setNoteTitle('');
    setNoteContent('');
    setNoteColor('blue');
    setNoteFormOpen(true);
    setShowNotes(true);
  }

  function openEditNoteForm(n: DatasheetNote) {
    setEditingNote(n);
    setNotePage(n.pageNumber ? String(n.pageNumber) : '');
    setNoteTitle(n.title);
    setNoteContent(n.content);
    setNoteColor(n.color);
    setNoteFormOpen(true);
  }

  async function handleSaveNote(e: React.FormEvent) {
    e.preventDefault();
    if (!activeDs || !noteTitle.trim()) return;
    setSavingNote(true);
    try {
      const parsedPage = notePage.trim() === '' ? null : Math.max(1, Number(notePage));
      if (editingNote) {
        await api.updateDatasheetNote(editingNote.id, {
          pageNumber: parsedPage,
          title: noteTitle.trim(),
          content: noteContent.trim(),
          color: noteColor,
        });
      } else {
        await api.createDatasheetNote(activeDs.id, {
          pageNumber: parsedPage,
          title: noteTitle.trim(),
          content: noteContent.trim(),
          color: noteColor,
        });
      }
      setNoteFormOpen(false);
      setEditingNote(null);
      await loadNotes(activeDs.id);
    } finally {
      setSavingNote(false);
    }
  }

  async function handleDeleteNote(noteId: string) {
    if (!activeDs) return;
    if (!window.confirm('确定删除这条书签/笔记吗？（可在操作日志回滚）')) return;
    await api.deleteDatasheetNote(noteId);
    await loadNotes(activeDs.id);
  }

  async function handleSetPrimary(ds: Datasheet) {
    await api.updateDatasheet(ds.id, { isPrimary: true });
    onDatasheetsChanged();
  }

  async function handleDeleteDatasheet(ds: Datasheet) {
    if (!window.confirm(`确定将数据手册「${ds.title}」移入回收站吗？`)) return;
    await api.deleteDatasheet(ds.id);
    onDatasheetsChanged();
  }

  if (datasheets.length === 0 || !activeDs) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center bg-[var(--bg-surface)]">
        <div className="w-12 h-12 rounded-xl bg-[var(--bg-subtle)] text-[var(--ink-muted)] flex items-center justify-center mb-3">
          <BookOpen className="w-6 h-6" />
        </div>
        <h3 className="text-sm font-semibold text-[var(--ink-primary)]">尚未收录官方数据手册</h3>
        <p className="text-xs text-[var(--ink-muted)] max-w-sm mt-1.5 leading-relaxed">
          你可以直接上传本地 PDF、粘贴原厂 PDF 链接拉取，或直接让外部智能体通过 MCP 自动去原厂官网搜索并入库。
        </p>
        <button type="button" onClick={onOpenUpload} className="pv-btn-primary mt-4 px-4 py-2 text-xs flex items-center gap-1.5">
          <Upload className="w-3.5 h-3.5" /> 上传 / 链接拉取数据手册
        </button>
      </div>
    );
  }

  const tierBadge =
    activeDs.sourceTier === 'official' ? (
      <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-[var(--ok-bg)] text-[var(--ok-ink)] font-medium">
        <ShieldCheck className="w-3 h-3" /> {SOURCE_TIER_LABELS.official}
      </span>
    ) : activeDs.sourceTier === 'distributor' ? (
      <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-ink)] font-medium">
        <ShieldCheck className="w-3 h-3" /> {SOURCE_TIER_LABELS.distributor}
      </span>
    ) : activeDs.sourceTier === 'unverified' ? (
      <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-[var(--warn-bg)] text-[var(--warn-ink)] font-medium">
        <ShieldAlert className="w-3 h-3" /> {SOURCE_TIER_LABELS.unverified}
      </span>
    ) : (
      <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
        {SOURCE_TIER_LABELS.manual_upload}
      </span>
    );

  return (
    <div className={`flex flex-col h-full bg-[var(--bg-surface)] ${fullscreen ? 'fixed inset-0 z-40' : ''}`}>
      {/* Document Tabs Row */}
      <div className="px-3 pt-2 pb-1.5 border-b border-[var(--border-color)] flex items-center gap-1.5 overflow-x-auto shrink-0 bg-[var(--bg-subtle)]/50">
        {datasheets.map((ds) => {
          const selected = ds.id === activeDs.id;
          return (
            <button
              key={ds.id}
              type="button"
              onClick={() => setActiveId(ds.id)}
              className={`px-2.5 py-1.5 rounded-md text-xs flex items-center gap-1.5 shrink-0 border transition-colors ${
                selected
                  ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--ink-primary)] font-medium shadow-2xs'
                  : 'border-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {ds.isPrimary && <Star className="w-3 h-3 fill-amber-400 text-amber-500" />}
              <span className="max-w-[180px] truncate">{ds.title}</span>
              <span className="text-[10px] px-1 py-0.2 rounded bg-[var(--bg-subtle)] text-[var(--ink-muted)]">
                {DOC_TYPE_LABELS[ds.docType]}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={onOpenUpload}
          className="px-2 py-1.5 rounded-md text-xs text-[var(--accent)] hover:bg-[var(--accent-soft)] flex items-center gap-1 shrink-0"
          title="为该元件追加另一份手册（如参考手册/勘误表）"
        >
          <FilePlus2 className="w-3.5 h-3.5" /> 添加手册
        </button>
      </div>

      {/* Metadata & Trust Info Bar */}
      <div className="px-3 py-1.5 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {tierBadge}
          {activeDs.version && (
            <span className="font-mono-tech text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
              {activeDs.version}
            </span>
          )}
          <span className="text-[11px] text-[var(--ink-muted)]">
            {formatBytes(activeDs.fileSize)} · 收集者：{activeDs.collectedBy}
          </span>
          {activeDs.sourceUrl && (
            <a
              href={activeDs.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline max-w-[200px] truncate"
              title={activeDs.sourceUrl}
            >
              <ExternalLink className="w-3 h-3 shrink-0" />
              {activeDs.sourceDomain || '原链接'}
            </a>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {!activeDs.isPrimary && (
            <button
              type="button"
              onClick={() => handleSetPrimary(activeDs)}
              className="pv-btn-ghost px-2 py-1 text-[11px] flex items-center gap-1"
              title="设为主手册"
            >
              <Star className="w-3 h-3" /> 设为主手册
            </button>
          )}
          <a
            href={api.datasheetFileUrl(activeDs.id, true)}
            className="pv-btn-ghost p-1.5 text-[var(--ink-secondary)]"
            title="下载 PDF"
          >
            <Download className="w-3.5 h-3.5" />
          </a>
          <a
            href={api.datasheetFileUrl(activeDs.id)}
            target="_blank"
            rel="noreferrer"
            className="pv-btn-ghost p-1.5 text-[var(--ink-secondary)]"
            title="新标签页打开 PDF"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={() => handleDeleteDatasheet(activeDs)}
            className="pv-btn-ghost p-1.5 text-[var(--ink-muted)] hover:text-[var(--danger-ink)]"
            title="移入回收站"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* PDF Reader Control Toolbar */}
      <div className="px-3 py-1.5 border-b border-[var(--border-color)] flex flex-wrap items-center justify-between gap-2 shrink-0 bg-[var(--bg-surface)]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowOutline((v) => !v)}
            className={`px-2 py-1 rounded text-xs flex items-center gap-1 border ${
              showOutline
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
            title="目录大纲"
          >
            <ListTree className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">目录</span>
          </button>

          <div className="flex items-center gap-1 ml-1">
            <button
              type="button"
              disabled={pageNum <= 1}
              onClick={() => goToPage(pageNum - 1)}
              className="pv-btn-ghost p-1"
              title="上一页"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                goToPage(Number(pageInput) || 1);
              }}
              className="flex items-center gap-1 text-xs"
            >
              <input
                type="text"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={() => setPageInput(String(pageNum))}
                className="pv-input w-11 px-1.5 py-0.5 text-center text-xs font-mono-tech"
              />
              <span className="font-mono-tech text-[var(--ink-muted)]">/ {numPages || '-'}</span>
            </form>
            <button
              type="button"
              disabled={pageNum >= numPages}
              onClick={() => goToPage(pageNum + 1)}
              className="pv-btn-ghost p-1"
              title="下一页"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setFitWidth(false);
              setManualScale(Math.max(0.5, Number((renderedScale - 0.15).toFixed(2))));
            }}
            className="pv-btn-ghost p-1"
            title="缩小"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono-tech text-xs w-11 text-center text-[var(--ink-secondary)]">
            {Math.round(renderedScale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => {
              setFitWidth(false);
              setManualScale(Math.min(3, Number((renderedScale + 0.15).toFixed(2))));
            }}
            className="pv-btn-ghost p-1"
            title="放大"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setFitWidth((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border ${
              fitWidth
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            适宽
          </button>

          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            className={`p-1.5 rounded border ${
              searchOpen
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
            title="页内文本搜索"
          >
            <Search className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setShowNotes((v) => !v)}
            className={`px-2 py-1 rounded text-xs flex items-center gap-1 border ${
              showNotes
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                : 'border-[var(--border-color)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
            title="页码书签与阅读笔记"
          >
            <Bookmark className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">书签</span>
            <span className="font-mono-tech text-[11px]">({notes.length})</span>
          </button>

          <button
            type="button"
            onClick={onToggleFullscreen}
            className="pv-btn-ghost p-1.5"
            title={fullscreen ? '退出全屏' : '全屏阅读'}
          >
            {fullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* In-Page Search Bar */}
      {searchOpen && (
        <form
          onSubmit={runInPageSearch}
          className="px-3 py-1.5 border-b border-[var(--border-color)] bg-[var(--bg-subtle)]/60 flex items-center gap-2 shrink-0"
        >
          <Search className="w-3.5 h-3.5 text-[var(--ink-muted)] shrink-0" />
          <input
            type="text"
            autoFocus
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="在当前手册正文中查找关键词（按回车搜索）..."
            className="pv-input flex-1 px-2.5 py-1 text-xs"
          />
          <button type="submit" disabled={searching} className="pv-btn-primary px-2.5 py-1 text-xs">
            {searching ? '查找中...' : '查找'}
          </button>
          {searchHits.length > 0 && (
            <div className="flex items-center gap-1 text-xs font-mono-tech text-[var(--ink-secondary)]">
              <span>
                {hitIdx + 1}/{searchHits.length}页
              </span>
              <button type="button" onClick={() => stepSearchHit(-1)} className="pv-btn-ghost p-0.5">
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button type="button" onClick={() => stepSearchHit(1)} className="pv-btn-ghost p-0.5">
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              searchSeqRef.current += 1;
              setSearching(false);
              setSearchOpen(false);
              setSearchQuery('');
              setActiveSearchQuery('');
              setSearchHits([]);
            }}
            className="p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </form>
      )}

      {/* Main Reader Body */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Outline Sidebar */}
        {showOutline && (
          <div className="w-56 shrink-0 border-r border-[var(--border-color)] bg-[var(--bg-surface)] overflow-y-auto p-2.5">
            <div className="text-xs font-semibold text-[var(--ink-secondary)] mb-2 px-1">目录大纲</div>
            {outline.length === 0 ? (
              <div className="text-xs text-[var(--ink-muted)] px-1 py-4">该 PDF 未内置目录书签，可使用右侧自定义页码书签。</div>
            ) : (
              <OutlineTree items={outline} onJump={(p) => goToPage(p)} />
            )}
          </div>
        )}

        {/* PDF Canvas Stage */}
        <div
          ref={stageRef}
          className="flex-1 min-w-0 min-h-0 overflow-auto bg-[var(--bg-subtle)]"
        >
          <div className="min-w-full w-fit p-4 flex flex-col items-center">
            {loadingPdf && <div className="py-16 text-xs text-[var(--ink-muted)]">正在加载 PDF 数据手册...</div>}
            {pdfError && (
              <div className="my-12 max-w-sm pv-card p-4 text-center">
                <div className="text-xs text-[var(--danger-ink)] mb-2">{pdfError}</div>
                <a
                  href={api.datasheetFileUrl(activeDs.id)}
                  target="_blank"
                  rel="noreferrer"
                  className="pv-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-xs"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> 在浏览器新标签页查看
                </a>
              </div>
            )}
            {!loadingPdf && !pdfError && pdfDoc && (
              <div className="relative shrink-0 shadow-md bg-white rounded-xs">
                <canvas ref={canvasRef} className="block" />
                <canvas ref={highlightCanvasRef} className="absolute inset-0 pointer-events-none" />
              </div>
            )}
          </div>
        </div>

        {/* Bookmarks & Notes Sidebar */}
        {showNotes && (
          <div className="w-64 xl:w-72 shrink-0 border-l border-[var(--border-color)] bg-[var(--bg-surface)] flex flex-col overflow-hidden">
            <div className="px-3 py-2 border-b border-[var(--border-color)] flex items-center justify-between shrink-0">
              <span className="text-xs font-semibold text-[var(--ink-primary)]">书签与阅读笔记</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => openNewNoteForm(true)}
                  className="pv-btn-primary px-2 py-1 text-[11px] flex items-center gap-1"
                  title={`为当前第 ${pageNum} 页添加书签`}
                >
                  <Plus className="w-3 h-3" /> P.{pageNum}
                </button>
                <button
                  type="button"
                  onClick={() => openNewNoteForm(false)}
                  className="pv-btn-ghost px-1.5 py-1 text-[11px]"
                  title="添加整份文档级笔记"
                >
                  文档笔记
                </button>
              </div>
            </div>

            {noteFormOpen && (
              <form
                onSubmit={handleSaveNote}
                className="p-3 border-b border-[var(--border-color)] bg-[var(--bg-subtle)]/70 space-y-2.5 shrink-0"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[var(--ink-primary)]">
                    {editingNote ? '编辑书签/笔记' : '新建书签/笔记'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setNoteFormOpen(false);
                      setEditingNote(null);
                    }}
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={numPages || 9999}
                    value={notePage}
                    onChange={(e) => setNotePage(e.target.value)}
                    placeholder="页码(空=整份)"
                    className="pv-input w-24 px-2 py-1 text-xs font-mono-tech"
                  />
                  <div className="flex items-center gap-1.5 ml-auto">
                    {NOTE_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setNoteColor(c)}
                        className={`w-4 h-4 rounded-full ${COLOR_DOTS[c]} ${
                          noteColor === c ? 'ring-2 ring-offset-1 ring-[var(--ink-primary)]' : 'opacity-60'
                        }`}
                      />
                    ))}
                  </div>
                </div>

                <input
                  type="text"
                  required
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="标题（如：引脚定义、典型应用电路）"
                  className="pv-input w-full px-2.5 py-1.5 text-xs"
                />
                <textarea
                  rows={3}
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="记录关键参数、电路注意事项或实测心得..."
                  className="pv-input w-full px-2.5 py-1.5 text-xs resize-y"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setNoteFormOpen(false);
                      setEditingNote(null);
                    }}
                    className="pv-btn-ghost px-2.5 py-1 text-xs"
                  >
                    取消
                  </button>
                  <button type="submit" disabled={savingNote} className="pv-btn-primary px-3 py-1 text-xs">
                    {savingNote ? '保存中...' : '保存'}
                  </button>
                </div>
              </form>
            )}

            <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
              {notes.length === 0 ? (
                <div className="text-xs text-[var(--ink-muted)] text-center py-8 px-3 leading-relaxed">
                  暂无书签与笔记。点击上方 <strong className="text-[var(--ink-secondary)]">+ P.{pageNum}</strong> 标记当前关键页（如引脚图、应用电路），点击即可一键跳页。
                </div>
              ) : (
                notes.map((n) => (
                  <div
                    key={n.id}
                    className={`rounded-md border border-[var(--border-color)] border-l-[3px] p-2.5 transition-colors ${COLOR_STYLES[n.color]}`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (n.pageNumber) goToPage(n.pageNumber);
                        }}
                        className={`text-left min-w-0 flex-1 ${n.pageNumber ? 'cursor-pointer' : 'cursor-default'}`}
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {n.pageNumber ? (
                            <span className="font-mono-tech text-[11px] font-semibold px-1.5 py-0.2 rounded bg-[var(--bg-surface)] text-[var(--accent-ink)] border border-[var(--border-color)]">
                              P.{n.pageNumber}
                            </span>
                          ) : (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-[var(--bg-surface)] text-[var(--ink-muted)] border border-[var(--border-color)]">
                              整份手册
                            </span>
                          )}
                          <span className="text-xs font-medium text-[var(--ink-primary)] break-words">{n.title}</span>
                        </div>
                      </button>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditNoteForm(n)}
                          className="p-1 rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-surface)]"
                          title="编辑"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteNote(n.id)}
                          className="p-1 rounded text-[var(--ink-muted)] hover:text-[var(--danger-ink)] hover:bg-[var(--bg-surface)]"
                          title="删除"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                    {n.content && (
                      <p className="mt-1.5 text-xs text-[var(--ink-secondary)] whitespace-pre-wrap leading-relaxed break-words">
                        {n.content}
                      </p>
                    )}
                    <div className="mt-1.5 text-[10px] text-[var(--ink-muted)]">记录者：{n.createdBy}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const OutlineTree: React.FC<{ items: OutlineItem[]; onJump: (page: number) => void; depth?: number }> = ({
  items,
  onJump,
  depth = 0,
}) => (
  <ul className="space-y-0.5">
    {items.map((item, idx) => (
      <li key={idx}>
        <button
          type="button"
          disabled={!item.pageNumber}
          onClick={() => item.pageNumber && onJump(item.pageNumber)}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
          className="w-full text-left py-1 pr-2 rounded text-xs text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] flex items-center justify-between gap-2 disabled:opacity-50"
        >
          <span className="truncate">{item.title}</span>
          {item.pageNumber && <span className="font-mono-tech text-[10px] text-[var(--ink-muted)] shrink-0">{item.pageNumber}</span>}
        </button>
        {item.children.length > 0 && <OutlineTree items={item.children} onJump={onJump} depth={depth + 1} />}
      </li>
    ))}
  </ul>
);

async function resolveOutlineItems(
  doc: pdfjsLib.PDFDocumentProxy,
  rawItems: Awaited<ReturnType<pdfjsLib.PDFDocumentProxy['getOutline']>>,
): Promise<OutlineItem[]> {
  if (!rawItems) return [];
  const out: OutlineItem[] = [];
  for (const item of rawItems) {
    let pageNumber: number | null = null;
    try {
      let dest = item.dest;
      if (typeof dest === 'string') {
        dest = await doc.getDestination(dest);
      }
      if (Array.isArray(dest) && dest[0]) {
        const pageIndex = await doc.getPageIndex(dest[0] as Parameters<pdfjsLib.PDFDocumentProxy['getPageIndex']>[0]);
        pageNumber = pageIndex + 1;
      }
    } catch {
      pageNumber = null;
    }
    const children = item.items?.length ? await resolveOutlineItems(doc, item.items) : [];
    out.push({ title: item.title || '未命名章节', pageNumber, children });
  }
  return out;
}
