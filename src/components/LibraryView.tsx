import { useMemo, useState } from 'react';
import {
  BookOpen,
  Clock,
  Layers,
  Play,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';
import type { Book, ContentType, ReadingStatus } from '../types';
import { CONTENT_TYPE_LABELS, STATUS_LABELS, formatShortDate } from '../types';
import { BookCover } from './BookCover';

interface LibraryViewProps {
  books: Book[];
  loading: boolean;
  onSelectBook: (book: Book) => void;
  onContinueReading: (book: Book) => void;
  onOpenUpload: () => void;
}

type SortKey = 'lastRead' | 'updated' | 'added' | 'title';

export function LibraryView({
  books,
  loading,
  onSelectBook,
  onContinueReading,
  onOpenUpload,
}: LibraryViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | ReadingStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | ContentType>('all');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('lastRead');

  // Continue Reading Hero book: most recently read book that isn't dropped
  const heroBook = useMemo(() => {
    const candidates = books.filter(
      (b) => b.status === 'reading' || b.currentChapterNumber > 0 || Boolean(b.lastReadAt)
    );
    if (candidates.length === 0) return books[0] || null;
    return [...candidates].sort((a, b) => {
      const aTime = a.lastReadAt || a.updatedAt || a.createdAt;
      const bTime = b.lastReadAt || b.updatedAt || b.createdAt;
      return bTime.localeCompare(aTime);
    })[0];
  }, [books]);

  // Recently updated strip
  const recentlyUpdated = useMemo(() => {
    return [...books]
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
      .slice(0, 6);
  }, [books]);

  // All unique tags
  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    books.forEach((b) => {
      (b.tags || []).forEach((t) => counts.set(t, (counts.get(t) || 0) + 1));
    });
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 14)
      .map(([tag]) => tag);
  }, [books]);

  // Filtered & sorted library grid
  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return books
      .filter((b) => {
        if (statusFilter !== 'all' && b.status !== statusFilter) return false;
        if (typeFilter !== 'all' && b.contentType !== typeFilter) return false;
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
  }, [books, statusFilter, typeFilter, selectedTag, searchQuery, sortBy]);

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-8">
        <div className="h-64 rounded-2xl bg-[#16161e] animate-pulse" />
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-5">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="aspect-[2/3] rounded-xl bg-[#16161e] animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (books.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-20 text-center">
        <div className="rounded-3xl bg-[#15151d] border border-[#262635] p-12 shadow-xl">
          <div className="w-16 h-16 rounded-2xl bg-[#7c5cff]/15 border border-[#7c5cff]/30 flex items-center justify-center mx-auto mb-6">
            <BookOpen className="w-8 h-8 text-[#a78bfa]" />
          </div>
          <h1 className="text-2xl font-bold text-white">Your Reading Realm Awaits</h1>
          <p className="mt-3 text-sm text-[#9ca3af] max-w-md mx-auto leading-relaxed">
            Upload your first EPUB, web novel text archive, or manga CBZ. Covers, table of contents,
            and chapters are parsed automatically so you can start reading right away.
          </p>
          <button
            type="button"
            onClick={onOpenUpload}
            className="mt-7 inline-flex items-center gap-2 rounded-xl bg-[#7c5cff] hover:bg-[#6b48ff] px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-[#7c5cff]/25 transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Upload Your First Book
          </button>
        </div>
      </div>
    );
  }

  const heroProgress =
    heroBook && heroBook.chapterCount > 0
      ? Math.min(100, Math.round((heroBook.currentChapterNumber / heroBook.chapterCount) * 100))
      : 0;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-10">
      {/* Continue Reading Hero */}
      {heroBook && (
        <section className="relative rounded-2xl overflow-hidden border border-[#282838] bg-[#15151d] shadow-2xl">
          {heroBook.coverDataUrl && (
            <div
              className="pointer-events-none absolute inset-0 bg-cover bg-center opacity-15 blur-2xl scale-110"
              style={{ backgroundImage: `url(${heroBook.coverDataUrl})` }}
            />
          )}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#121218] via-[#121218]/90 to-[#121218]/65" />

          <div className="relative p-6 sm:p-8 flex flex-col sm:flex-row gap-6 items-start sm:items-center">
            <button
              type="button"
              onClick={() => onSelectBook(heroBook)}
              className="w-32 sm:w-40 aspect-[2/3] rounded-xl overflow-hidden border border-white/10 shadow-2xl shrink-0 hover:scale-[1.02] transition cursor-pointer"
            >
              <BookCover
                title={heroBook.title}
                author={heroBook.author}
                coverDataUrl={heroBook.coverDataUrl}
                contentType={heroBook.contentType}
              />
            </button>

            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1 rounded-full bg-[#7c5cff]/20 border border-[#7c5cff]/35 px-2.5 py-0.5 font-medium text-[#c4b5fd]">
                  <Sparkles className="w-3 h-3" />
                  Continue Reading
                </span>
                <span className="rounded-full bg-[#222230] px-2.5 py-0.5 text-[#a1a1b5]">
                  {CONTENT_TYPE_LABELS[heroBook.contentType]}
                </span>
                <span className="rounded-full bg-[#222230] px-2.5 py-0.5 text-[#a1a1b5]">
                  {STATUS_LABELS[heroBook.status]}
                </span>
              </div>

              <h1
                onClick={() => onSelectBook(heroBook)}
                className="mt-3 text-2xl sm:text-3xl font-bold text-white tracking-tight hover:text-[#c4b5fd] transition cursor-pointer line-clamp-2"
              >
                {heroBook.title}
              </h1>
              <p className="mt-1 text-sm text-[#9ca3af]">by {heroBook.author}</p>

              {heroBook.synopsis && (
                <p className="mt-3 text-sm text-[#b4b4c5] line-clamp-2 max-w-2xl leading-relaxed">
                  {heroBook.synopsis}
                </p>
              )}

              {heroBook.tags?.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {heroBook.tags.slice(0, 6).map((tag) => (
                    <span
                      key={tag}
                      className="rounded-md bg-[#1f1f2b] border border-[#2d2d3e] px-2 py-0.5 text-[11px] text-[#b4b4c5]"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}

              {/* Progress bar */}
              <div className="mt-5 max-w-md">
                <div className="flex items-center justify-between text-xs text-[#9ca3af] mb-1.5">
                  <span>
                    {heroBook.currentChapterNumber > 0
                      ? `Chapter ${heroBook.currentChapterNumber} of ${heroBook.chapterCount}`
                      : `${heroBook.chapterCount} chapters ready`}
                  </span>
                  <span className="font-medium text-[#c4b5fd]">{heroProgress}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-[#242433] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#7c5cff] to-[#a78bfa] transition-all"
                    style={{ width: `${heroProgress}%` }}
                  />
                </div>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => onContinueReading(heroBook)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#7c5cff] hover:bg-[#6b48ff] px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-[#7c5cff]/25 transition cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  {heroBook.currentChapterNumber > 0
                    ? `Resume Chapter ${heroBook.currentChapterNumber}`
                    : 'Start Chapter 1'}
                </button>
                <button
                  type="button"
                  onClick={() => onSelectBook(heroBook)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#21212e] hover:bg-[#2a2a3b] border border-[#313144] px-4 py-2.5 text-sm font-medium text-[#e2e2ec] transition cursor-pointer"
                >
                  <Layers className="w-4 h-4" />
                  View Chapters
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Recently Updated Strip */}
      {books.length >= 2 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#a78bfa]" />
              Recently Updated
            </h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {recentlyUpdated.map((book) => (
              <button
                key={book.id}
                type="button"
                onClick={() => onSelectBook(book)}
                className="flex items-center gap-3.5 p-3 rounded-xl bg-[#15151d] hover:bg-[#1b1b26] border border-[#242433] hover:border-[#373750] text-left transition cursor-pointer group"
              >
                <div className="w-14 aspect-[2/3] rounded-lg overflow-hidden shrink-0 border border-white/10">
                  <BookCover
                    title={book.title}
                    coverDataUrl={book.coverDataUrl}
                    contentType={book.contentType}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-white group-hover:text-[#c4b5fd] transition truncate">
                    {book.title}
                  </p>
                  <p className="text-xs text-[#8d8d9e] truncate mt-0.5">{book.author}</p>
                  <div className="mt-2 flex items-center gap-2 text-[11px] text-[#9ca3af]">
                    <span className="rounded bg-[#222231] px-1.5 py-0.5 text-[#c4b5fd] font-medium">
                      {book.chapterCount} ch
                    </span>
                    <span>·</span>
                    <span>{formatShortDate(book.updatedAt || book.createdAt)}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Shelves, Filters & Library Grid */}
      <section className="space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          {/* Status Shelf Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {(['all', 'reading', 'plan_to_read', 'completed', 'on_hold', 'dropped'] as const).map(
              (st) => {
                const count =
                  st === 'all' ? books.length : books.filter((b) => b.status === st).length;
                const active = statusFilter === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition cursor-pointer ${
                      active
                        ? 'bg-[#7c5cff] text-white shadow-sm shadow-[#7c5cff]/30'
                        : 'bg-[#171720] text-[#a1a1b5] hover:text-white hover:bg-[#21212f] border border-[#262635]'
                    }`}
                  >
                    {st === 'all' ? 'All Shelves' : STATUS_LABELS[st]}
                    <span className={`ml-1.5 ${active ? 'text-white/80' : 'text-[#6c6c82]'}`}>
                      {count}
                    </span>
                  </button>
                );
              }
            )}
          </div>

          {/* Search & Sort */}
          <div className="flex items-center gap-2.5">
            <div className="relative flex-1 sm:w-56">
              <Search className="w-4 h-4 text-[#7c7c92] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter library…"
                className="w-full rounded-lg bg-[#16161e] border border-[#272736] focus:border-[#7c5cff] focus:outline-none pl-9 pr-3 py-1.5 text-xs text-white placeholder-[#717186]"
              />
            </div>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="rounded-lg bg-[#16161e] border border-[#272736] focus:border-[#7c5cff] focus:outline-none px-2.5 py-1.5 text-xs text-[#d4d4e2]"
            >
              <option value="lastRead">Last Read</option>
              <option value="updated">Recently Updated</option>
              <option value="added">Recently Added</option>
              <option value="title">Title A–Z</option>
            </select>
          </div>
        </div>

        {/* Content Type & Tag Chips */}
        <div className="flex flex-wrap items-center gap-2">
          {(['all', 'webnovel', 'ebook', 'manga', 'webtoon'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTypeFilter(t)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition cursor-pointer ${
                typeFilter === t
                  ? 'bg-[#2a2545] text-[#c4b5fd] border border-[#7c5cff]/50'
                  : 'bg-[#15151c] text-[#8d8d9e] hover:text-white border border-[#242432]'
              }`}
            >
              {t === 'all' ? 'All Formats' : CONTENT_TYPE_LABELS[t]}
            </button>
          ))}

          {allTags.length > 0 && <span className="text-[#2f2f40] mx-1">|</span>}

          {allTags.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => setSelectedTag(selectedTag === tag ? null : tag)}
              className={`px-2.5 py-1 rounded-md text-[11px] transition cursor-pointer ${
                selectedTag === tag
                  ? 'bg-[#7c5cff]/25 text-[#d8ccff] border border-[#7c5cff]/50'
                  : 'bg-[#15151c] text-[#8d8d9e] hover:text-white border border-[#242432]'
              }`}
            >
              #{tag}
            </button>
          ))}
        </div>

        {/* Library Cover Grid */}
        {filteredBooks.length === 0 ? (
          <div className="rounded-2xl bg-[#15151c] border border-[#252534] p-12 text-center">
            <p className="text-sm text-[#9ca3af]">No books match your current filters.</p>
            <button
              type="button"
              onClick={() => {
                setStatusFilter('all');
                setTypeFilter('all');
                setSelectedTag(null);
                setSearchQuery('');
              }}
              className="mt-3 text-xs font-medium text-[#a78bfa] hover:underline cursor-pointer"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-5">
            {filteredBooks.map((book) => {
              const pct =
                book.chapterCount > 0
                  ? Math.min(100, Math.round((book.currentChapterNumber / book.chapterCount) * 100))
                  : 0;
              return (
                <div
                  key={book.id}
                  onClick={() => onSelectBook(book)}
                  className="group cursor-pointer flex flex-col"
                >
                  <div className="relative aspect-[2/3] rounded-xl overflow-hidden border border-[#262635] group-hover:border-[#7c5cff]/60 bg-[#16161e] shadow-lg transition">
                    <BookCover
                      title={book.title}
                      author={book.author}
                      coverDataUrl={book.coverDataUrl}
                      contentType={book.contentType}
                      className="group-hover:scale-105 transition duration-300"
                    />
                    {/* Top badges */}
                    <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1">
                      <span className="rounded-md bg-black/75 backdrop-blur-sm px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/90">
                        {book.contentType === 'webnovel'
                          ? 'Novel'
                          : book.contentType === 'manga'
                            ? 'Manga'
                            : book.contentType === 'webtoon'
                              ? 'Webtoon'
                              : 'Ebook'}
                      </span>
                      <span className="rounded-md bg-black/75 backdrop-blur-sm px-1.5 py-0.5 text-[10px] font-medium text-[#c4b5fd]">
                        {book.chapterCount} ch
                      </span>
                    </div>

                    {/* Bottom gradient + progress bar */}
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/45 to-transparent pt-8 pb-2 px-2.5">
                      <div className="flex items-center justify-between text-[10px] text-white/80 mb-1">
                        <span>
                          {book.currentChapterNumber > 0
                            ? `Ch. ${book.currentChapterNumber}`
                            : STATUS_LABELS[book.status]}
                        </span>
                        {pct > 0 && <span>{pct}%</span>}
                      </div>
                      <div className="h-1 rounded-full bg-white/20 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#8b6cff]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  <h3 className="mt-2.5 text-sm font-semibold text-[#ececf1] group-hover:text-[#c4b5fd] transition line-clamp-2 leading-snug">
                    {book.title}
                  </h3>
                  <p className="mt-0.5 text-xs text-[#808094] truncate">{book.author}</p>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
