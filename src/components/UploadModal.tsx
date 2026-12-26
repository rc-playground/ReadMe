import { useRef, useState } from 'react';
import {
  BookPlus,
  CheckCircle2,
  FileUp,
  ImagePlus,
  Loader2,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { appendChapters, importBook, previewUpload } from '../api';
import type { Book, ContentType, ReadingStatus, UploadPreview } from '../types';
import { BookCover } from './BookCover';

interface UploadModalProps {
  mode: 'new' | 'append';
  existingBook?: Book | null;
  onClose: () => void;
  onImported: (book: Book) => void;
  onAppended?: (result: { addedCount: number; skippedCount: number; totalChapters: number }) => void;
}

export function UploadModal({
  mode,
  existingBook,
  onClose,
  onImported,
  onAppended,
}: UploadModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<UploadPreview | null>(null);
  const [appendResult, setAppendResult] = useState<{
    addedCount: number;
    skippedCount: number;
    totalChapters: number;
  } | null>(null);

  // Editable metadata fields
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [synopsis, setSynopsis] = useState('');
  const [contentType, setContentType] = useState<ContentType>('webnovel');
  const [status, setStatus] = useState<ReadingStatus>('reading');
  const [tagsInput, setTagsInput] = useState('');
  const [coverDataUrl, setCoverDataUrl] = useState('');

  const handleFilesSelected = async (selectedList: FileList | File[]) => {
    const arr = Array.from(selectedList);
    if (arr.length === 0) return;

    setFiles(arr);
    setError(null);
    setAppendResult(null);

    if (mode === 'append') return;

    setParsing(true);
    try {
      const data = await previewUpload(arr);
      setPreview(data);
      setTitle(data.title);
      setAuthor(data.author);
      setSynopsis(data.synopsis);
      setContentType(data.contentType);
      setTagsInput(data.tags.join(', '));
      setCoverDataUrl(data.coverDataUrl);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to read file(s).');
      setPreview(null);
    } finally {
      setParsing(false);
    }
  };

  const handleCoverUpload = (file?: File) => {
    if (!file) return;
    if (file.size > 350 * 1024) {
      setError('Cover image should be under 350 KB.');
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
    setSubmitting(true);
    setError(null);

    try {
      if (mode === 'append' && existingBook) {
        const res = await appendChapters(existingBook.id, files);
        setAppendResult(res);
        onAppended?.(res);
      } else {
        const tags = tagsInput
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        const created = await importBook(files, {
          title: title.trim() || 'Untitled Book',
          author: author.trim() || 'Unknown Author',
          synopsis: synopsis.trim(),
          contentType,
          status,
          tags,
          coverDataUrl,
        });
        onImported(created);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl bg-[#15151c] border border-[#282838] shadow-2xl overflow-hidden my-8">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#242432]">
          <div className="flex items-center gap-2.5">
            {mode === 'append' ? (
              <RefreshCw className="w-5 h-5 text-[#a78bfa]" />
            ) : (
              <BookPlus className="w-5 h-5 text-[#a78bfa]" />
            )}
            <div>
              <h2 className="text-base font-semibold text-white">
                {mode === 'append'
                  ? `Update Chapters — ${existingBook?.title}`
                  : 'Upload to Your Library'}
              </h2>
              <p className="text-xs text-[#8d8d9e]">
                {mode === 'append'
                  ? 'Upload an updated EPUB, TXT, ZIP, or CBZ — only new chapters will be appended.'
                  : 'Supports EPUB, TXT, Markdown, HTML, ZIP chapters, and CBZ manga archives.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="p-1.5 rounded-lg text-[#8d8d9e] hover:text-white hover:bg-[#232330] transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
          {/* Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (e.dataTransfer.files) handleFilesSelected(e.dataTransfer.files);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`rounded-xl border-2 border-dashed p-7 text-center transition cursor-pointer ${
              dragging
                ? 'border-[#8b6cff] bg-[#7c5cff]/10'
                : 'border-[#2e2e40] hover:border-[#4c4c68] bg-[#1a1a23]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".epub,.txt,.md,.html,.xhtml,.htm,.zip,.cbz,.jpg,.jpeg,.png,.webp"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) handleFilesSelected(e.target.files);
              }}
            />
            {parsing ? (
              <div className="flex flex-col items-center gap-2 text-[#a78bfa]">
                <Loader2 className="w-8 h-8 animate-spin" />
                <p className="text-sm font-medium">Parsing chapters &amp; metadata…</p>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <div className="w-11 h-11 rounded-xl bg-[#242433] flex items-center justify-center text-[#a78bfa]">
                  <FileUp className="w-5 h-5" />
                </div>
                <p className="text-sm font-medium text-white">
                  {files.length > 0
                    ? files.length === 1
                      ? files[0].name
                      : `${files.length} files selected`
                    : 'Drop your EPUB, TXT, ZIP, or CBZ here'}
                </p>
                <p className="text-xs text-[#8d8d9e]">
                  Click to browse · Auto-detects cover, TOC, chapters &amp; read time
                </p>
              </div>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/10 border border-rose-500/25 px-4 py-3 text-xs text-rose-300"
            >
              {error}
            </div>
          )}

          {/* Append success summary */}
          {appendResult && (
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 p-4 flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="text-sm text-emerald-200">
                <p className="font-semibold">
                  {appendResult.addedCount > 0
                    ? `Added ${appendResult.addedCount} new chapter${appendResult.addedCount === 1 ? '' : 's'}!`
                    : 'Everything is already up to date.'}
                </p>
                <p className="text-xs text-emerald-300/80 mt-0.5">
                  Skipped {appendResult.skippedCount} existing chapter
                  {appendResult.skippedCount === 1 ? '' : 's'} · Total chapters:{' '}
                  {appendResult.totalChapters}. Your reading progress and bookmarks are intact.
                </p>
              </div>
            </div>
          )}

          {/* Parsed preview + editable metadata for new book */}
          {mode === 'new' && preview && (
            <div className="space-y-5">
              <div className="flex flex-col sm:flex-row gap-5">
                {/* Cover preview + swap */}
                <div className="w-32 shrink-0 mx-auto sm:mx-0">
                  <div className="aspect-[2/3] rounded-xl overflow-hidden border border-[#2c2c3d] bg-[#1a1a23]">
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
                    onClick={() => coverInputRef.current?.click()}
                    className="mt-2 w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#22222f] hover:bg-[#2c2c3d] border border-[#303044] px-2.5 py-1.5 text-[11px] font-medium text-[#d0d0de] transition cursor-pointer"
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    Change Cover
                  </button>
                </div>

                {/* Metadata fields */}
                <div className="flex-1 space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-[#9ca3af] mb-1">Title</label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      className="w-full rounded-lg bg-[#1c1c26] border border-[#2c2c3d] focus:border-[#7c5cff] focus:outline-none px-3 py-2 text-sm text-white"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-[#9ca3af] mb-1">Author</label>
                      <input
                        type="text"
                        value={author}
                        onChange={(e) => setAuthor(e.target.value)}
                        className="w-full rounded-lg bg-[#1c1c26] border border-[#2c2c3d] focus:border-[#7c5cff] focus:outline-none px-3 py-2 text-sm text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#9ca3af] mb-1">Format</label>
                      <select
                        value={contentType}
                        onChange={(e) => setContentType(e.target.value as ContentType)}
                        className="w-full rounded-lg bg-[#1c1c26] border border-[#2c2c3d] focus:border-[#7c5cff] focus:outline-none px-3 py-2 text-sm text-white"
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
                      <label className="block text-xs font-medium text-[#9ca3af] mb-1">Shelf</label>
                      <select
                        value={status}
                        onChange={(e) => setStatus(e.target.value as ReadingStatus)}
                        className="w-full rounded-lg bg-[#1c1c26] border border-[#2c2c3d] focus:border-[#7c5cff] focus:outline-none px-3 py-2 text-sm text-white"
                      >
                        <option value="reading">Reading</option>
                        <option value="plan_to_read">Plan to Read</option>
                        <option value="completed">Completed</option>
                        <option value="on_hold">On Hold</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#9ca3af] mb-1">
                        Tags (comma-separated)
                      </label>
                      <input
                        type="text"
                        value={tagsInput}
                        onChange={(e) => setTagsInput(e.target.value)}
                        placeholder="Fantasy, Martial Arts, Xianxia"
                        className="w-full rounded-lg bg-[#1c1c26] border border-[#2c2c3d] focus:border-[#7c5cff] focus:outline-none px-3 py-2 text-sm text-white"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#9ca3af] mb-1">Synopsis</label>
                <textarea
                  rows={3}
                  value={synopsis}
                  onChange={(e) => setSynopsis(e.target.value)}
                  placeholder="Optional book description…"
                  className="w-full rounded-lg bg-[#1c1c26] border border-[#2c2c3d] focus:border-[#7c5cff] focus:outline-none px-3 py-2 text-sm text-white resize-none"
                />
              </div>

              {/* Detected chapters summary */}
              <div className="rounded-xl bg-[#1a1a23] border border-[#272736] p-4">
                <div className="flex items-center justify-between text-xs mb-2.5">
                  <span className="font-semibold text-white">
                    Detected {preview.chapterCount} chapter{preview.chapterCount === 1 ? '' : 's'}
                  </span>
                  {preview.totalWords > 0 && (
                    <span className="text-[#8d8d9e]">
                      {preview.totalWords.toLocaleString()} words
                    </span>
                  )}
                </div>
                <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
                  {preview.sampleChapters.map((ch) => (
                    <div
                      key={ch.chapterNumber}
                      className="flex items-center justify-between text-xs py-1 px-2 rounded bg-[#14141b] text-[#c7c7d6]"
                    >
                      <span className="truncate pr-3">
                        <span className="text-[#7c7c92] mr-2">#{ch.chapterNumber}</span>
                        {ch.title}
                      </span>
                      <span className="text-[#7c7c92] shrink-0">{ch.readTimeMinutes} min</span>
                    </div>
                  ))}
                  {preview.chapterCount > preview.sampleChapters.length && (
                    <p className="text-[11px] text-[#7c7c92] text-center pt-1">
                      + {preview.chapterCount - preview.sampleChapters.length} more chapters
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-[#242432] bg-[#121218]">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg px-4 py-2 text-sm font-medium text-[#b4b4c4] hover:text-white hover:bg-[#222230] transition cursor-pointer"
          >
            {appendResult ? 'Done' : 'Cancel'}
          </button>
          {!appendResult && (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || parsing || files.length === 0 || (mode === 'new' && !preview)}
              className="inline-flex items-center gap-2 rounded-lg bg-[#7c5cff] hover:bg-[#6b48ff] disabled:opacity-45 px-5 py-2 text-sm font-semibold text-white shadow-lg shadow-[#7c5cff]/20 transition cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {mode === 'append' ? 'Appending…' : 'Importing…'}
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4" />
                  {mode === 'append' ? 'Append New Chapters' : 'Import to Library'}
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
