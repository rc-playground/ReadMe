import { useMemo, useRef, useState } from 'react';
import {
  ArrowDownUp,
  ArrowLeft,
  Bookmark as BookmarkIcon,
  Calendar,
  Check,
  Clock,
  Edit3,
  ImagePlus,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { deleteBookById, searchBookChapters } from '../api';
import type { Book, Bookmark, Chapter, ContentType, ReadingStatus, SearchMatch } from '../types';
import { CONTENT_TYPE_LABELS, STATUS_LABELS, formatShortDate } from '../types';
import { BookCover } from './BookCover';

interface BookDetailViewProps {
  book: Book;
  chapters: Chapter[];
  chaptersLoading: boolean;
  bookmarks: Bookmark[];
  onBack: () => void;
  onOpenChapter: (chapter: Chapter) => void;
  onOpenAppend: () => void;
  onUpdateBook: (
    bookId: string,
    updates: Partial<Pick<Book, 'title' | 'author' | 'synopsis' | 'contentType' | 'status' | 'tags' | 'coverDataUrl'>>
  ) => Promise<void>;
  onDeleteBookmark: (bookmarkId: string) => Promise<void>;
  onDeletedBook: () => void;
}

export function BookDetailView({
  book,
  chapters,
  chaptersLoading,
  bookmarks,
  onBack,
  onOpenChapter,
  onOpenAppend,
  onUpdateBook,
  onDeleteBookmark,
  onDeletedBook,
}: BookDetailViewProps) {
  const [activeTab, setActiveTab] = useState<'chapters' | 'search' | 'bookmarks'>('chapters');
  const [chapterOrder, setChapterOrder] = useState<'asc' | 'desc'>('asc');
  const [chapterFilter, setChapterFilter] = useState('');

  // In-book full-text search
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchMatch[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Edit metadata modal
  const [editing, setEditing] = useState(false);
  const [savingMeta, setSavingMeta] = useState(false);
  const [editTitle, setEditTitle] = useState(book.title);
  const [editAuthor, setEditAuthor] = useState(book.author);
  const [editSynopsis, setEditSynopsis] = useState(book.synopsis);
  const [editType, setEditType] = useState<ContentType>(book.contentType);
  const [editTags, setEditTags] = useState((book.tags || []).join(', '));
  const [editCover, setEditCover] = useState(book.coverDataUrl);
  const coverInputRef = useRef<HTMLInputElement>(null);

  // Delete confirmation
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const sortedChapters = useMemo(() => {
    const q = chapterFilter.trim().toLowerCase();
    const list = chapters.filter((ch) => {
      if (!q) return true;
      return ch.title.toLowerCase().includes(q) || String(ch.chapterNumber).includes(q);
    });
    return [...list].sort((a, b) =>
      chapterOrder === 'asc'
        ? a.chapterNumber - b.chapterNumber
        : b.chapterNumber - a.chapterNumber
    );
  }, [chapters, chapterOrder, chapterFilter]);

  const resumeChapter = useMemo(() => {
    if (chapters.length === 0) return null;
    if (book.currentChapterNumber > 0) {
      const exact = chapters.find((c) => c.chapterNumber === book.currentChapterNumber);
      if (exact) return exact;
    }
    return chapters[0];
  }, [chapters, book.currentChapterNumber]);

  const progressPct =
    book.chapterCount > 0
      ? Math.min(100, Math.round((book.currentChapterNumber / book.chapterCount) * 100))
      : 0;

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (searchQuery.trim().length < 2) return;
    setSearching(true);
    setSearchError(null);
    try {
      const matches = await searchBookChapters(
        book.id,
        searchQuery.trim(),
        Boolean(book.driveSearchIndexFileId)
      );
      setSearchResults(matches);
    } catch (err: unknown) {
      setSearchError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setSearching(false);
    }
  };

  const handleSaveMeta = async () => {
    setSavingMeta(true);
    try {
      await onUpdateBook(book.id, {
        title: editTitle.trim() || book.title,
        author: editAuthor.trim() || 'Unknown Author',
        synopsis: editSynopsis.trim(),
        contentType: editType,
        tags: editTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 20),
        coverDataUrl: editCover,
      });
      setEditing(false);
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeleteBook = async () => {
    setDeleting(true);
    try {
      await deleteBookById(book.id);
      onDeletedBook();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
      {/* Back button */}
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 text-sm text-[#9ca3af] hover:text-white transition cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" />
        Back to Library
      </button>

      {/* Book Hero */}
      <div className="relative rounded-2xl overflow-hidden border border-[#262635] bg-[#15151d] p-6 sm:p-8 shadow-xl">
        {book.coverDataUrl && (
          <div
            className="pointer-events-none absolute inset-0 bg-cover bg-center opacity-10 blur-2xl scale-110"
            style={{ backgroundImage: `url(${book.coverDataUrl})` }}
          />
        )}
        <div className="relative flex flex-col md:flex-row gap-7">
          <div className="w-40 sm:w-48 aspect-[2/3] rounded-xl overflow-hidden border border-white/10 shadow-2xl shrink-0 mx-auto md:mx-0">
            <BookCover
              title={book.title}
              author={book.author}
              coverDataUrl={book.coverDataUrl}
              contentType={book.contentType}
            />
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full bg-[#7c5cff]/20 border border-[#7c5cff]/35 px-2.5 py-0.5 font-medium text-[#c4b5fd]">
                {CONTENT_TYPE_LABELS[book.contentType]}
              </span>
              <span className="rounded-full bg-[#222230] px-2.5 py-0.5 text-[#b4b4c5]">
                {book.chapterCount} Chapter{book.chapterCount === 1 ? '' : 's'}
              </span>
              {book.totalWords > 0 && (
                <span className="rounded-full bg-[#222230] px-2.5 py-0.5 text-[#b4b4c5]">
                  {book.totalWords.toLocaleString()} words
                </span>
              )}
            </div>

            <h1 className="mt-3 text-2xl sm:text-3xl font-bold text-white tracking-tight">
              {book.title}
            </h1>
            <p className="mt-1 text-sm text-[#9ca3af]">by {book.author}</p>

            {book.tags?.length > 0 && (
              <div className="mt-3.5 flex flex-wrap gap-1.5">
                {book.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-md bg-[#1f1f2b] border border-[#2d2d3e] px-2.5 py-0.5 text-xs text-[#c0c0d2]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}

            {book.synopsis && (
              <p className="mt-4 text-sm text-[#b8b8c8] leading-relaxed whitespace-pre-line">
                {book.synopsis}
              </p>
            )}

            {/* Progress */}
            <div className="mt-5 max-w-md">
              <div className="flex items-center justify-between text-xs text-[#9ca3af] mb-1.5">
                <span>
                  {book.currentChapterNumber > 0
                    ? `On Chapter ${book.currentChapterNumber} of ${book.chapterCount}`
                    : 'Not started yet'}
                </span>
                <span className="font-medium text-[#c4b5fd]">{progressPct}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-[#242433] overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#7c5cff] to-[#a78bfa]"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            {/* Primary & Secondary Actions */}
            <div className="mt-6 flex flex-wrap items-center gap-3">
              {resumeChapter && (
                <button
                  type="button"
                  onClick={() => onOpenChapter(resumeChapter)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#7c5cff] hover:bg-[#6b48ff] px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-[#7c5cff]/25 transition cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  {book.currentChapterNumber > 0
                    ? `Continue Chapter ${book.currentChapterNumber}`
                    : 'Start Chapter 1'}
                </button>
              )}

              <select
                value={book.status}
                onChange={(e) => onUpdateBook(book.id, { status: e.target.value as ReadingStatus })}
                aria-label="Reading status"
                className="rounded-xl bg-[#20202d] border border-[#323246] focus:border-[#7c5cff] focus:outline-none px-3.5 py-2.5 text-sm font-medium text-white cursor-pointer"
              >
                {Object.entries(STATUS_LABELS).map(([val, label]) => (
                  <option key={val} value={val}>
                    Shelf: {label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={onOpenAppend}
                className="inline-flex items-center gap-2 rounded-xl bg-[#20202d] hover:bg-[#2a2a3b] border border-[#323246] px-4 py-2.5 text-sm font-medium text-[#e4e4ee] transition cursor-pointer"
              >
                <RefreshCw className="w-4 h-4 text-[#a78bfa]" />
                Update / Add Chapters
              </button>

              <button
                type="button"
                onClick={() => {
                  setEditTitle(book.title);
                  setEditAuthor(book.author);
                  setEditSynopsis(book.synopsis);
                  setEditType(book.contentType);
                  setEditTags((book.tags || []).join(', '));
                  setEditCover(book.coverDataUrl);
                  setEditing(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1c1c27] hover:bg-[#262635] border border-[#2d2d3f] px-3.5 py-2.5 text-sm text-[#c4c4d4] transition cursor-pointer"
              >
                <Edit3 className="w-4 h-4" />
                Edit
              </button>

              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1c1c27] hover:bg-rose-500/15 border border-[#2d2d3f] hover:border-rose-500/35 px-3.5 py-2.5 text-sm text-[#a1a1b5] hover:text-rose-300 transition cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Tabs: Chapters / In-Book Search / Bookmarks */}
      <div className="space-y-4">
        <div className="flex items-center gap-2 border-b border-[#242433]">
          <button
            type="button"
            onClick={() => setActiveTab('chapters')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition cursor-pointer ${
              activeTab === 'chapters'
                ? 'border-[#8b6cff] text-white'
                : 'border-transparent text-[#8d8d9e] hover:text-white'
            }`}
          >
            Chapters ({chapters.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('search')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition cursor-pointer inline-flex items-center gap-1.5 ${
              activeTab === 'search'
                ? 'border-[#8b6cff] text-white'
                : 'border-transparent text-[#8d8d9e] hover:text-white'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            Search in Book
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('bookmarks')}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition cursor-pointer inline-flex items-center gap-1.5 ${
              activeTab === 'bookmarks'
                ? 'border-[#8b6cff] text-white'
                : 'border-transparent text-[#8d8d9e] hover:text-white'
            }`}
          >
            <BookmarkIcon className="w-3.5 h-3.5" />
            Bookmarks &amp; Notes ({bookmarks.length})
          </button>
        </div>

        {/* Chapters Tab */}
        {activeTab === 'chapters' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-full sm:w-72">
                <Search className="w-4 h-4 text-[#7c7c92] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={chapterFilter}
                  onChange={(e) => setChapterFilter(e.target.value)}
                  placeholder="Jump to chapter number or title…"
                  className="w-full rounded-lg bg-[#16161e] border border-[#272736] focus:border-[#7c5cff] focus:outline-none pl-9 pr-3 py-2 text-xs text-white placeholder-[#717186]"
                />
              </div>

              <button
                type="button"
                onClick={() => setChapterOrder(chapterOrder === 'asc' ? 'desc' : 'asc')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#181822] hover:bg-[#222230] border border-[#282838] px-3 py-2 text-xs font-medium text-[#d4d4e2] transition cursor-pointer"
              >
                <ArrowDownUp className="w-3.5 h-3.5 text-[#a78bfa]" />
                {chapterOrder === 'asc' ? 'Oldest First (Ch. 1 → End)' : 'Newest First'}
              </button>
            </div>

            {chaptersLoading ? (
              <div className="py-12 flex justify-center text-[#9ca3af]">
                <Loader2 className="w-6 h-6 animate-spin" />
              </div>
            ) : sortedChapters.length === 0 ? (
              <div className="rounded-xl bg-[#15151c] border border-[#242432] p-10 text-center text-sm text-[#8d8d9e]">
                No chapters match your filter.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {sortedChapters.map((ch) => {
                  const isCurrent = ch.chapterNumber === book.currentChapterNumber;
                  const isRead =
                    book.currentChapterNumber > 0 && ch.chapterNumber < book.currentChapterNumber;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => onOpenChapter(ch)}
                      className={`flex items-center justify-between gap-3 rounded-xl px-4 py-3.5 text-left border transition cursor-pointer ${
                        isCurrent
                          ? 'bg-[#7c5cff]/15 border-[#7c5cff]/50 text-white'
                          : isRead
                            ? 'bg-[#131319] border-[#20202c] text-[#84849a] hover:bg-[#1a1a24] hover:text-white'
                            : 'bg-[#16161f] border-[#252534] text-[#e6e6f0] hover:bg-[#1e1e2a] hover:border-[#393952]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-xs font-semibold shrink-0 ${
                              isCurrent ? 'text-[#c4b5fd]' : 'text-[#7f7f96]'
                            }`}
                          >
                            Ch. {ch.chapterNumber}
                          </span>
                          <span className="text-sm font-medium truncate">{ch.title}</span>
                        </div>
                        <div className="mt-1 flex items-center gap-3 text-[11px] text-[#7a7a90]">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {ch.readTimeMinutes} min read
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="w-3 h-3" />
                            {formatShortDate(ch.addedAt)}
                          </span>
                        </div>
                      </div>
                      {isCurrent ? (
                        <span className="rounded-full bg-[#7c5cff] px-2 py-0.5 text-[10px] font-semibold text-white shrink-0">
                          Reading
                        </span>
                      ) : isRead ? (
                        <Check className="w-4 h-4 text-emerald-400/70 shrink-0" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Search Tab */}
        {activeTab === 'search' && (
          <div className="space-y-4">
            <form onSubmit={handleSearch} className="flex gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-[#7c7c92] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search a character name, sect, place, or quote across all chapters…"
                  className="w-full rounded-xl bg-[#16161e] border border-[#282838] focus:border-[#7c5cff] focus:outline-none pl-10 pr-4 py-2.5 text-sm text-white placeholder-[#717186]"
                />
              </div>
              <button
                type="submit"
                disabled={searching || searchQuery.trim().length < 2}
                className="rounded-xl bg-[#7c5cff] hover:bg-[#6b48ff] disabled:opacity-50 px-5 py-2.5 text-sm font-semibold text-white transition cursor-pointer"
              >
                {searching ? 'Searching…' : 'Search'}
              </button>
            </form>

            {searchError && (
              <div className="rounded-xl bg-rose-500/10 border border-rose-500/25 p-3.5 text-xs text-rose-300">
                {searchError}
              </div>
            )}

            {searchResults && (
              <div className="space-y-2.5">
                <p className="text-xs text-[#8d8d9e]">
                  Found {searchResults.length} matching chapter
                  {searchResults.length === 1 ? '' : 's'}
                </p>
                {searchResults.map((match) => {
                  const chObj = chapters.find((c) => c.id === match.chapterId);
                  return (
                    <button
                      key={match.chapterId}
                      type="button"
                      onClick={() => chObj && onOpenChapter(chObj)}
                      className="w-full text-left rounded-xl bg-[#16161f] hover:bg-[#1e1e2b] border border-[#252534] p-4 transition cursor-pointer"
                    >
                      <div className="flex items-center gap-2 text-sm font-semibold text-white">
                        <span className="text-[#a78bfa]">Ch. {match.chapterNumber}</span>
                        <span>{match.title}</span>
                      </div>
                      <p className="mt-1.5 text-xs text-[#a1a1b5] leading-relaxed">
                        {match.snippet}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Bookmarks Tab */}
        {activeTab === 'bookmarks' && (
          <div className="space-y-3">
            {bookmarks.length === 0 ? (
              <div className="rounded-xl bg-[#15151c] border border-[#242432] p-10 text-center text-sm text-[#8d8d9e]">
                No bookmarks or notes in this book yet. Click the bookmark icon while reading any
                chapter to save one.
              </div>
            ) : (
              bookmarks.map((bm) => {
                const chObj = chapters.find((c) => c.id === bm.chapterId);
                return (
                  <div
                    key={bm.id}
                    className="rounded-xl bg-[#16161f] border border-[#252534] p-4 flex items-start justify-between gap-4"
                  >
                    <button
                      type="button"
                      onClick={() => chObj && onOpenChapter(chObj)}
                      className="text-left flex-1 min-w-0 cursor-pointer group"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[#a78bfa]">
                          Chapter {bm.chapterNumber}
                        </span>
                        <span className="text-sm font-medium text-white group-hover:text-[#c4b5fd] truncate">
                          {bm.chapterTitle}
                        </span>
                      </div>
                      {bm.excerpt && (
                        <blockquote className="mt-2 pl-3 border-l-2 border-[#7c5cff]/50 text-xs italic text-[#a8a8bc]">
                          &ldquo;{bm.excerpt}&rdquo;
                        </blockquote>
                      )}
                      {bm.note && (
                        <p className="mt-2 text-xs text-[#d4d4e2] leading-relaxed">{bm.note}</p>
                      )}
                      <p className="mt-2 text-[11px] text-[#75758a]">
                        Saved {formatShortDate(bm.updatedAt || bm.createdAt)}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteBookmark(bm.id)}
                      className="p-1.5 rounded-lg text-[#7a7a90] hover:text-rose-400 hover:bg-rose-500/10 transition cursor-pointer"
                      title="Delete bookmark"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Edit Metadata Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-[#16161e] border border-[#2a2a3a] shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#242432]">
              <h3 className="text-sm font-semibold text-white">Edit Book Details</h3>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="p-1 rounded-lg text-[#8d8d9e] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5 max-h-[75vh] overflow-y-auto">
              <div className="flex items-center gap-4">
                <div className="w-20 aspect-[2/3] rounded-lg overflow-hidden border border-[#2c2c3d] shrink-0">
                  <BookCover
                    title={editTitle}
                    coverDataUrl={editCover}
                    contentType={editType}
                  />
                </div>
                <div className="space-y-2">
                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f || f.size > 350 * 1024) return;
                      const r = new FileReader();
                      r.onload = () => typeof r.result === 'string' && setEditCover(r.result);
                      r.readAsDataURL(f);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => coverInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#232332] hover:bg-[#2d2d40] px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    Upload Cover (&lt;350 KB)
                  </button>
                  {editCover && (
                    <button
                      type="button"
                      onClick={() => setEditCover('')}
                      className="block text-[11px] text-rose-300 hover:underline cursor-pointer"
                    >
                      Remove cover
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs text-[#9ca3af] mb-1">Title</label>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full rounded-lg bg-[#1d1d28] border border-[#2e2e40] px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[#9ca3af] mb-1">Author</label>
                  <input
                    type="text"
                    value={editAuthor}
                    onChange={(e) => setEditAuthor(e.target.value)}
                    className="w-full rounded-lg bg-[#1d1d28] border border-[#2e2e40] px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#9ca3af] mb-1">Format</label>
                  <select
                    value={editType}
                    onChange={(e) => setEditType(e.target.value as ContentType)}
                    className="w-full rounded-lg bg-[#1d1d28] border border-[#2e2e40] px-3 py-2 text-sm text-white"
                  >
                    <option value="webnovel">Web Novel</option>
                    <option value="ebook">Ebook</option>
                    <option value="manga">Manga</option>
                    <option value="webtoon">Webtoon</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs text-[#9ca3af] mb-1">Tags (comma-separated)</label>
                <input
                  type="text"
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                  className="w-full rounded-lg bg-[#1d1d28] border border-[#2e2e40] px-3 py-2 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-[#9ca3af] mb-1">Synopsis</label>
                <textarea
                  rows={4}
                  value={editSynopsis}
                  onChange={(e) => setEditSynopsis(e.target.value)}
                  className="w-full rounded-lg bg-[#1d1d28] border border-[#2e2e40] px-3 py-2 text-sm text-white resize-none"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2.5 px-5 py-3.5 border-t border-[#242432] bg-[#121218]">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded-lg px-4 py-2 text-xs font-medium text-[#b4b4c4] hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveMeta}
                disabled={savingMeta}
                className="rounded-lg bg-[#7c5cff] hover:bg-[#6b48ff] px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                {savingMeta ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl bg-[#16161e] border border-[#2a2a3a] p-6 space-y-4 shadow-2xl">
            <h3 className="text-base font-semibold text-white">Remove &ldquo;{book.title}&rdquo;?</h3>
            <p className="text-xs text-[#9ca3af] leading-relaxed">
              This removes the book ({book.chapterCount} chapters) and its bookmarks from your
              ReadMe library. Your files in Google Drive will stay untouched.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                disabled={deleting}
                className="rounded-lg px-4 py-2 text-xs font-medium text-[#b4b4c4] hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteBook}
                disabled={deleting}
                className="rounded-lg bg-rose-600 hover:bg-rose-500 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                {deleting ? 'Removing…' : 'Remove from Library'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
