import { useMemo, useRef, useState } from 'react';
import {
  ArrowDownUp,
  ArrowLeft,
  Bookmark as BookmarkIcon,
  Check,
  ChevronRight,
  Edit3,
  ImagePlus,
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
import { ModalDialog } from './ModalDialog';

export type BookDetailTab = 'chapters' | 'search' | 'bookmarks';

interface BookDetailViewProps {
  book: Book;
  chapters: Chapter[];
  chaptersLoading: boolean;
  bookmarks: Bookmark[];
  activeTab: BookDetailTab;
  onChangeTab: (tab: BookDetailTab) => void;
  onBack: () => void;
  onOpenChapter: (chapter: Chapter) => void;
  onOpenAppend: () => void;
  onUpdateBook: (
    bookId: string,
    updates: Partial<
      Pick<Book, 'title' | 'author' | 'synopsis' | 'contentType' | 'status' | 'tags' | 'coverDataUrl'>
    >
  ) => Promise<void>;
  onDeleteBookmark: (bookmarkId: string) => Promise<void>;
  onDeletedBook: () => void;
  canManage?: boolean;
}

const CHAPTERS_PAGE_SIZE = 60;

export function BookDetailView({
  book,
  chapters,
  chaptersLoading,
  bookmarks,
  activeTab,
  onChangeTab,
  onBack,
  onOpenChapter,
  onOpenAppend,
  onUpdateBook,
  onDeleteBookmark,
  onDeletedBook,
  canManage = false,
}: BookDetailViewProps) {
  const [chapterOrder, setChapterOrder] = useState<'asc' | 'desc'>('asc');
  const [chapterFilter, setChapterFilter] = useState('');
  const [visibleChaptersCount, setVisibleChaptersCount] = useState(CHAPTERS_PAGE_SIZE);
  const [synopsisExpanded, setSynopsisExpanded] = useState(false);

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
  const [coverError, setCoverError] = useState<string | null>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  // Delete confirmation modal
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

  const displayedChapters = chapterFilter.trim()
    ? sortedChapters
    : sortedChapters.slice(0, visibleChaptersCount);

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

  const longSynopsis = (book.synopsis || '').length > 260;

  return (
    <div className="max-w-[1536px] mx-auto px-5 py-7 space-y-8">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 text-sm text-[var(--fg-muted)] hover:text-[var(--fg)] transition cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" />
        Back to library
      </button>

      {/* Fenrir Realm Novel Detail Hero */}
      <section className="relative rounded-xl overflow-hidden border border-[var(--border)] bg-[var(--surface)]">
        {book.coverDataUrl && (
          <div
            className="pointer-events-none absolute inset-0 bg-cover bg-center opacity-15 blur-2xl scale-110"
            style={{ backgroundImage: `url(${book.coverDataUrl})` }}
          />
        )}
        <div className="pointer-events-none absolute inset-0 bg-[var(--surface)]/80" />

        <div className="relative p-6 sm:p-8 flex flex-col md:flex-row gap-7">
          <div className="w-40 sm:w-48 aspect-[2/3] rounded-lg overflow-hidden border border-[var(--border)] shrink-0 mx-auto md:mx-0 bg-[var(--surface-elevated)]">
            <BookCover
              title={book.title}
              author={book.author}
              coverDataUrl={book.coverDataUrl}
              contentType={book.contentType}
            />
          </div>

          <div className="flex-1 min-w-0">
            <h1 className="text-2xl sm:text-3xl font-semibold text-[var(--fg)] tracking-tight">
              {book.title}
            </h1>
            <p className="mt-1 text-sm text-[var(--fg-muted)]">
              by <span className="text-[var(--accent-link)]">{book.author}</span>
            </p>

            {/* Plain metadata row without dot separators */}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[var(--fg-muted)] tabular-nums">
              <span>{CONTENT_TYPE_LABELS[book.contentType]}</span>
              <span>
                {book.chapterCount} {book.chapterCount === 1 ? 'chapter' : 'chapters'}
              </span>
              {book.totalWords > 0 && <span>{book.totalWords.toLocaleString()} words</span>}
            </div>

            {book.tags?.length > 0 && (
              <div className="mt-3.5 flex flex-wrap gap-1.5">
                {book.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-md bg-[var(--surface-elevated)] px-2.5 py-1 text-xs text-[var(--fg-secondary)]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}

            {book.synopsis && (
              <div className="mt-4">
                <p
                  className={`text-sm text-[var(--fg-secondary)] leading-relaxed whitespace-pre-line ${
                    longSynopsis && !synopsisExpanded ? 'line-clamp-3' : ''
                  }`}
                >
                  {book.synopsis}
                </p>
                {longSynopsis && (
                  <button
                    type="button"
                    onClick={() => setSynopsisExpanded((v) => !v)}
                    className="mt-1.5 text-xs font-medium text-[var(--accent-link)] hover:underline cursor-pointer"
                  >
                    {synopsisExpanded ? 'Show less' : 'Show more'}
                  </button>
                )}
              </div>
            )}

            {/* Reading progress */}
            <div className="mt-5 max-w-md">
              <div className="flex items-center justify-between text-xs text-[var(--fg-muted)] mb-1.5 tabular-nums">
                <span>
                  {book.currentChapterNumber > 0
                    ? `Chapter ${book.currentChapterNumber} of ${book.chapterCount}`
                    : 'Not started'}
                </span>
                <span>{progressPct}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--surface-elevated)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--primary)] transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            {/* Action bar: single filled primary CTA */}
            <div className="mt-6 flex flex-wrap items-center gap-2.5">
              {resumeChapter && (
                <button
                  type="button"
                  onClick={() => onOpenChapter(resumeChapter)}
                  className="inline-flex items-center gap-2 h-10 rounded-md bg-[var(--primary)] hover:bg-[var(--primary-hover)] px-5 text-sm font-semibold text-[var(--primary-fg)] transition cursor-pointer"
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
                aria-label="Reading shelf"
                className="h-10 rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none px-3 text-sm font-medium text-[var(--fg)] cursor-pointer"
              >
                {Object.entries(STATUS_LABELS).map(([val, label]) => (
                  <option key={val} value={val}>
                    {label}
                  </option>
                ))}
              </select>

              {canManage && (
                <>
                  <button
                    type="button"
                    onClick={onOpenAppend}
                    className="inline-flex items-center gap-2 h-10 rounded-md bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] border border-[var(--input-border)] px-3.5 text-sm font-medium text-[var(--fg)] transition cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Add chapters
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
                      setCoverError(null);
                      setEditing(true);
                    }}
                    className="inline-flex items-center gap-1.5 h-10 rounded-md bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] border border-[var(--input-border)] px-3.5 text-sm font-medium text-[var(--fg)] transition cursor-pointer"
                  >
                    <Edit3 className="w-4 h-4" />
                    Edit
                  </button>

                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex items-center justify-center w-10 h-10 rounded-md bg-[var(--surface-elevated)] hover:bg-[var(--destructive)]/15 border border-[var(--input-border)] hover:border-[var(--destructive)]/40 text-[var(--fg-muted)] hover:text-[var(--destructive)] transition cursor-pointer"
                    title="Delete book"
                    aria-label="Delete book"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Fenrir Realm 3-Tab Switcher (URL-synced) */}
      <section className="space-y-5">
        <div className="flex items-center gap-1 border-b border-[var(--border)]" role="tablist">
          {(
            [
              ['chapters', `Chapters (${chapters.length})`, null],
              ['search', 'Search', Search],
              ['bookmarks', `Bookmarks (${bookmarks.length})`, BookmarkIcon],
            ] as const
          ).map(([id, label, Icon]) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onChangeTab(id)}
                className={`px-4 py-2.5 text-sm font-medium border-b-2 transition cursor-pointer inline-flex items-center gap-1.5 -mb-px ${
                  active
                    ? 'border-[var(--primary)] text-[var(--fg)]'
                    : 'border-transparent text-[var(--fg-muted)] hover:text-[var(--fg)]'
                }`}
              >
                {Icon && <Icon className="w-3.5 h-3.5" />}
                {label}
              </button>
            );
          })}
        </div>

        {/* Chapters Tab (Fenrir 3-Column Chapter Grid) */}
        {activeTab === 'chapters' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-full sm:w-80">
                <Search className="w-4 h-4 text-[var(--fg-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={chapterFilter}
                  onChange={(e) => setChapterFilter(e.target.value)}
                  placeholder="Search chapter number or title…"
                  aria-label="Search chapters"
                  className="w-full h-9 rounded-md bg-[var(--surface)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none pl-9 pr-3 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)]"
                />
              </div>

              <button
                type="button"
                onClick={() => setChapterOrder(chapterOrder === 'asc' ? 'desc' : 'asc')}
                className="inline-flex items-center gap-1.5 h-9 rounded-md bg-[var(--surface)] hover:bg-[var(--surface-elevated)] border border-[var(--input-border)] px-3 text-xs font-medium text-[var(--fg-secondary)] transition cursor-pointer"
              >
                <ArrowDownUp className="w-3.5 h-3.5" />
                {chapterOrder === 'asc' ? 'Oldest first' : 'Newest first'}
              </button>
            </div>

            {chaptersLoading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {Array.from({ length: 9 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-16 rounded-lg bg-[var(--surface)] border border-[var(--border)] animate-pulse"
                  />
                ))}
              </div>
            ) : displayedChapters.length === 0 ? (
              <div className="rounded-lg bg-[var(--surface)] border border-[var(--border)] p-10 text-center text-sm text-[var(--fg-muted)]">
                No chapters match your search.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {displayedChapters.map((ch) => {
                    const isCurrent = ch.chapterNumber === book.currentChapterNumber;
                    const isRead =
                      book.currentChapterNumber > 0 && ch.chapterNumber < book.currentChapterNumber;
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => onOpenChapter(ch)}
                        className={`flex items-center justify-between gap-3 rounded-lg px-3.5 py-3 text-left border transition cursor-pointer group ${
                          isCurrent
                            ? 'bg-[var(--primary)]/10 border-[var(--primary)] text-[var(--fg)]'
                            : isRead
                              ? 'bg-[var(--surface-subtle)] border-[var(--border)] text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)]'
                              : 'bg-[var(--surface)] border-[var(--border)] text-[var(--fg)] hover:bg-[var(--surface-elevated)]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-xs font-semibold shrink-0 tabular-nums ${
                                isCurrent ? 'text-[var(--accent-link)]' : 'text-[var(--fg-muted)]'
                              }`}
                            >
                              Ch. {ch.chapterNumber}
                            </span>
                            <span className="text-sm font-medium truncate">{ch.title}</span>
                          </div>
                          <div className="mt-1 flex items-center gap-3 text-xs text-[var(--fg-muted)] tabular-nums">
                            <span>{ch.readTimeMinutes} min</span>
                            <span>{formatShortDate(ch.addedAt)}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isCurrent ? (
                            <span className="rounded bg-[var(--primary)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--primary-fg)]">
                              Current
                            </span>
                          ) : isRead ? (
                            <Check className="w-4 h-4 text-[var(--fg-muted)]" />
                          ) : null}
                          <ChevronRight className="w-4 h-4 text-[var(--fg-muted)] group-hover:text-[var(--fg)]" />
                        </div>
                      </button>
                    );
                  })}
                </div>

                {!chapterFilter.trim() && visibleChaptersCount < sortedChapters.length && (
                  <div className="pt-2 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setVisibleChaptersCount((c) => c + CHAPTERS_PAGE_SIZE)}
                      className="rounded-md border border-[var(--input-border)] bg-[var(--surface)] hover:bg-[var(--surface-elevated)] px-5 py-2 text-sm font-medium text-[var(--fg)] transition cursor-pointer"
                    >
                      Show more ({sortedChapters.length - visibleChaptersCount} remaining)
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Search Tab */}
        {activeTab === 'search' && (
          <div className="space-y-4">
            <form onSubmit={handleSearch} className="flex gap-2.5 max-w-2xl">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-[var(--fg-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search text across all chapters…"
                  aria-label="Search text in book"
                  className="w-full h-10 rounded-md bg-[var(--surface)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none pl-9 pr-3 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)]"
                />
              </div>
              <button
                type="submit"
                disabled={searching || searchQuery.trim().length < 2}
                className="h-10 rounded-md bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] border border-[var(--input-border)] disabled:opacity-50 px-4 text-sm font-medium text-[var(--fg)] transition cursor-pointer"
              >
                {searching ? 'Searching…' : 'Search book'}
              </button>
            </form>

            {searchError && (
              <div
                role="alert"
                className="rounded-md bg-[var(--destructive)]/10 border border-[var(--destructive)]/25 px-3.5 py-2.5 text-xs text-[var(--destructive)]"
              >
                {searchError}
              </div>
            )}

            {searchResults && (
              <div className="space-y-2.5">
                <p className="text-xs text-[var(--fg-muted)]">
                  {searchResults.length}{' '}
                  {searchResults.length === 1 ? 'matching chapter' : 'matching chapters'}
                </p>
                {searchResults.map((match) => {
                  const chObj = chapters.find((c) => c.id === match.chapterId);
                  return (
                    <button
                      key={match.chapterId}
                      type="button"
                      onClick={() => chObj && onOpenChapter(chObj)}
                      className="w-full text-left rounded-lg bg-[var(--surface)] hover:bg-[var(--surface-elevated)] border border-[var(--border)] p-4 transition cursor-pointer flex items-start justify-between gap-4 group"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--fg)]">
                          <span className="text-[var(--accent-link)] tabular-nums">
                            Ch. {match.chapterNumber}
                          </span>
                          <span className="truncate">{match.title}</span>
                        </div>
                        <p className="mt-1.5 text-xs text-[var(--fg-secondary)] leading-relaxed">
                          {match.snippet}
                        </p>
                      </div>
                      <ChevronRight className="w-4 h-4 text-[var(--fg-muted)] group-hover:text-[var(--fg)] shrink-0 mt-0.5" />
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
              <div className="rounded-lg bg-[var(--surface)] border border-[var(--border)] p-10 text-center text-sm text-[var(--fg-muted)]">
                Save bookmarks and notes while reading to jump back to key passages here.
              </div>
            ) : (
              bookmarks.map((bm) => {
                const chObj = chapters.find((c) => c.id === bm.chapterId);
                return (
                  <div
                    key={bm.id}
                    className="rounded-lg bg-[var(--surface)] border border-[var(--border)] p-4 flex items-start justify-between gap-4"
                  >
                    <button
                      type="button"
                      onClick={() => chObj && onOpenChapter(chObj)}
                      className="text-left flex-1 min-w-0 cursor-pointer group"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[var(--accent-link)] tabular-nums">
                          Chapter {bm.chapterNumber}
                        </span>
                        <span className="text-sm font-medium text-[var(--fg)] group-hover:text-[var(--primary)] truncate transition">
                          {bm.chapterTitle}
                        </span>
                      </div>
                      {bm.excerpt && (
                        <blockquote className="mt-2 rounded-md bg-[var(--surface-elevated)] px-3 py-2 text-xs italic text-[var(--fg-secondary)]">
                          &ldquo;{bm.excerpt}&rdquo;
                        </blockquote>
                      )}
                      {bm.note && (
                        <p className="mt-2 text-sm text-[var(--fg-secondary)] leading-relaxed">
                          {bm.note}
                        </p>
                      )}
                      <p className="mt-2 text-xs text-[var(--fg-muted)]">
                        {formatShortDate(bm.updatedAt || bm.createdAt)}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteBookmark(bm.id)}
                      className="p-2 rounded-md text-[var(--fg-muted)] hover:text-[var(--destructive)] hover:bg-[var(--destructive)]/10 transition cursor-pointer shrink-0"
                      title="Delete bookmark"
                      aria-label="Delete bookmark"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>

      {/* Edit Metadata Native Dialog */}
      <ModalDialog
        open={editing}
        onClose={() => setEditing(false)}
        ariaLabelledBy="edit-book-title"
        className="w-full max-w-lg"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
          <h1 id="edit-book-title" className="text-base font-semibold text-[var(--fg)]">
            Edit book details
          </h1>
          <button
            type="button"
            onClick={() => setEditing(false)}
            aria-label="Close"
            className="p-1 rounded-md text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          <div className="flex items-center gap-4">
            <div className="w-20 aspect-[2/3] rounded-md overflow-hidden border border-[var(--border)] shrink-0">
              <BookCover title={editTitle} coverDataUrl={editCover} contentType={editType} />
            </div>
            <div className="space-y-2">
              <input
                ref={coverInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  if (f.size > 350 * 1024) {
                    setCoverError('Cover image must be under 350 KB.');
                    return;
                  }
                  const r = new FileReader();
                  r.onload = () => {
                    if (typeof r.result === 'string') {
                      setEditCover(r.result);
                      setCoverError(null);
                    }
                  };
                  r.readAsDataURL(f);
                }}
              />
              <button
                type="button"
                onClick={() => coverInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] border border-[var(--input-border)] px-3 py-1.5 text-xs font-medium text-[var(--fg)] cursor-pointer"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                Upload cover
              </button>
              {editCover && (
                <button
                  type="button"
                  onClick={() => setEditCover('')}
                  className="block text-xs text-[var(--destructive)] hover:underline cursor-pointer"
                >
                  Remove cover
                </button>
              )}
              {coverError && <p className="text-xs text-[var(--destructive)]">{coverError}</p>}
            </div>
          </div>

          <div>
            <label htmlFor="edit-title" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
              Title
            </label>
            <input
              id="edit-title"
              type="text"
              autoFocus
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none px-3 py-2 text-sm text-[var(--fg)]"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="edit-author" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
                Author
              </label>
              <input
                id="edit-author"
                type="text"
                value={editAuthor}
                onChange={(e) => setEditAuthor(e.target.value)}
                className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none px-3 py-2 text-sm text-[var(--fg)]"
              />
            </div>
            <div>
              <label htmlFor="edit-format" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
                Format
              </label>
              <select
                id="edit-format"
                value={editType}
                onChange={(e) => setEditType(e.target.value as ContentType)}
                className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none px-3 py-2 text-sm text-[var(--fg)]"
              >
                <option value="webnovel">Web Novel</option>
                <option value="ebook">Ebook</option>
                <option value="manga">Manga</option>
                <option value="webtoon">Webtoon</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="edit-tags" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
              Tags
            </label>
            <input
              id="edit-tags"
              type="text"
              value={editTags}
              onChange={(e) => setEditTags(e.target.value)}
              placeholder="Fantasy, Action, Wuxia"
              className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none px-3 py-2 text-sm text-[var(--fg)]"
            />
          </div>

          <div>
            <label htmlFor="edit-synopsis" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
              Synopsis
            </label>
            <textarea
              id="edit-synopsis"
              rows={4}
              value={editSynopsis}
              onChange={(e) => setEditSynopsis(e.target.value)}
              className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none px-3 py-2 text-sm text-[var(--fg)] resize-none"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2.5 px-5 py-3.5 border-t border-[var(--border)] bg-[var(--surface-subtle)]">
          <button
            type="button"
            onClick={() => setEditing(false)}
            className="rounded-md px-4 py-2 text-sm font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSaveMeta}
            disabled={savingMeta}
            className="rounded-md bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 px-4 py-2 text-sm font-semibold text-[var(--primary-fg)] cursor-pointer"
          >
            {savingMeta ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </ModalDialog>

      {/* Delete Confirmation Native Dialog (autofocus on Cancel) */}
      <ModalDialog
        open={confirmDelete}
        onClose={() => !deleting && setConfirmDelete(false)}
        ariaLabelledBy="delete-book-title"
        allowBackdropDismiss={!deleting}
        className="w-full max-w-sm"
      >
        <div className="p-6 space-y-4">
          <h1 id="delete-book-title" className="text-base font-semibold text-[var(--fg)]">
            Remove &ldquo;{book.title}&rdquo;?
          </h1>
          <p className="text-sm text-[var(--fg-muted)] leading-relaxed">
            This removes the book ({book.chapterCount} chapters) and its bookmarks from your ReadMe
            library. Your files in Google Drive will stay untouched.
          </p>
          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDelete(false)}
              disabled={deleting}
              className="rounded-md border border-[var(--input-border)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] px-4 py-2 text-sm font-medium text-[var(--fg)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleDeleteBook}
              disabled={deleting}
              className="rounded-md bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 px-4 py-2 text-sm font-semibold text-[var(--primary-fg)] cursor-pointer"
            >
              {deleting ? 'Removing…' : 'Remove from library'}
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
