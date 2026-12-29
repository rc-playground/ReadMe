import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  FileText,
  FileUp,
  FolderUp,
  ImagePlus,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import {
  appendChapters,
  importBook,
  previewUpload,
  type UploadProgressState,
} from '../api';
import type { Book, ContentType, ReadingStatus, UploadPreview } from '../types';
import {
  extractDataTransferFiles,
  fromFileList,
  isImageFile,
  packMangaImagesToCbz,
  type FileWithRelPath,
} from '../utils/mangaUpload';
import { BookCover } from './BookCover';
import { ModalDialog } from './ModalDialog';

interface UploadModalProps {
  mode: 'new' | 'append';
  existingBook?: Book | null;
  onClose: () => void;
  onImported: (book: Book) => void;
  onAppended?: (result: { addedCount: number; skippedCount: number; totalChapters: number }) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UploadModal({
  mode,
  existingBook,
  onClose,
  onImported,
  onAppended,
}: UploadModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [files, setFiles] = useState<File[]>([]);
  const [packedSummary, setPackedSummary] = useState<{
    label: string;
    totalBytes: number;
    batchCount: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState<UploadProgressState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<UploadPreview | null>(null);
  const [appendResult, setAppendResult] = useState<{
    addedCount: number;
    skippedCount: number;
    totalChapters: number;
  } | null>(null);

  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [synopsis, setSynopsis] = useState('');
  const [contentType, setContentType] = useState<ContentType>('webnovel');
  const [status, setStatus] = useState<ReadingStatus>('reading');
  const [tagsInput, setTagsInput] = useState('');
  const [coverDataUrl, setCoverDataUrl] = useState('');

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const isBusy = parsing || submitting;

  const handleCancelInFlight = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setParsing(false);
    setSubmitting(false);
    setProgress(null);
  };

  const handleEntriesSelected = async (entries: FileWithRelPath[]) => {
    if (entries.length === 0) return;

    abortRef.current?.abort();
    setError(null);
    setAppendResult(null);
    setPackedSummary(null);

    const imageEntries = entries.filter((e) => isImageFile(e.file));
    const nonImageEntries = entries.filter((e) => !isImageFile(e.file));

    // If the user selected/dropped manga images (loose JPG/PNG/WebP or a whole manga folder),
    // pack them client-side into Cloud Run-safe .cbz batches with an instant preview!
    if (imageEntries.length > 0 && nonImageEntries.length === 0) {
      setParsing(true);
      setProgress({
        phase: 'updating',
        percent: 100,
        loadedBytes: 0,
        totalBytes: imageEntries.reduce((sum, e) => sum + e.file.size, 0),
      });
      try {
        const totalOrigBytes = imageEntries.reduce((sum, e) => sum + e.file.size, 0);
        const packed = await packMangaImagesToCbz(imageEntries, 12 * 1024 * 1024, (done, total) => {
          const pct = total > 0 ? Math.min(99, Math.round((done / total) * 100)) : 0;
          setProgress({
            phase: 'uploading',
            percent: pct,
            loadedBytes: Math.round((done / Math.max(1, total)) * totalOrigBytes),
            totalBytes: totalOrigBytes,
          });
        });
        setFiles(packed.cbzBatches);
        setPackedSummary({
          label: packed.summaryLabel,
          totalBytes: packed.totalBytes,
          batchCount: packed.cbzBatches.length,
        });
        if (mode === 'new') {
          setPreview(packed.preview);
          setTitle(packed.preview.title);
          setAuthor(packed.preview.author);
          setSynopsis(packed.preview.synopsis);
          setContentType(packed.preview.contentType);
          setTagsInput(packed.preview.tags.join(', '));
          setCoverDataUrl(packed.preview.coverDataUrl);
        }
      } catch (err: unknown) {
        setFiles([]);
        setPreview(null);
        setError(err instanceof Error ? err.message : 'Failed to prepare manga images.');
      } finally {
        setParsing(false);
        setProgress(null);
      }
      return;
    }

    const arr = entries.map((e) => e.file);
    setFiles(arr);

    if (mode === 'append') return;

    const controller = new AbortController();
    abortRef.current = controller;
    setParsing(true);
    setProgress({
      phase: 'uploading',
      percent: 0,
      loadedBytes: 0,
      totalBytes: arr.reduce((sum, f) => sum + f.size, 0),
    });

    try {
      const data = await previewUpload(arr, {
        onProgress: setProgress,
        signal: controller.signal,
      });
      setPreview(data);
      setTitle(data.title);
      setAuthor(data.author);
      setSynopsis(data.synopsis);
      setContentType(data.contentType);
      setTagsInput(data.tags.join(', '));
      setCoverDataUrl(data.coverDataUrl);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setFiles([]);
        setPreview(null);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to read file.');
        setPreview(null);
      }
    } finally {
      abortRef.current = null;
      setParsing(false);
      setProgress(null);
    }
  };

  const handleFilesSelected = (selectedList: FileList | File[]) => {
    void handleEntriesSelected(fromFileList(selectedList));
  };

  const handleRemoveFile = (index: number) => {
    if (isBusy) return;
    const next = files.filter((_, i) => i !== index);
    setFiles(next);
    if (next.length === 0) {
      setPreview(null);
      setAppendResult(null);
      setPackedSummary(null);
    }
  };

  const handleClearAllFiles = () => {
    if (isBusy) return;
    setFiles([]);
    setPackedSummary(null);
    setPreview(null);
    setAppendResult(null);
    setError(null);
  };

  const handleCoverUpload = (file?: File) => {
    if (!file) return;
    if (file.size > 350 * 1024) {
      setError('Cover image must be under 350 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCoverDataUrl(reader.result);
        setError(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async () => {
    if (files.length === 0) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setSubmitting(true);
    setError(null);
    const totalAllBytes = files.reduce((sum, f) => sum + f.size, 0);
    setProgress({
      phase: 'uploading',
      percent: 0,
      loadedBytes: 0,
      totalBytes: totalAllBytes,
    });

    try {
      const runWithRetry = async <T,>(fn: () => Promise<T>, retries = 2): Promise<T> => {
        let lastErr: unknown;
        for (let attempt = 0; attempt <= retries; attempt++) {
          try {
            return await fn();
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') throw err;
            lastErr = err;
            if (attempt < retries) {
              await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
            }
          }
        }
        throw lastErr;
      };

      // Upload packed manga batches sequentially so large volumes stay well under Cloud Run limits
      const isBatchedUpload = Boolean(packedSummary && files.length > 1);
      const skipBackup = Boolean(packedSummary);

      if (mode === 'append' && existingBook) {
        if (isBatchedUpload) {
          let totalAdded = 0;
          let totalSkipped = 0;
          let latestTotal = existingBook.chapterCount;
          let uploadedSoFar = 0;
          for (const batchFile of files) {
            const res = await runWithRetry(() =>
              appendChapters(existingBook.id, [batchFile], {
                skipSourceBackup: true,
                onProgress: (p) => {
                  const loaded = uploadedSoFar + p.loadedBytes;
                  setProgress({
                    phase: p.phase,
                    percent:
                      totalAllBytes > 0
                        ? Math.min(100, Math.round((loaded / totalAllBytes) * 100))
                        : p.percent,
                    loadedBytes: loaded,
                    totalBytes: totalAllBytes,
                  });
                },
                signal: controller.signal,
              })
            );
            uploadedSoFar += batchFile.size;
            totalAdded += res.addedCount;
            totalSkipped += res.skippedCount;
            latestTotal = res.totalChapters;
          }
          const combined = {
            addedCount: totalAdded,
            skippedCount: totalSkipped,
            totalChapters: latestTotal,
          };
          setAppendResult(combined);
          onAppended?.(combined);
        } else {
          const res = await appendChapters(existingBook.id, files, {
            skipSourceBackup: skipBackup,
            onProgress: setProgress,
            signal: controller.signal,
          });
          setAppendResult(res);
          onAppended?.(res);
        }
      } else {
        const tags = tagsInput
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        const meta = {
          title: title.trim() || 'Untitled Book',
          author: author.trim() || 'Unknown Author',
          synopsis: synopsis.trim(),
          contentType,
          status,
          tags,
          coverDataUrl,
        };

        if (isBatchedUpload) {
          let uploadedSoFar = 0;
          const firstBatch = files[0];
          const created = await runWithRetry(() =>
            importBook([firstBatch], meta, {
              skipSourceBackup: true,
              onProgress: (p) => {
                const loaded = uploadedSoFar + p.loadedBytes;
                setProgress({
                  phase: p.phase,
                  percent:
                    totalAllBytes > 0
                      ? Math.min(100, Math.round((loaded / totalAllBytes) * 100))
                      : p.percent,
                  loadedBytes: loaded,
                  totalBytes: totalAllBytes,
                });
              },
              signal: controller.signal,
            })
          );
          uploadedSoFar += firstBatch.size;

          let latestTotal = created.chapterCount;
          for (const batchFile of files.slice(1)) {
            const res = await runWithRetry(() =>
              appendChapters(created.id, [batchFile], {
                skipSourceBackup: true,
                onProgress: (p) => {
                  const loaded = uploadedSoFar + p.loadedBytes;
                  setProgress({
                    phase: p.phase,
                    percent:
                      totalAllBytes > 0
                        ? Math.min(100, Math.round((loaded / totalAllBytes) * 100))
                        : p.percent,
                    loadedBytes: loaded,
                    totalBytes: totalAllBytes,
                  });
                },
                signal: controller.signal,
              })
            );
            uploadedSoFar += batchFile.size;
            latestTotal = res.totalChapters;
          }
          onImported({ ...created, chapterCount: latestTotal });
        } else {
          const created = await importBook(files, meta, {
            skipSourceBackup: skipBackup,
            onProgress: setProgress,
            signal: controller.signal,
          });
          onImported(created);
        }
      }
    } catch (err: unknown) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setError(err instanceof Error ? err.message : 'Upload failed.');
      }
    } finally {
      abortRef.current = null;
      setSubmitting(false);
      setProgress(null);
    }
  };

  const isUpdatingStage = progress?.phase === 'updating';
  const displayPercent = progress ? (isUpdatingStage ? 100 : progress.percent) : 0;

  return (
    <ModalDialog
      open
      onClose={() => !isBusy && onClose()}
      ariaLabelledBy="upload-modal-title"
      allowBackdropDismiss={!isBusy}
      className="w-full max-w-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
        <h1 id="upload-modal-title" className="text-base font-semibold text-[var(--fg)] truncate pr-4">
          {mode === 'append' ? `Add chapters to ${existingBook?.title}` : 'Upload book'}
        </h1>
        <button
          type="button"
          onClick={onClose}
          disabled={isBusy}
          aria-label="Close"
          className="p-1.5 rounded-md text-[var(--fg-muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-elevated)] disabled:opacity-40 transition cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
        {/* Dropzone */}
        <div
          onDragOver={(e) => {
            if (isBusy) return;
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            if (isBusy) return;
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer) {
              void extractDataTransferFiles(e.dataTransfer).then((entries) => {
                if (entries.length > 0) void handleEntriesSelected(entries);
              });
            }
          }}
          onClick={() => !isBusy && fileInputRef.current?.click()}
          className={`rounded-lg border-2 border-dashed p-6 text-center transition ${
            isBusy
              ? 'border-[var(--border)] bg-[var(--surface-subtle)] opacity-70 cursor-default'
              : dragging
                ? 'border-[var(--primary)] bg-[var(--primary)]/8 cursor-pointer'
                : 'border-[var(--input-border)] hover:border-[var(--fg-muted)] bg-[var(--surface-subtle)] cursor-pointer'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".epub,.txt,.md,.html,.xhtml,.htm,.zip,.cbz,.jpg,.jpeg,.png,.webp,.gif,image/*"
            className="hidden"
            onChange={(e) => {
              if (e.target.files) handleFilesSelected(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={folderInputRef}
            type="file"
            multiple
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
            className="hidden"
            onChange={(e) => {
              if (e.target.files) handleFilesSelected(e.target.files);
              e.target.value = '';
            }}
          />
          <div className="flex flex-col items-center gap-2.5">
            <FileUp className="w-6 h-6 text-[var(--fg-muted)]" />
            <p className="text-sm font-medium text-[var(--fg)]">
              {files.length > 0
                ? 'Click or drop to replace files or manga folder'
                : 'Drop Manga folders, JPG/PNG/WebP pages, CBZ/ZIP, or EPUB/TXT/HTML here'}
            </p>
            <p className="text-xs text-[var(--fg-muted)]">
              {mode === 'append'
                ? 'Only new chapters will be appended.'
                : 'Supports loose manga page images, chapter folders, CBZ/ZIP, and EPUB.'}
            </p>
            <div
              className="flex flex-wrap items-center justify-center gap-2 pt-1"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                disabled={isBusy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--surface-elevated)] disabled:opacity-40 transition cursor-pointer"
              >
                <FileUp className="w-3.5 h-3.5" />
                Browse files
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => folderInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--surface-elevated)] disabled:opacity-40 transition cursor-pointer"
              >
                <FolderUp className="w-3.5 h-3.5" />
                Browse manga folder
              </button>
            </div>
          </div>
        </div>

        {/* Selected Files List */}
        {packedSummary ? (
          <div className="flex items-center justify-between gap-3 rounded-md bg-[var(--surface-subtle)] px-3 py-2.5 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <ImagePlus className="w-4 h-4 text-[var(--primary)] shrink-0" />
              <span className="truncate font-medium text-[var(--fg)]">{packedSummary.label}</span>
              <span className="text-[var(--fg-muted)] shrink-0 tabular-nums">
                {formatBytes(packedSummary.totalBytes)}
                {packedSummary.batchCount > 1 ? ` · ${packedSummary.batchCount} batches` : ''}
              </span>
            </div>
            {!isBusy && (
              <button
                type="button"
                onClick={handleClearAllFiles}
                aria-label="Clear selected manga images"
                className="p-1 rounded text-[var(--fg-muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-elevated)] cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ) : files.length > 0 && (
          <div className="space-y-1.5">
            {files.map((file, idx) => (
              <div
                key={`${file.name}-${idx}`}
                className="flex items-center justify-between gap-3 rounded-md bg-[var(--surface-subtle)] px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <FileText className="w-4 h-4 text-[var(--fg-muted)] shrink-0" />
                  <span className="truncate font-medium text-[var(--fg)]">{file.name}</span>
                  <span className="text-[var(--fg-muted)] shrink-0 tabular-nums">
                    {formatBytes(file.size)}
                  </span>
                </div>
                {!isBusy && (
                  <button
                    type="button"
                    onClick={() => handleRemoveFile(idx)}
                    aria-label={`Remove ${file.name}`}
                    className="p-1 rounded text-[var(--fg-muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-elevated)] cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Live Interactive Upload & Updating Progress Panel */}
        {isBusy && progress && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg bg-[var(--surface-subtle)] border border-[var(--border)] p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--primary)] shrink-0" />
                <span className="text-sm font-semibold text-[var(--fg)]">
                  {isUpdatingStage
                    ? parsing
                      ? 'Updating preview…'
                      : 'Updating…'
                    : 'Uploading…'}
                </span>
                {!isUpdatingStage && progress.totalBytes > 0 && (
                  <span className="text-xs text-[var(--fg-muted)] tabular-nums truncate">
                    {formatBytes(progress.loadedBytes)} of {formatBytes(progress.totalBytes)}
                  </span>
                )}
              </div>
              <span className="text-sm font-semibold text-[var(--fg)] tabular-nums shrink-0">
                {displayPercent}%
              </span>
            </div>

            {/* Determinate 0-100% progress bar */}
            <div
              className="h-2.5 w-full rounded-full bg-[var(--surface-elevated)] overflow-hidden"
              role="progressbar"
              aria-valuenow={displayPercent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="h-full rounded-full bg-[var(--primary)] transition-[width] duration-150 ease-out"
                style={{ width: `${displayPercent}%` }}
              />
            </div>

            {/* Two-step status row + interactive cancel */}
            <div className="flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-4">
                <span
                  className={`inline-flex items-center gap-1.5 font-medium ${
                    isUpdatingStage ? 'text-emerald-400' : 'text-[var(--fg)]'
                  }`}
                >
                  {isUpdatingStage ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--primary)]" />
                  )}
                  Upload {displayPercent}%
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 font-medium ${
                    isUpdatingStage ? 'text-[var(--fg)]' : 'text-[var(--fg-muted)]'
                  }`}
                >
                  {isUpdatingStage && <Loader2 className="w-3 h-3 animate-spin text-[var(--primary)]" />}
                  {parsing ? 'Reading chapters' : 'Updating'}
                </span>
              </div>

              {!isUpdatingStage && (
                <button
                  type="button"
                  onClick={handleCancelInFlight}
                  className="text-xs font-medium text-[var(--accent-link)] hover:underline cursor-pointer"
                >
                  Cancel upload
                </button>
              )}
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-md bg-[var(--destructive)]/10 border border-[var(--destructive)]/25 px-4 py-3 text-xs text-[var(--destructive)]"
          >
            {error}
          </div>
        )}

        {appendResult && (
          <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/25 p-4 flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div className="text-sm text-[var(--fg)]">
              <p className="font-semibold">
                {appendResult.addedCount > 0
                  ? `Added ${appendResult.addedCount} new ${appendResult.addedCount === 1 ? 'chapter' : 'chapters'}`
                  : 'Already up to date'}
              </p>
              <p className="text-xs text-[var(--fg-muted)] mt-1">
                Skipped {appendResult.skippedCount} existing chapters. Total chapters:{' '}
                {appendResult.totalChapters}.
              </p>
            </div>
          </div>
        )}

        {mode === 'new' && preview && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row gap-5">
              <div className="w-32 shrink-0 mx-auto sm:mx-0">
                <div className="aspect-[2/3] rounded-md overflow-hidden border border-[var(--border)] bg-[var(--surface-elevated)]">
                  <BookCover
                    title={title || preview.title}
                    author={author}
                    coverDataUrl={coverDataUrl}
                    contentType={contentType}
                  />
                </div>
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handleCoverUpload(e.target.files?.[0])}
                />
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => coverInputRef.current?.click()}
                  className="mt-2 w-full inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] border border-[var(--input-border)] disabled:opacity-50 px-2.5 py-1.5 text-xs font-medium text-[var(--fg)] transition cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  Change cover
                </button>
              </div>

              <div className="flex-1 space-y-3">
                <div>
                  <label htmlFor="upload-title" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
                    Title
                  </label>
                  <input
                    id="upload-title"
                    type="text"
                    disabled={isBusy}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none disabled:opacity-60 px-3 py-2 text-sm text-[var(--fg)]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="upload-author" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
                      Author
                    </label>
                    <input
                      id="upload-author"
                      type="text"
                      disabled={isBusy}
                      value={author}
                      onChange={(e) => setAuthor(e.target.value)}
                      className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none disabled:opacity-60 px-3 py-2 text-sm text-[var(--fg)]"
                    />
                  </div>
                  <div>
                    <label htmlFor="upload-format" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
                      Format
                    </label>
                    <select
                      id="upload-format"
                      disabled={isBusy}
                      value={contentType}
                      onChange={(e) => setContentType(e.target.value as ContentType)}
                      className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none disabled:opacity-60 px-3 py-2 text-sm text-[var(--fg)]"
                    >
                      <option value="webnovel">Web Novel (→ Drive/Novels)</option>
                      <option value="ebook">Ebook (→ Drive/Novels)</option>
                      <option value="manga">Manga (→ Drive/Manga)</option>
                      <option value="webtoon">Webtoon (→ Drive/Webtoon)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="upload-shelf" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
                      Shelf
                    </label>
                    <select
                      id="upload-shelf"
                      disabled={isBusy}
                      value={status}
                      onChange={(e) => setStatus(e.target.value as ReadingStatus)}
                      className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none disabled:opacity-60 px-3 py-2 text-sm text-[var(--fg)]"
                    >
                      <option value="reading">Reading</option>
                      <option value="plan_to_read">Plan to Read</option>
                      <option value="completed">Completed</option>
                      <option value="on_hold">On Hold</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="upload-tags" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
                      Tags
                    </label>
                    <input
                      id="upload-tags"
                      type="text"
                      disabled={isBusy}
                      value={tagsInput}
                      onChange={(e) => setTagsInput(e.target.value)}
                      placeholder="Fantasy, Action"
                      className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none disabled:opacity-60 px-3 py-2 text-sm text-[var(--fg)]"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="upload-synopsis" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
                Synopsis
              </label>
              <textarea
                id="upload-synopsis"
                rows={3}
                disabled={isBusy}
                value={synopsis}
                onChange={(e) => setSynopsis(e.target.value)}
                className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none disabled:opacity-60 px-3 py-2 text-sm text-[var(--fg)] resize-none"
              />
            </div>

            {/* Detected chapters summary */}
            <div className="rounded-lg bg-[var(--surface-subtle)] p-4">
              <div className="flex items-center justify-between text-xs mb-2.5 tabular-nums">
                <span className="font-semibold text-[var(--fg)]">
                  {preview.chapterCount}{' '}
                  {preview.chapterCount === 1 ? 'chapter detected' : 'chapters detected'}
                </span>
                {preview.totalWords > 0 && (
                  <span className="text-[var(--fg-muted)]">
                    {preview.totalWords.toLocaleString()} words
                  </span>
                )}
              </div>
              <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
                {preview.sampleChapters.map((ch) => (
                  <div
                    key={ch.chapterNumber}
                    className="flex items-center justify-between text-xs py-1 px-2 rounded bg-[var(--surface)] text-[var(--fg-secondary)]"
                  >
                    <span className="truncate pr-3">
                      <span className="text-[var(--fg-muted)] mr-2 tabular-nums">
                        Ch. {ch.chapterNumber}
                      </span>
                      {ch.title}
                    </span>
                    <span className="text-[var(--fg-muted)] shrink-0 tabular-nums">
                      {ch.readTimeMinutes} min
                    </span>
                  </div>
                ))}
                {preview.chapterCount > preview.sampleChapters.length && (
                  <p className="text-xs text-[var(--fg-muted)] text-center pt-1">
                    +{preview.chapterCount - preview.sampleChapters.length} more chapters
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-end gap-2.5 px-6 py-4 border-t border-[var(--border)] bg-[var(--surface-subtle)]">
        <button
          type="button"
          onClick={isBusy && !isUpdatingStage ? handleCancelInFlight : onClose}
          disabled={isBusy && isUpdatingStage}
          className="rounded-md px-4 py-2 text-sm font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] hover:bg-[var(--surface-elevated)] disabled:opacity-45 transition cursor-pointer"
        >
          {appendResult ? 'Done' : isBusy && !isUpdatingStage ? 'Cancel upload' : 'Cancel'}
        </button>
        {!appendResult && (
          <button
            type="button"
            onClick={handleSubmit}
            disabled={isBusy || files.length === 0 || (mode === 'new' && !preview)}
            className="inline-flex items-center gap-2 rounded-md bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-45 px-5 py-2 text-sm font-semibold text-[var(--primary-fg)] transition cursor-pointer tabular-nums"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                {isUpdatingStage ? 'Updating…' : `Uploading ${displayPercent}%`}
              </>
            ) : (
              <>
                <Upload className="w-4 h-4" />
                {mode === 'append' ? 'Append chapters' : 'Import book'}
              </>
            )}
          </button>
        )}
      </div>
    </ModalDialog>
  );
}
