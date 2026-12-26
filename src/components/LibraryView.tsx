import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ChevronRight,
  Clock,
  LayoutGrid,
  Layers,
  List,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import type { Book, ContentType, ReadingStatus } from '../types';
import { CONTENT_TYPE_LABELS, STATUS_LABELS, formatShortDate } from '../types';
import { BookCover } from './BookCover';

export type SortKey = 'lastRead' | 'updated' | 'added' | 'title';
export type LibraryLayoutMode = 'grid' | 'list';
export type BrowseCategory = 'all' | 'novels' | 'manga';

function isNovelType(t: ContentType): boolean {
  return t === 'webnovel' || t === 'ebook';
}

function isMangaType(t: ContentType): boolean {
  return t === 'manga' || t === 'webtoon';
}

interface LibraryViewProps {
  books: Book[];
  loading: boolean;
  mode: 'home' | 'browse';
  browseCategory: BrowseCategory;
  statusFilter: 'all' | ReadingStatus;
  typeFilter: 'all' | ContentType;
  selectedTag: string | null;
  searchQuery: string;
  sortBy: SortKey;
  layoutMode: LibraryLayoutMode;
  filtersOpen: boolean;
  onCategoryChange: (category: BrowseCategory) => void;
  onStatusChange: (status: 'all' | ReadingStatus) => void;
  onTypeChange: (type: 'all' | ContentType) => void;
  onTagChange: (tag: string | null) => void;
  onSearchChange: (q: string) => void;
  onSortChange: (sort: SortKey) => void;
  onLayoutChange: (layout: LibraryLayoutMode) => void;
  onToggleFilters: () => void;
  onSelectBook: (book: Book) => void;
  onContinueReading: (book: Book) => void;
  onOpenUpload: () => void;
  onViewAllBrowse: () => void;
  canManage?: boolean;
}

const PAGE_SIZE = 18;

export function LibraryView({
  books,
  loading,
  mode,
  browseCategory,
  statusFilter,
  typeFilter,
  selectedTag,
  searchQuery,
  sortBy,
  layoutMode,
  filtersOpen,
  onCategoryChange,
  onStatusChange,
  onTypeChange,
  onTagChange,
  onSearchChange,
  onSortChange,
  onLayoutChange,
  onToggleFilters,
  onSelectBook,
  onContinueReading,
  onOpenUpload,
  onViewAllBrowse,
  canManage = false,
}: LibraryViewProps) {
  const [spotlightIndex, setSpotlightIndex] = useState(0);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  // Spotlight candidates: up to 10 most recently read / active books (Fenrir Staff Picks pattern)
  const spotlightBooks = useMemo(() => {
    const active = books.filter((b) => b.status !== 'dropped');
    const source = active.length > 0 ? active : books;
    return [...source]
      .sort((a, b) => {
        const aTime = a.lastReadAt || a.updatedAt || a.createdAt;
        const bTime = b.lastReadAt || b.updatedAt || b.createdAt;
        return bTime.localeCompare(aTime);
      })
      .slice(0, 10);
  }, [books]);

  useEffect(() => {
    if (spotlightIndex >= spotlightBooks.length) {
      setSpotlightIndex(0);
    }
  }, [spotlightBooks.length, spotlightIndex]);

  const heroBook = spotlightBooks[spotlightIndex] || null;

  // Recently updated (Fenrir New Releases 3-column strip)
  const recentlyUpdated = useMemo(() => {
    return [...books]
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
      .slice(0, 6);
  }, [books]);

  // Top tags across library
  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    books.forEach((b) => {
      (b.tags || []).forEach((t) => counts.set(t, (counts.get(t) || 0) + 1));
    });
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 16)
      .map(([tag]) => tag);
  }, [books]);

  // Books filtered by status/tag/search (before category tab) for accurate tab counts
  const baseFilteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return books
      .filter((b) => {
        if (statusFilter !== 'all' && b.status !== statusFilter) return false;
        if (selectedTag && !(b.tags || []).includes(selectedTag)) return false;
        if (q) {
          const hay = `${b.title} ${b.author} ${(b.tags || []).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'title') return a.title.localeCompare(b.title);
        if (sortBy === 'added') return (b.createdAt || '').localeCompare(a.createdAt || '');
        if (sortBy === 'updated') return (b.updatedAt || '').localeCompare(a.updatedAt || '');
        const aTime = a.lastReadAt || a.updatedAt || a.createdAt;
        const bTime = b.lastReadAt || b.updatedAt || b.createdAt;
        return bTime.localeCompare(aTime);
      });
  }, [books, statusFilter, selectedTag, searchQuery, sortBy]);

  const novelBooks = useMemo(
    () => baseFilteredBooks.filter((b) => isNovelType(b.contentType)),
    [baseFilteredBooks]
  );
  const mangaBooks = useMemo(
    () => baseFilteredBooks.filter((b) => isMangaType(b.contentType)),
    [baseFilteredBooks]
  );

  // Filtered & sorted library respecting category + granular format
  const filteredBooks = useMemo(() => {
    return baseFilteredBooks.filter((b) => {
      if (browseCategory === 'novels' && !isNovelType(b.contentType)) return false;
      if (browseCategory === 'manga' && !isMangaType(b.contentType)) return false;
      if (typeFilter !== 'all' && b.contentType !== typeFilter) return false;
      return true;
    });
  }, [baseFilteredBooks, browseCategory, typeFilter]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [browseCategory, statusFilter, typeFilter, selectedTag, searchQuery, sortBy, mode]);

  const visibleBooks = filteredBooks.slice(0, visibleCount);
  const hasActiveFilters =
    browseCategory !== 'all' ||
    statusFilter !== 'all' ||
    typeFilter !== 'all' ||
    Boolean(selectedTag) ||
    Boolean(searchQuery.trim());

  const resetFilters = () => {
    onCategoryChange('all');
    onStatusChange('all');
    onTypeChange('all');
    onTagChange(null);
    onSearchChange('');
  };

  // Single layout-matching skeleton
  if (loading) {
    return (
      <div className="max-w-[1536px] mx-auto px-5 py-8 space-y-10">
        {mode === 'home' && (
          <div className="rounded-xl bg-[var(--surface)] border border-[var(--border)] p-6 sm:p-8 flex flex-col sm:flex-row gap-6">
            <div className="w-36 sm:w-44 aspect-[2/3] rounded-lg bg-[var(--surface-elevated)] animate-pulse shrink-0" />
            <div className="flex-1 space-y-3 py-2">
              <div className="h-7 w-2/3 rounded bg-[var(--surface-elevated)] animate-pulse" />
              <div className="h-4 w-32 rounded bg-[var(--surface-elevated)] animate-pulse" />
              <div className="h-4 w-full max-w-xl rounded bg-[var(--surface-elevated)] animate-pulse" />
              <div className="h-10 w-44 rounded-md bg-[var(--surface-elevated)] animate-pulse mt-6" />
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-5">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="space-y-2">
              <div className="aspect-[2/3] rounded-lg bg-[var(--surface)] animate-pulse" />
              <div className="h-4 w-5/6 rounded bg-[var(--surface)] animate-pulse" />
              <div className="h-3 w-1/2 rounded bg-[var(--surface)] animate-pulse" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Empty library state
  if (books.length === 0) {
    return (
      <div className="max-w-xl mx-auto px-5 py-16 text-center">
        <div className="rounded-xl bg-[var(--surface)] border border-[var(--border)] overflow-hidden">
          <div className="h-44 w-full bg-zinc-950 overflow-hidden">
            <img
              src="/art/library-banner.jpg"
              alt=""
              aria-hidden="true"
              className="w-full h-full object-cover opacity-85"
            />
          </div>
          <div className="p-8">
            <h1 className="text-xl font-semibold text-[var(--fg)]">The library is empty</h1>
            <p className="mt-2.5 text-sm text-[var(--fg-muted)] leading-relaxed">
              {canManage
                ? 'Upload an EPUB, TXT, Markdown, ZIP, or CBZ file to parse chapters automatically, track your reading progress, and save bookmarks.'
                : 'No books have been added to this library yet. Check back soon!'}
            </p>
            {canManage && (
              <button
                type="button"
                onClick={onOpenUpload}
                className="mt-6 inline-flex items-center gap-2 rounded-md bg-[var(--primary)] hover:bg-[var(--primary-hover)] px-5 py-2.5 text-sm font-semibold text-[var(--primary-fg)] transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Upload book
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const heroProgress =
    heroBook && heroBook.chapterCount > 0
      ? Math.min(100, Math.round((heroBook.currentChapterNumber / heroBook.chapterCount) * 100))
      : 0;

  return (
    <div className="max-w-[1536px] mx-auto px-5 py-7 space-y-12">
      {/* Home Mode: Fenrir Realm Spotlight + Thumbnail Selector */}
      {mode === 'home' && heroBook && !hasActiveFilters && (
        <section className="space-y-4">
          <div className="relative rounded-xl overflow-hidden border border-[var(--border)] bg-[var(--surface)]">
            <div
              className="pointer-events-none absolute inset-0 bg-cover bg-center opacity-20 blur-2xl scale-110"
              style={{
                backgroundImage: `url(${heroBook.coverDataUrl || '/art/library-banner.jpg'})`,
              }}
            />
            <div className="pointer-events-none absolute inset-0 bg-[var(--surface)]/80" />

            <div className="relative p-6 sm:p-8 flex flex-col sm:flex-row gap-6 sm:gap-8 items-start sm:items-center">
              <button
                type="button"
                onClick={() => onSelectBook(heroBook)}
                className="w-36 sm:w-44 aspect-[2/3] rounded-lg overflow-hidden border border-[var(--border)] shrink-0 cursor-pointer group"
              >
                <BookCover
                  title={heroBook.title}
                  author={heroBook.author}
                  coverDataUrl={heroBook.coverDataUrl}
                  contentType={heroBook.contentType}
                  className="group-hover:scale-105 transition-transform duration-500 ease-out"
                />
              </button>

              <div className="flex-1 min-w-0">
                <h1 className="text-2xl sm:text-3xl font-semibold text-[var(--fg)] tracking-tight line-clamp-2">
                  <button
                    type="button"
                    onClick={() => onSelectBook(heroBook)}
                    className="text-left hover:text-[var(--primary)] transition cursor-pointer"
                  >
                    {heroBook.title}
                  </button>
                </h1>
                <p className="mt-1 text-sm text-[var(--fg-muted)]">
                  by <span className="text-[var(--accent-link)]">{heroBook.author}</span>
                </p>

                {heroBook.tags?.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {heroBook.tags.slice(0, 6).map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => {
                          onTagChange(tag);
                          onViewAllBrowse();
                        }}
                        className="rounded-md bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] px-2.5 py-1 text-xs text-[var(--fg-secondary)] transition cursor-pointer"
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                )}

                {heroBook.synopsis && (
                  <p className="mt-3.5 text-sm text-[var(--fg-secondary)] line-clamp-2 leading-relaxed">
                    {heroBook.synopsis}
                  </p>
                )}

                {/* Reading Progress */}
                <div className="mt-5 max-w-md">
                  <div className="flex items-center justify-between text-xs text-[var(--fg-muted)] mb-1.5 tabular-nums">
                    <span>
                      {heroBook.currentChapterNumber > 0
                        ? `Chapter ${heroBook.currentChapterNumber} of ${heroBook.chapterCount}`
                        : `${heroBook.chapterCount} chapters`}
                    </span>
                    <span>{heroProgress}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[var(--surface-elevated)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--primary)] transition-all"
                      style={{ width: `${heroProgress}%` }}
                    />
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => onContinueReading(heroBook)}
                    className="inline-flex items-center gap-2 rounded-md bg-[var(--primary)] hover:bg-[var(--primary-hover)] px-5 py-2.5 text-sm font-semibold text-[var(--primary-fg)] transition cursor-pointer"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    {heroBook.currentChapterNumber > 0
                      ? `Resume Chapter ${heroBook.currentChapterNumber}`
                      : 'Start Chapter 1'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectBook(heroBook)}
                    className="inline-flex items-center gap-2 rounded-md bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] border border-[var(--input-border)] px-4 py-2.5 text-sm font-medium text-[var(--fg)] transition cursor-pointer"
                  >
                    <Layers className="w-4 h-4" />
                    Chapters
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Fenrir Realm 10-Thumbnail Spotlight Strip */}
          {spotlightBooks.length >= 2 && (
            <div
              className="flex items-center gap-2.5 overflow-x-auto pb-1"
              role="tablist"
              aria-label="Spotlight books"
            >
              {spotlightBooks.map((b, idx) => {
                const active = idx === spotlightIndex;
                return (
                  <button
                    key={b.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-label={b.title}
                    onClick={() => setSpotlightIndex(idx)}
                    className={`w-14 sm:w-16 aspect-[2/3] rounded-md overflow-hidden shrink-0 border-2 transition cursor-pointer ${
                      active
                        ? 'border-[var(--primary)] opacity-100'
                        : 'border-transparent opacity-60 hover:opacity-100'
                    }`}
                  >
                    <BookCover
                      title={b.title}
                      coverDataUrl={b.coverDataUrl}
                      contentType={b.contentType}
                    />
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Home Mode: Fenrir Realm Recently Updated 3-Column Strip */}
      {mode === 'home' && books.length >= 2 && !hasActiveFilters && (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="w-9 h-9 rounded-lg bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0">
                <Clock className="w-4 h-4" />
              </span>
              <h2 className="text-lg lg:text-2xl font-semibold tracking-tight text-[var(--fg)]">
                Recently Updated
              </h2>
            </div>
            <button
              type="button"
              onClick={onViewAllBrowse}
              className="inline-flex items-center gap-1 text-sm font-medium text-[var(--accent-link)] hover:underline cursor-pointer"
            >
              View all
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {recentlyUpdated.map((book) => (
              <button
                key={book.id}
                type="button"
                onClick={() => onSelectBook(book)}
                className="flex items-center gap-3.5 p-3 rounded-lg bg-[var(--surface)] hover:bg-[var(--surface-elevated)] border border-[var(--border)] text-left transition cursor-pointer group"
              >
                <div className="w-14 aspect-[2/3] rounded-md overflow-hidden shrink-0 bg-[var(--surface-elevated)]">
                  <BookCover
                    title={book.title}
                    coverDataUrl={book.coverDataUrl}
                    contentType={book.contentType}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-[var(--fg)] group-hover:text-[var(--primary)] transition truncate">
                    {book.title}
                  </p>
                  <p className="text-xs text-[var(--fg-muted)] truncate mt-0.5">{book.author}</p>
                  <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
                    <span className="rounded bg-[var(--surface-elevated)] px-2 py-0.5 text-[var(--fg-secondary)] font-medium tabular-nums">
                      Ch. {book.chapterCount}
                    </span>
                    <span className="text-[var(--fg-muted)] tabular-nums">
                      {formatShortDate(book.updatedAt || book.createdAt)}
                    </span>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[var(--fg-muted)] group-hover:text-[var(--fg)] shrink-0" />
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Browse & Filter Library Section (Fenrir Realm /series pattern) */}
      <section className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {mode === 'browse' ? (
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fg)]">
              Browse Library
            </h1>
          ) : (
            <h2 className="text-lg lg:text-2xl font-semibold tracking-tight text-[var(--fg)]">
              All Books
            </h2>
          )}

          <div className="flex items-center gap-2">
            {/* Grid / List Toggle */}
            <div className="inline-flex rounded-md border border-[var(--input-border)] bg-[var(--surface)] p-0.5">
              <button
                type="button"
                onClick={() => onLayoutChange('grid')}
                className={`p-1.5 rounded transition cursor-pointer ${
                  layoutMode === 'grid'
                    ? 'bg-[var(--surface-elevated)] text-[var(--fg)]'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg)]'
                }`}
                title="Grid view"
                aria-label="Grid view"
                aria-pressed={layoutMode === 'grid'}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onLayoutChange('list')}
                className={`p-1.5 rounded transition cursor-pointer ${
                  layoutMode === 'list'
                    ? 'bg-[var(--surface-elevated)] text-[var(--fg)]'
                    : 'text-[var(--fg-muted)] hover:text-[var(--fg)]'
                }`}
                title="List view"
                aria-label="List view"
                aria-pressed={layoutMode === 'list'}
              >
                <List className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleFilters}
              className={`inline-flex items-center gap-1.5 h-9 rounded-md border px-3 text-sm font-medium transition cursor-pointer ${
                filtersOpen || hasActiveFilters
                  ? 'border-[var(--primary)] bg-[var(--primary)]/12 text-[var(--accent-link)]'
                  : 'border-[var(--input-border)] bg-[var(--surface)] text-[var(--fg-secondary)] hover:text-[var(--fg)]'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              Filters
            </button>
          </div>
        </div>

        {/* Category Tabs: All / Novels / Manga & Manhwa */}
        <div
          role="tablist"
          aria-label="Browse category"
          className="flex items-center gap-1 border-b border-[var(--border)]"
        >
          {(
            [
              ['all', `All (${baseFilteredBooks.length})`],
              ['novels', `Novels (${novelBooks.length})`],
              ['manga', `Manga & Manhwa (${mangaBooks.length})`],
            ] as const
          ).map(([id, label]) => {
            const active = browseCategory === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onCategoryChange(id)}
                className={`px-4 py-2.5 text-sm font-medium border-b-2 transition cursor-pointer -mb-px tabular-nums ${
                  active
                    ? 'border-[var(--primary)] text-[var(--fg)]'
                    : 'border-transparent text-[var(--fg-muted)] hover:text-[var(--fg)]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Collapsible Fenrir Realm Filter Panel */}
        {filtersOpen && (
          <div className="rounded-xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-5">
            {/* Mobile search input */}
            <div className="sm:hidden">
              <label htmlFor="mobile-library-search" className="block text-xs font-medium text-[var(--fg-muted)] mb-1.5">
                Search
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-[var(--fg-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="mobile-library-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder="Title, author, or tag…"
                  className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none pl-9 pr-3 py-2 text-sm text-[var(--fg)]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {/* Status Chips */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-[var(--fg-muted)]">Shelf</span>
                <div className="flex flex-wrap gap-1.5">
                  {(['all', 'reading', 'plan_to_read', 'completed', 'on_hold', 'dropped'] as const).map(
                    (st) => {
                      const active = statusFilter === st;
                      return (
                        <button
                          key={st}
                          type="button"
                          onClick={() => onStatusChange(st)}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                            active
                              ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                              : 'bg-[var(--surface-elevated)] text-[var(--fg-secondary)] hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          {st === 'all' ? 'All' : STATUS_LABELS[st]}
                        </button>
                      );
                    }
                  )}
                </div>
              </div>

              {/* Format Chips */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-[var(--fg-muted)]">Format</span>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    browseCategory === 'novels'
                      ? (['all', 'webnovel', 'ebook'] as const)
                      : browseCategory === 'manga'
                        ? (['all', 'manga', 'webtoon'] as const)
                        : (['all', 'webnovel', 'ebook', 'manga', 'webtoon'] as const)
                  ).map((t) => {
                    const active = typeFilter === t;
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() => onTypeChange(t)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                          active
                            ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                            : 'bg-[var(--surface-elevated)] text-[var(--fg-secondary)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        {t === 'all' ? 'All' : CONTENT_TYPE_LABELS[t]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Sort Chips */}
              <div className="space-y-2">
                <span className="block text-xs font-medium text-[var(--fg-muted)]">Sort by</span>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ['lastRead', 'Last read'],
                      ['updated', 'Updated'],
                      ['added', 'Newest'],
                      ['title', 'A–Z'],
                    ] as const
                  ).map(([val, label]) => {
                    const active = sortBy === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => onSortChange(val)}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                          active
                            ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                            : 'bg-[var(--surface-elevated)] text-[var(--fg-secondary)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Tags Row */}
            {allTags.length > 0 && (
              <div className="space-y-2 pt-4 border-t border-[var(--border)]">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[var(--fg-muted)]">Tags</span>
                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={resetFilters}
                      className="text-xs font-medium text-[var(--accent-link)] hover:underline cursor-pointer"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {allTags.map((tag) => {
                    const active = selectedTag === tag;
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => onTagChange(active ? null : tag)}
                        className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer ${
                          active
                            ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                            : 'bg-[var(--surface-elevated)] text-[var(--fg-secondary)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Results */}
        {(() => {
          const renderBookList = (items: Book[]) =>
            layoutMode === 'list' ? (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {items.map((book) => {
                  const pct =
                    book.chapterCount > 0
                      ? Math.min(100, Math.round((book.currentChapterNumber / book.chapterCount) * 100))
                      : 0;
                  const isExceptionStatus =
                    book.status === 'completed' ||
                    book.status === 'on_hold' ||
                    book.status === 'dropped';

                  return (
                    <button
                      key={book.id}
                      type="button"
                      onClick={() => onSelectBook(book)}
                      className="flex gap-4 p-3.5 rounded-lg bg-[var(--surface)] hover:bg-[var(--surface-elevated)] border border-[var(--border)] text-left transition cursor-pointer group"
                    >
                      <div className="w-24 sm:w-28 aspect-[2/3] rounded-md overflow-hidden shrink-0 bg-[var(--surface-elevated)]">
                        <BookCover
                          title={book.title}
                          author={book.author}
                          coverDataUrl={book.coverDataUrl}
                          contentType={book.contentType}
                          className="group-hover:scale-105 transition-transform duration-500 ease-out"
                        />
                      </div>
                      <div className="flex-1 min-w-0 flex flex-col justify-between">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="text-base font-semibold text-[var(--fg)] group-hover:text-[var(--primary)] transition line-clamp-2 leading-snug">
                              {book.title}
                            </h3>
                            <ChevronRight className="w-4 h-4 text-[var(--fg-muted)] shrink-0 mt-1" />
                          </div>
                          <p className="mt-0.5 text-xs text-[var(--fg-muted)] truncate">
                            by {book.author}
                          </p>

                          {book.synopsis && (
                            <p className="mt-2 text-xs text-[var(--fg-secondary)] line-clamp-2 leading-relaxed">
                              {book.synopsis}
                            </p>
                          )}
                        </div>

                        <div className="mt-3 space-y-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--fg-muted)] tabular-nums">
                            <span>{book.chapterCount} chapters</span>
                            {pct > 0 && <span>{pct}% read</span>}
                            {isExceptionStatus && (
                              <span className="rounded px-1.5 py-0.5 text-[11px] font-medium bg-[var(--surface-elevated)] text-[var(--fg-secondary)]">
                                {STATUS_LABELS[book.status]}
                              </span>
                            )}
                          </div>
                          {book.tags?.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {book.tags.slice(0, 4).map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded bg-[var(--surface-elevated)] px-2 py-0.5 text-[11px] text-[var(--fg-muted)]"
                                >
                                  {tag}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-5">
                {items.map((book) => {
                  const pct =
                    book.chapterCount > 0
                      ? Math.min(100, Math.round((book.currentChapterNumber / book.chapterCount) * 100))
                      : 0;
                  const isExceptionStatus =
                    book.status === 'completed' ||
                    book.status === 'on_hold' ||
                    book.status === 'dropped';

                  return (
                    <button
                      key={book.id}
                      type="button"
                      onClick={() => onSelectBook(book)}
                      className="group text-left flex flex-col cursor-pointer"
                    >
                      <div className="relative w-full aspect-[2/3] rounded-lg overflow-hidden bg-[var(--surface)] border border-[var(--border)]">
                        <BookCover
                          title={book.title}
                          author={book.author}
                          coverDataUrl={book.coverDataUrl}
                          contentType={book.contentType}
                          className="group-hover:scale-105 transition-transform duration-500 ease-out"
                        />
                        {isExceptionStatus && (
                          <span className="absolute top-2 left-2 rounded bg-zinc-950/85 px-2 py-0.5 text-[11px] font-medium text-zinc-100">
                            {STATUS_LABELS[book.status]}
                          </span>
                        )}
                        {pct > 0 && (
                          <div className="absolute inset-x-0 bottom-0 h-1 bg-zinc-950/70">
                            <div
                              className="h-full bg-[var(--primary)]"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        )}
                      </div>

                      <h3 className="mt-2.5 text-sm font-semibold text-[var(--fg)] group-hover:text-[var(--primary)] transition line-clamp-2 leading-snug">
                        {book.title}
                      </h3>
                      <p className="mt-0.5 text-xs text-[var(--fg-muted)] truncate">
                        by {book.author}
                      </p>
                    </button>
                  );
                })}
              </div>
            );

          if (filteredBooks.length === 0) {
            return (
              <div className="rounded-xl bg-[var(--surface)] border border-[var(--border)] p-12 text-center">
                <p className="text-sm text-[var(--fg-muted)]">No books match your filters.</p>
                <button
                  type="button"
                  onClick={resetFilters}
                  className="mt-3 text-sm font-medium text-[var(--accent-link)] hover:underline cursor-pointer"
                >
                  Reset filters
                </button>
              </div>
            );
          }

          // When viewing All with no single-format override and both categories exist, split cleanly
          const showSplitSections =
            browseCategory === 'all' &&
            typeFilter === 'all' &&
            novelBooks.length > 0 &&
            mangaBooks.length > 0;

          if (showSplitSections) {
            return (
              <div className="space-y-10">
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <h3 className="text-base lg:text-lg font-semibold text-[var(--fg)]">
                      Novels
                    </h3>
                    {novelBooks.length > 12 && (
                      <button
                        type="button"
                        onClick={() => onCategoryChange('novels')}
                        className="inline-flex items-center gap-1 text-sm font-medium text-[var(--accent-link)] hover:underline cursor-pointer"
                      >
                        View all ({novelBooks.length})
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  {renderBookList(novelBooks.slice(0, 12))}
                </div>

                <div className="space-y-4 pt-6 border-t border-[var(--border)]">
                  <div className="flex items-center justify-between gap-4">
                    <h3 className="text-base lg:text-lg font-semibold text-[var(--fg)]">
                      Manga &amp; Manhwa
                    </h3>
                    {mangaBooks.length > 12 && (
                      <button
                        type="button"
                        onClick={() => onCategoryChange('manga')}
                        className="inline-flex items-center gap-1 text-sm font-medium text-[var(--accent-link)] hover:underline cursor-pointer"
                      >
                        View all ({mangaBooks.length})
                        <ArrowRight className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  {renderBookList(mangaBooks.slice(0, 12))}
                </div>
              </div>
            );
          }

          return (
            <>
              {renderBookList(visibleBooks)}
              {visibleCount < filteredBooks.length && (
                <div className="pt-2 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                    className="rounded-md border border-[var(--input-border)] bg-[var(--surface)] hover:bg-[var(--surface-elevated)] px-5 py-2 text-sm font-medium text-[var(--fg)] transition cursor-pointer"
                  >
                    Show more ({filteredBooks.length - visibleCount} remaining)
                  </button>
                </div>
              )}
            </>
          );
        })()}
      </section>
    </div>
  );
}
