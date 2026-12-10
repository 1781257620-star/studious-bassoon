import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Sparkles,
  BookDown,
  Loader2,
  FileText,
  ClipboardPaste,
  Upload,
} from 'lucide-react';
import { logger } from '@lark-apaas/client-toolkit/logger';
import { bookProcessor } from '@client/src/services/book-processor';
import { parseEpub, type ParsedEpub } from '@client/src/services/epub';

import type { BookCandidate, BookSearchResult } from '../../../shared/book-search';

interface AddBookDialogProps {
  open: boolean;
  onClose: () => void;
  onAdded: (bookId: string) => void;
}

type ImportMode = 'file' | 'paste';

const AddBookDialog = ({ open, onClose, onAdded }: AddBookDialogProps) => {
  const [showZlibInput, setShowZlibInput] = useState(false);
  const [zlibTitle, setZlibTitle] = useState('');
  const [loadingSample, setLoadingSample] = useState(false);
  const [loadingZlib, setLoadingZlib] = useState(false);
  const [candidates, setCandidates] = useState<BookCandidate[] | null>(null);
  const [searchError, setSearchError] = useState('');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const downloadInFlight = useRef(false);
  const [downloadStage, setDownloadStage] = useState<'download' | 'import'>('download');
  const [downloadMessage, setDownloadMessage] = useState('');
  const [downloadError, setDownloadError] = useState(false);
  const searchRequest = useRef<AbortController | null>(null);

  const [showImportPanel, setShowImportPanel] = useState(false);
  const [importMode, setImportMode] = useState<ImportMode>('paste');
  const [importText, setImportText] = useState('');
  const [importEpub, setImportEpub] = useState<ParsedEpub | null>(null);
  const [importError, setImportError] = useState('');
  const [readingFile, setReadingFile] = useState(false);
  const fileReadToken = useRef(0);
  const [importTitle, setImportTitle] = useState('');
  const [importAuthor, setImportAuthor] = useState('');
  const [loadingImport, setLoadingImport] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSample = async () => {
    if (loadingSample) return;
    setLoadingSample(true);
    try {
      const book = await bookProcessor.addSampleBook();
      void bookProcessor.startProcessing(book.id);
      onAdded(book.id);
      onClose();
    } finally {
      setLoadingSample(false);
    }
  };

  const handleZlibSearch = async () => {
    const title = zlibTitle.trim();
    if (searchRequest.current || downloadingId || !title) return;

    const request = new AbortController();
    searchRequest.current = request;
    setLoadingZlib(true);
    setCandidates(null);
    setSearchError('');
    setDownloadMessage('');
    try {
      const params = new URLSearchParams({ title });
      const response = await fetch(`/api/books/search?${params}`, {
        signal: request.signal,
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('Book search failed');
      const result: BookSearchResult = await response.json();
      if (!Array.isArray(result.books)) throw new Error('Invalid book search response');
      if (!request.signal.aborted) setCandidates(result.books);
    } catch {
      if (!request.signal.aborted) setSearchError('暂时无法搜索书籍，请稍后重试。');
    } finally {
      if (searchRequest.current === request) {
        searchRequest.current = null;
        setLoadingZlib(false);
      }
    }
  };

  const handleDownload = async (book: BookCandidate) => {
    if (downloadInFlight.current) return;
    downloadInFlight.current = true;
    setDownloadingId(book.id);
    setDownloadMessage('');
    setDownloadError(false);
    setDownloadStage('download');
    let stage: 'lookup' | 'download' | 'import' = 'lookup';
    try {
      const existing = await bookProcessor.findEpubBook(book.id);
      if (existing) {
        onAdded(existing.id);
        setDownloadMessage('此版本已在书架。');
        return;
      }

      stage = 'download';
      const response = await fetch('/api/books/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: book.id }),
      });
      if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== 'application/epub+zip') {
        throw new Error('Book download failed');
      }

      const file = await response.blob();
      stage = 'import';
      setDownloadStage('import');
      const epub = await parseEpub(file);
      const imported = await bookProcessor.addEpubBook(
        epub.title || book.name,
        epub.author || book.authors?.join('、') || '',
        epub,
        book.id,
      );
      onAdded(imported.id);
      setDownloadMessage('已加入书架。');
    } catch (error) {
      logger.error('取书入库失败', error);
      setDownloadError(true);
      const messages = {
        lookup: '暂时无法打开书架，请刷新页面后重试。',
        download: '下载失败，请稍后重试。',
        import: '下载成功，但导入书架失败。请检查文件或浏览器存储空间后重试。',
      };
      setDownloadMessage(messages[stage]);
    } finally {
      downloadInFlight.current = false;
      setDownloadingId(null);
    }
  };

  const handleFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const token = ++fileReadToken.current;
    setReadingFile(true);
    setImportError('');
    setImportEpub(null);
    setImportText('');
    try {
      if (/\.epub$/i.test(file.name) || file.type === 'application/epub+zip') {
        const epub = await parseEpub(file);
        if (fileReadToken.current !== token) return;
        setImportEpub(epub);
        setImportTitle(epub.title || file.name.replace(/\.epub$/i, ''));
        setImportAuthor(epub.author);
        return;
      }
      const text = await file.text();
      if (fileReadToken.current !== token) return;
      setImportText(text);
      if (!importTitle.trim()) {
        const defaultTitle = text
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 30);
        setImportTitle(defaultTitle);
      }
      logger.info('已读取文件', file.name, `${text.length} 字`);
    } catch (err) {
      logger.error('读取文件失败', err);
      if (fileReadToken.current === token) setImportError('无法读取该文件，请确认它是可读取的 EPUB、TXT 或 Markdown。');
    } finally {
      if (fileReadToken.current === token) {
        setReadingFile(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    }
  };

  const handlePasteText = () => {
    fileReadToken.current++;
    setReadingFile(false);
    setImportEpub(null);
    setImportError('');
    setImportMode('paste');
  };

  const handleImportConfirm = async () => {
    const text = importText.trim();
    if (loadingImport || readingFile || (!importEpub && !text)) return;

    setLoadingImport(true);
    setImportError('');
    try {
      const book = importEpub
        ? await bookProcessor.addEpubBook(importTitle, importAuthor, importEpub)
        : await bookProcessor.addManualBook(importTitle.trim() || text.replace(/\s+/g, ' ').slice(0, 30), importAuthor, text);
      if (!importEpub) void bookProcessor.startProcessing(book.id);
      onAdded(book.id);
      resetImportPanel();
      onClose();
    } catch (error) {
      logger.error('导入失败', error);
      setImportError('导入失败，请检查浏览器存储空间后重试。');
    } finally {
      setLoadingImport(false);
    }
  };

  const resetImportPanel = () => {
    fileReadToken.current++;
    setReadingFile(false);
    setImportEpub(null);
    setImportError('');
    setImportText('');
    setImportTitle('');
    setImportAuthor('');
    setImportMode('paste');
    setShowImportPanel(false);
  };

  const handleClose = () => {
    searchRequest.current?.abort();
    searchRequest.current = null;
    setLoadingZlib(false);
    setCandidates(null);
    setSearchError('');
    resetImportPanel();
    onClose();
  };

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) handleClose();
  };

  const textLength = importText.length;
  const canImport = (!!importEpub || textLength > 0) && !loadingImport && !readingFile;

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center"
      onClick={handleBackdropClick}
      style={{
        backgroundColor: 'rgba(44, 59, 56, 0.4)',
        backdropFilter: 'blur(4px)',
      }}
    >
      <div
        className="w-full max-w-[480px] bg-card/95 backdrop-blur-md rounded-t-3xl p-5 pb-8 shadow-lg animate-slide-up max-h-[90vh] overflow-y-auto"
        style={{ animation: 'slideUp 0.3s ease-out' }}
      >
        {/* 顶部把手 */}
        <div className="w-10 h-1 bg-muted-foreground/20 rounded-full mx-auto mb-4" />

        {/* 标题与关闭 */}
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-xl font-semibold text-foreground">
            {showImportPanel ? '导入书籍或文本' : '添加书籍'}
          </h2>
          <button
            onClick={handleClose}
            className="w-9 h-9 rounded-xl bg-secondary flex items-center justify-center text-muted-foreground active:scale-95 transition-transform"
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>

        {!showImportPanel && (
          <div className="space-y-3">
            {/* 内置示例文章卡片 */}
            <button
              onClick={handleSample}
              disabled={loadingSample}
              className="w-full text-left p-4 rounded-2xl bg-accent/50 border border-primary/20 active:scale-[0.99] transition-transform disabled:opacity-60"
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-primary/15 flex items-center justify-center text-primary flex-shrink-0">
                  <Sparkles size={20} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold text-foreground">
                      内置示例文章
                    </h3>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">
                      示例
                    </span>
                  </div>
                  <p className="text-sm text-muted-foreground mt-1 leading-relaxed">
                    加载一篇完整示例文章，体验完整知识树阅读流程（演示数据）
                  </p>
                </div>
                {loadingSample && (
                  <Loader2
                    size={18}
                    className="text-primary animate-spin flex-shrink-0 mt-1"
                  />
                )}
              </div>
            </button>

            {/* 导入书籍或文本卡片 */}
            <div className="p-4 rounded-2xl bg-card border border-border shadow-sm">
              <button
                onClick={() => setShowImportPanel(true)}
                className="w-full text-left active:scale-[0.99] transition-transform"
              >
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-secondary flex items-center justify-center text-primary flex-shrink-0">
                    <FileText size={20} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-foreground">
                      导入书籍或文本
                    </h3>
                    <p className="text-sm text-muted-foreground mt-1 leading-relaxed">
                      粘贴文本，或导入 EPUB、TXT、Markdown 文件
                    </p>
                  </div>
                </div>
              </button>
            </div>

            {/* 按书名搜索 EPUB卡片 */}
            <div className="p-4 rounded-2xl bg-card border border-border shadow-sm">
              <button
                onClick={() => setShowZlibInput(!showZlibInput)}
                disabled={loadingZlib}
                className="w-full text-left active:scale-[0.99] transition-transform disabled:opacity-60"
              >
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-secondary flex items-center justify-center text-primary flex-shrink-0">
                    <BookDown size={20} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-foreground">
                      按书名搜索 EPUB
                    </h3>
                    <p className="text-sm text-muted-foreground mt-1 leading-relaxed">
                      查看匹配的电子书版本
                    </p>
                  </div>
                </div>
              </button>

              {showZlibInput && (
                <div className="mt-4 flex gap-2 animate-fade-in">
                  <input
                    type="text"
                    value={zlibTitle}
                    maxLength={200}
                    disabled={loadingZlib}
                    aria-label="书名"
                    onChange={(e) => setZlibTitle(e.target.value)}
                    placeholder="请输入书名"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleZlibSearch();
                    }}
                    className="flex-1 h-10 px-3 rounded-xl bg-secondary text-foreground placeholder:text-muted-foreground border-none outline-none focus:ring-2 focus:ring-primary/30 transition-all text-sm"
                    autoFocus
                  />
                  <button
                    onClick={handleZlibSearch}
                    disabled={loadingZlib || !!downloadingId || !zlibTitle.trim()}
                    className="px-4 h-10 rounded-xl bg-primary text-primary-foreground text-sm font-medium flex items-center gap-1.5 active:scale-95 transition-transform disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {loadingZlib ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : (
                      '搜索'
                    )}
                  </button>
                </div>
              )}
              {showZlibInput && (
                <div className="mt-2" aria-live="polite">
                  {loadingZlib && <p className="text-sm text-muted-foreground">正在搜索 EPUB…</p>}
                  {searchError && <p className="text-sm text-destructive">{searchError}</p>}
                  {downloadMessage && (
                    <p className={downloadError ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
                      {downloadMessage}
                    </p>
                  )}
                  {candidates?.length === 0 && (
                    <p className="text-sm text-muted-foreground">未找到匹配的 EPUB。</p>
                  )}
                  {!!candidates?.length && (
                    <ul className="divide-y divide-border">
                      {candidates.map((book) => (
                        <li key={book.id} className="py-3">
                          <p className="text-sm font-medium text-foreground">{book.name}</p>
                          {book.authors?.length ? (
                            <p className="mt-1 text-xs text-muted-foreground">{book.authors.join('、')}</p>
                          ) : null}
                          <p className="mt-1 text-xs text-muted-foreground">
                            {[book.publisher, book.year, book.language, 'EPUB', book.size]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                          <button
                            type="button"
                            onClick={() => void handleDownload(book)}
                            disabled={!!downloadingId}
                            aria-label={`下载：${book.name}`}
                            className="mt-2 rounded-lg border border-border px-3 py-1 text-sm text-primary disabled:opacity-50"
                          >
                            {downloadingId === book.id ? (downloadStage === 'import' ? '正在导入…' : '正在下载…') : '下载'}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {showImportPanel && (
          <div className="space-y-4 animate-fade-in">
            {/* 导入方式切换 */}
            <div className="flex gap-2 bg-secondary rounded-xl p-1">
              <button
                type="button"
                onClick={handlePasteText}
                className={`flex-1 py-2 px-3 rounded-lg text-sm font-medium flex items-center justify-center gap-1.5 transition-colors ${
                  importMode === 'paste'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground'
                }`}
              >
                <ClipboardPaste size={16} />
                粘贴文本
              </button>
              <button
                type="button"
                onClick={() => {
                  setImportMode('file');
                  fileInputRef.current?.click();
                }}
                className={`flex-1 py-2 px-3 rounded-lg text-sm font-medium flex items-center justify-center gap-1.5 transition-colors ${
                  importMode === 'file'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground'
                }`}
              >
                <Upload size={16} />
                选择文件
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".epub,.txt,.md,application/epub+zip,text/plain,text/markdown"
              onChange={handleFileChange}
              className="hidden"
            />

            {readingFile && <p role="status" className="text-sm text-muted-foreground">正在读取文件…</p>}
            {importError && <p role="alert" className="text-sm text-destructive">{importError}</p>}
            {importEpub ? (
              <p className="text-sm text-muted-foreground">EPUB 已解析，共 {importEpub.chapters.length} 个正文分节。</p>
            ) : (
            <div>
              <label className="block text-sm font-medium text-foreground mb-2">
                文本内容
              </label>
              <textarea
                value={importText}
                onChange={(e) => {
                  setImportText(e.target.value);
                  if (!importTitle.trim() && e.target.value.trim()) {
                    const defaultTitle = e.target.value
                      .replace(/\s+/g, ' ')
                      .trim()
                      .slice(0, 30);
                    setImportTitle(defaultTitle);
                  }
                }}
                placeholder={
                  importMode === 'file'
                    ? '点击上方「选择文件」选择 .epub、.txt 或 .md 文件，或直接在此粘贴文本'
                    : '在此粘贴书籍或文章全文...'
                }
                className="w-full h-40 px-3 py-2 rounded-xl bg-secondary text-foreground placeholder:text-muted-foreground border-none outline-none focus:ring-2 focus:ring-primary/30 transition-all text-sm resize-y leading-relaxed"
              />
              <div className="flex justify-between mt-1.5 px-1">
                <span className="text-xs text-muted-foreground">
                  {textLength.toLocaleString()} 字
                </span>
                {textLength > 0 && (
                  <button
                    type="button"
                    onClick={() => setImportText('')}
                    className="text-xs text-muted-foreground hover:text-primary active:scale-95 transition-transform"
                  >
                    清空
                  </button>
                )}
              </div>
            </div>

            )}

            {/* 书籍信息 */}
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-foreground mb-1.5">
                  标题
                </label>
                <input
                  type="text"
                  value={importTitle}
                  onChange={(e) => setImportTitle(e.target.value)}
                  placeholder="自动取文本前 30 字，可修改"
                  className="w-full h-10 px-3 rounded-xl bg-secondary text-foreground placeholder:text-muted-foreground border-none outline-none focus:ring-2 focus:ring-primary/30 transition-all text-sm"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-foreground mb-1.5">
                  作者（可选）
                </label>
                <input
                  type="text"
                  value={importAuthor}
                  onChange={(e) => setImportAuthor(e.target.value)}
                  placeholder="未知作者"
                  className="w-full h-10 px-3 rounded-xl bg-secondary text-foreground placeholder:text-muted-foreground border-none outline-none focus:ring-2 focus:ring-primary/30 transition-all text-sm"
                />
              </div>
            </div>

            {/* 导入按钮 */}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={resetImportPanel}
                className="w-[90px] h-11 rounded-xl bg-secondary text-foreground font-medium active:scale-[0.99] transition-transform"
              >
                返回
              </button>
              <button
                type="button"
                onClick={handleImportConfirm}
                disabled={!canImport}
                className="flex-1 h-11 rounded-xl bg-primary text-primary-foreground font-medium flex items-center justify-center gap-2 active:scale-[0.99] transition-transform disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loadingImport ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    导入中...
                  </>
                ) : (
                  importEpub ? '导入书架' : '导入并生成知识树'
                )}
              </button>
            </div>

            <p className="text-xs text-muted-foreground text-center">
              {importEpub
                ? '导入后可从书架打开原文，也可以之后生成知识树。'
                : '导入后将自动解析、切章并生成知识树，时间取决于文本长度'}
            </p>
          </div>
        )}

        {/* 底部关闭（仅主视图显示） */}
        {!showImportPanel && (
          <button
            onClick={handleClose}
            className="w-full mt-5 h-11 rounded-xl bg-secondary text-foreground font-medium active:scale-[0.99] transition-transform"
          >
            取消
          </button>
        )}
      </div>

      <style>{`
        @keyframes slideUp {
          from { transform: translateY(100%); }
          to { transform: translateY(0); }
        }
        @keyframes fadeIn {
          from { opacity: 0; transform: translateY(-4px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .animate-slide-up { animation: slideUp 0.3s ease-out; }
        .animate-fade-in { animation: fadeIn 0.2s ease-out; }
      `}</style>
    </div>,
    document.body,
  );
};

export default AddBookDialog;
