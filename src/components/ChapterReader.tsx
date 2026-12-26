import { useEffect, useMemo, useState } from 'react';
import {
  AlignJustify,
  AlignLeft,
  ArrowLeft,
  Bookmark as BookmarkIcon,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  List,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Settings,
  Volume2,
  X,
} from 'lucide-react';
import { DriveAuthNeededError, fetchChapterContent } from '../api';
import type {
  Book,
  Bookmark,
  Chapter,
  ReaderFontFamily,
  ReaderPreferences,
  ReaderThemeId,
} from '../types';
import { DEFAULT_PREFERENCES, READER_THEMES, formatShortDate } from '../types';

interface ChapterReaderProps {
  book: Book;
  chapters: Chapter[];
  chapter: Chapter;
  preferences: ReaderPreferences;
  chapterBookmark?: Bookmark | null;
  onBackToBook: () => void;
  onSelectChapter: (chapter: Chapter) => void;
  onUpdatePreferences: (updates: Partial<ReaderPreferences>) => void;
  onSaveBookmark: (data: { excerpt: string; note: string }) => Promise<void>;
  onDeleteBookmark: (bookmarkId: string) => Promise<void>;
  onRequireDriveAuth: () => Promise<boolean>;
}

const FONT_CLASS_MAP: Record<ReaderFontFamily, string> = {
  sans: 'font-reader-sans',
  serif: 'font-reader-serif',
  literata: 'font-reader-literata',
  mono: 'font-reader-mono',
};

export function ChapterReader({
  book,
  chapters,
  chapter,
  preferences,
  chapterBookmark,
  onBackToBook,
  onSelectChapter,
  onUpdatePreferences,
  onSaveBookmark,
  onDeleteBookmark,
  onRequireDriveAuth,
}: ChapterReaderProps) {
  const [showToc, setShowToc] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showBookmarkModal, setShowBookmarkModal] = useState(false);
  const [tocQuery, setTocQuery] = useState('');

  // Drive-backed chapter content state
  const [loadedContent, setLoadedContent] = useState<string>(chapter.content || '');
  const [loadedPages, setLoadedPages] = useState<string[]>(chapter.pages || []);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [needsDriveReconnect, setNeedsDriveReconnect] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Bookmark form state
  const [excerpt, setExcerpt] = useState(chapterBookmark?.excerpt || '');
  const [note, setNote] = useState(chapterBookmark?.note || '');
  const [savingBookmark, setSavingBookmark] = useState(false);

  // Manga vs Webtoon display mode (Webtoon defaults to vertical strip; Manga defaults to single page)
  const [imageMode, setImageMode] = useState<'strip' | 'single'>(() =>
    book.contentType === 'manga' ? 'single' : 'strip'
  );
  const [imagePageIndex, setImagePageIndex] = useState(0);

  // Text-to-Speech (browser SpeechSynthesis)
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [ttsRate, setTtsRate] = useState(1.0);

  const theme = READER_THEMES[preferences.theme] || READER_THEMES.fenrir;

  const currentIdx = useMemo(
    () => chapters.findIndex((c) => c.id === chapter.id),
    [chapters, chapter.id]
  );
  const prevChapter = currentIdx > 0 ? chapters[currentIdx - 1] : null;
  const nextChapter =
    currentIdx >= 0 && currentIdx < chapters.length - 1 ? chapters[currentIdx + 1] : null;

  // Load chapter content from Google Drive if Drive-backed, else use inline content
  useEffect(() => {
    let cancelled = false;
    setContentError(null);
    setNeedsDriveReconnect(false);

    if (!chapter.driveFileId) {
      setLoadedContent(chapter.content || '');
      setLoadedPages(chapter.pages || []);
      setContentLoading(false);
      return;
    }

    setContentLoading(true);
    fetchChapterContent(chapter.id, true)
      .then((data) => {
        if (cancelled) return;
        setLoadedContent(data.content || '');
        setLoadedPages(data.pages || []);
        setContentLoading(false);

        // Silently prefetch next chapter in background for instant Next click
        if (nextChapter?.driveFileId) {
          fetchChapterContent(nextChapter.id, true).catch(() => {});
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setContentLoading(false);
        if (err instanceof DriveAuthNeededError) {
          setNeedsDriveReconnect(true);
          setContentError(err.message);
        } else {
          setContentError(err instanceof Error ? err.message : 'Failed to load chapter.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [chapter.id, chapter.driveFileId, chapter.content, chapter.pages, nextChapter?.id, nextChapter?.driveFileId, reloadNonce]);

  const paragraphs = useMemo(() => {
    if (chapter.chapterType === 'images') return [];
    return (loadedContent || '')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
  }, [loadedContent, chapter.chapterType]);

  // Reset scroll to top & stop TTS on chapter change
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    setImagePageIndex(0);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      setTtsPlaying(false);
    }
  }, [chapter.id]);

  // Sync bookmark form when chapterBookmark changes
  useEffect(() => {
    setExcerpt(chapterBookmark?.excerpt || '');
    setNote(chapterBookmark?.note || '');
  }, [chapterBookmark, chapter.id]);

  // Keyboard shortcuts: Left / Right for chapter navigation, Escape to close drawers
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.key === 'Escape') {
        setShowToc(false);
        setShowSettings(false);
        setShowBookmarkModal(false);
      } else if (e.key === 'ArrowLeft' && prevChapter) {
        onSelectChapter(prevChapter);
      } else if (e.key === 'ArrowRight' && nextChapter) {
        onSelectChapter(nextChapter);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [prevChapter, nextChapter, onSelectChapter]);

  // Cleanup TTS on unmount
  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const toggleTts = () => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (ttsPlaying) {
      window.speechSynthesis.cancel();
      setTtsPlaying(false);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(`${chapter.title}. ${loadedContent}`);
    utterance.rate = ttsRate;
    utterance.onend = () => setTtsPlaying(false);
    utterance.onerror = () => setTtsPlaying(false);
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    setTtsPlaying(true);
  };

  const handleSaveBookmark = async () => {
    setSavingBookmark(true);
    try {
      await onSaveBookmark({ excerpt: excerpt.trim(), note: note.trim() });
      setShowBookmarkModal(false);
    } finally {
      setSavingBookmark(false);
    }
  };

  const filteredToc = useMemo(() => {
    const q = tocQuery.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter(
      (c) => c.title.toLowerCase().includes(q) || String(c.chapterNumber).includes(q)
    );
  }, [chapters, tocQuery]);

  return (
    <div
      className="min-h-screen transition-colors duration-200"
      style={{ backgroundColor: theme.bg, color: theme.text }}
    >
      {/* Slim Top Reader Bar */}
      <header
        className="sticky top-0 z-30 backdrop-blur-md border-b transition-colors"
        style={{
          backgroundColor: `${theme.bg}e6`,
          borderColor: theme.border,
        }}
      >
        <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBackToBook}
              className="p-2 rounded-lg hover:bg-white/10 transition cursor-pointer shrink-0"
              title="Back to book"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <p className="text-xs font-medium truncate" style={{ color: theme.muted }}>
                {book.title}
              </p>
              <p className="text-xs font-semibold truncate">
                Ch. {chapter.chapterNumber} / {chapters.length}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {chapter.chapterType === 'text' &&
              loadedContent &&
              typeof window !== 'undefined' &&
              'speechSynthesis' in window && (
                <button
                  type="button"
                  onClick={toggleTts}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
                    ttsPlaying ? 'bg-[#7c5cff] text-white' : 'hover:bg-white/10'
                  }`}
                  title="Listen to chapter"
                >
                  {ttsPlaying ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5" />
                  )}
                  <span className="hidden sm:inline">{ttsPlaying ? 'Stop' : 'Listen'}</span>
                </button>
              )}

            <button
              type="button"
              onClick={() => setShowBookmarkModal(true)}
              className={`p-2 rounded-lg transition cursor-pointer ${
                chapterBookmark ? 'text-[#a78bfa] bg-[#7c5cff]/15' : 'hover:bg-white/10'
              }`}
              title="Bookmark & Note"
            >
              <BookmarkIcon className={`w-4 h-4 ${chapterBookmark ? 'fill-current' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => {
                setShowSettings(false);
                setShowToc(true);
              }}
              className="p-2 rounded-lg hover:bg-white/10 transition cursor-pointer"
              title="Table of Contents"
            >
              <List className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setShowToc(false);
                setShowSettings(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium hover:bg-white/10 transition cursor-pointer"
              title="Reader Settings"
            >
              <Settings className="w-4 h-4" />
              <span className="hidden sm:inline">Aa</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Reading Column */}
      <main
        className="mx-auto px-5 sm:px-8 pt-12 pb-20"
        style={{
          maxWidth: chapter.chapterType === 'images' ? '920px' : `${preferences.maxWidth}px`,
        }}
      >
        {/* Centered Chapter Heading + Metadata Row */}
        <div className="text-center mb-12">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">{chapter.title}</h1>
          <div
            className="mt-3 flex items-center justify-center gap-3 text-xs"
            style={{ color: theme.muted }}
          >
            <span className="inline-flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              {chapter.readTimeMinutes} min read
            </span>
            <span>·</span>
            <span className="inline-flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5" />
              {formatShortDate(chapter.addedAt)}
            </span>
          </div>
        </div>

        {/* Loading / Drive Reconnect State */}
        {contentLoading ? (
          <div className="py-24 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-7 h-7 animate-spin text-[#a78bfa]" />
            <p className="text-xs" style={{ color: theme.muted }}>
              Loading chapter from Google Drive…
            </p>
          </div>
        ) : contentError ? (
          <div
            role="alert"
            className="rounded-2xl border p-8 text-center space-y-4"
            style={{ borderColor: theme.border, backgroundColor: theme.surface }}
          >
            <p className="text-sm font-medium text-rose-300">{contentError}</p>
            {needsDriveReconnect ? (
              <button
                type="button"
                onClick={async () => {
                  const ok = await onRequireDriveAuth();
                  if (ok) setReloadNonce((n) => n + 1);
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-[#7c5cff] hover:bg-[#6b48ff] px-5 py-2.5 text-xs font-semibold text-white cursor-pointer"
              >
                Connect Google Drive
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="inline-flex items-center gap-2 rounded-xl bg-white/10 hover:bg-white/15 px-4 py-2 text-xs font-medium cursor-pointer"
              >
                Retry
              </button>
            )}
          </div>
        ) : chapter.chapterType === 'images' ? (
          /* Manga / Webtoon Image Reader Mode */
          <div className="space-y-6">
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setImageMode('strip')}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  imageMode === 'strip'
                    ? 'bg-[#7c5cff] text-white'
                    : 'bg-white/5 hover:bg-white/10'
                }`}
              >
                Vertical Strip ({loadedPages.length} pages)
              </button>
              <button
                type="button"
                onClick={() => setImageMode('single')}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  imageMode === 'single'
                    ? 'bg-[#7c5cff] text-white'
                    : 'bg-white/5 hover:bg-white/10'
                }`}
              >
                Single Page
              </button>
            </div>

            {imageMode === 'strip' ? (
              <div className="flex flex-col items-center gap-1">
                {loadedPages.map((src, idx) => (
                  <img
                    key={idx}
                    src={src}
                    alt={`Page ${idx + 1}`}
                    className="w-full max-w-3xl rounded-sm"
                    loading="lazy"
                  />
                ))}
              </div>
            ) : (
              <div className="flex flex-col items-center space-y-4">
                {loadedPages[imagePageIndex] && (
                  <img
                    src={loadedPages[imagePageIndex]}
                    alt={`Page ${imagePageIndex + 1}`}
                    className="w-full max-w-3xl rounded-lg shadow-xl cursor-pointer"
                    onClick={() =>
                      setImagePageIndex((i) => Math.min(loadedPages.length - 1, i + 1))
                    }
                  />
                )}
                <div className="flex items-center gap-4 text-xs">
                  <button
                    type="button"
                    disabled={imagePageIndex === 0}
                    onClick={() => setImagePageIndex((i) => Math.max(0, i - 1))}
                    className="rounded-lg px-3 py-1.5 bg-white/10 disabled:opacity-40 cursor-pointer"
                  >
                    Prev Page
                  </button>
                  <span>
                    Page {imagePageIndex + 1} / {loadedPages.length}
                  </span>
                  <button
                    type="button"
                    disabled={imagePageIndex >= loadedPages.length - 1}
                    onClick={() =>
                      setImagePageIndex((i) => Math.min(loadedPages.length - 1, i + 1))
                    }
                    className="rounded-lg px-3 py-1.5 bg-white/10 disabled:opacity-40 cursor-pointer"
                  >
                    Next Page
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Text Chapter Body */
          <article
            className={`${FONT_CLASS_MAP[preferences.fontFamily] || 'font-reader-sans'}`}
            style={{
              fontSize: `${preferences.fontSize}px`,
              lineHeight: preferences.lineHeight,
              textAlign: preferences.textAlign,
            }}
          >
            {paragraphs.map((para, idx) => (
              <p
                key={idx}
                style={{ marginBottom: `${preferences.paragraphSpacing}em` }}
                className="whitespace-pre-line break-words"
              >
                {para}
              </p>
            ))}
          </article>
        )}

        {/* Chapter-by-Chapter Navigation Footer (No Infinite Scroll) */}
        <nav
          className="mt-16 pt-8 border-t flex items-center justify-between gap-3"
          style={{ borderColor: theme.border }}
        >
          <button
            type="button"
            disabled={!prevChapter}
            onClick={() => prevChapter && onSelectChapter(prevChapter)}
            className="inline-flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-medium border transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed hover:bg-white/5"
            style={{ borderColor: theme.border }}
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Previous</span>
          </button>

          <button
            type="button"
            onClick={() => setShowToc(true)}
            className="inline-flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-medium border transition cursor-pointer hover:bg-white/5"
            style={{ borderColor: theme.border, color: theme.muted }}
          >
            <List className="w-4 h-4" />
            <span className="hidden sm:inline">Chapters</span>
          </button>

          <button
            type="button"
            disabled={!nextChapter}
            onClick={() => nextChapter && onSelectChapter(nextChapter)}
            className="inline-flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold bg-[#7c5cff] hover:bg-[#6b48ff] text-white shadow-lg shadow-[#7c5cff]/20 transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <span>Next Chapter</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </nav>

        <p className="mt-4 text-center text-[11px]" style={{ color: theme.muted }}>
          Tip: Use ← and → arrow keys to switch chapters
        </p>
      </main>

      {/* Table of Contents Slide-Over Drawer */}
      {showToc && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex justify-end"
          onClick={(e) => e.target === e.currentTarget && setShowToc(false)}
        >
          <div className="w-full max-w-sm bg-[#15151d] text-[#ececf1] border-l border-[#262635] h-full flex flex-col shadow-2xl">
            <div className="px-5 py-4 border-b border-[#242432] flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">Table of Contents</h2>
                <p className="text-[11px] text-[#8d8d9e]">{chapters.length} chapters</p>
              </div>
              <button
                type="button"
                onClick={() => setShowToc(false)}
                className="p-1.5 rounded-lg text-[#8d8d9e] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 border-b border-[#242432]">
              <input
                type="text"
                value={tocQuery}
                onChange={(e) => setTocQuery(e.target.value)}
                placeholder="Filter chapters…"
                className="w-full rounded-lg bg-[#1d1d28] border border-[#2d2d3f] focus:border-[#7c5cff] focus:outline-none px-3 py-1.5 text-xs text-white"
              />
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filteredToc.map((ch) => {
                const active = ch.id === chapter.id;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      onSelectChapter(ch);
                      setShowToc(false);
                    }}
                    className={`w-full text-left rounded-lg px-3 py-2.5 text-xs transition cursor-pointer flex items-center justify-between gap-2 ${
                      active
                        ? 'bg-[#7c5cff]/20 text-white border border-[#7c5cff]/45'
                        : 'text-[#b8b8c8] hover:bg-[#1f1f2b] hover:text-white'
                    }`}
                  >
                    <span className="truncate">
                      <span className="text-[#7c7c92] mr-2">#{ch.chapterNumber}</span>
                      {ch.title}
                    </span>
                    <span className="text-[10px] text-[#7c7c92] shrink-0">
                      {ch.readTimeMinutes}m
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Reader Settings Drawer */}
      {showSettings && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex justify-end"
          onClick={(e) => e.target === e.currentTarget && setShowSettings(false)}
        >
          <div className="w-full max-w-sm bg-[#15151d] text-[#ececf1] border-l border-[#262635] h-full flex flex-col shadow-2xl">
            <div className="px-5 py-4 border-b border-[#242432] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Reader Appearance</h2>
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="p-1.5 rounded-lg text-[#8d8d9e] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-[#8d8d9e] mb-2.5">
                  Theme
                </label>
                <div className="grid grid-cols-5 gap-2">
                  {(Object.keys(READER_THEMES) as ReaderThemeId[]).map((tid) => {
                    const t = READER_THEMES[tid];
                    const active = preferences.theme === tid;
                    return (
                      <button
                        key={tid}
                        type="button"
                        onClick={() => onUpdatePreferences({ theme: tid })}
                        className={`flex flex-col items-center gap-1.5 p-2 rounded-xl border transition cursor-pointer ${
                          active
                            ? 'border-[#8b6cff] bg-[#7c5cff]/15'
                            : 'border-[#272736] hover:border-[#3d3d54]'
                        }`}
                      >
                        <span
                          className="w-7 h-7 rounded-full border border-white/20 shadow-inner"
                          style={{ backgroundColor: t.swatch }}
                        />
                        <span className="text-[10px] text-[#c4c4d4] truncate w-full text-center">
                          {t.name.split(' ')[0]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-[#8d8d9e] mb-2.5">
                  Font Family
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['sans', 'Inter (Sans)', 'font-reader-sans'],
                      ['literata', 'Literata', 'font-reader-literata'],
                      ['serif', 'Merriweather', 'font-reader-serif'],
                      ['mono', 'JetBrains Mono', 'font-reader-mono'],
                    ] as const
                  ).map(([id, label, cls]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onUpdatePreferences({ fontFamily: id })}
                      className={`px-3 py-2 rounded-xl border text-xs transition cursor-pointer ${cls} ${
                        preferences.fontFamily === id
                          ? 'border-[#8b6cff] bg-[#7c5cff]/15 text-white'
                          : 'border-[#272736] text-[#b4b4c5] hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs mb-2">
                  <span className="text-[#9ca3af] font-medium">Font Size</span>
                  <span className="text-[#c4b5fd] font-semibold">{preferences.fontSize}px</span>
                </div>
                <input
                  type="range"
                  min={14}
                  max={28}
                  step={1}
                  value={preferences.fontSize}
                  onChange={(e) => onUpdatePreferences({ fontSize: Number(e.target.value) })}
                  className="w-full accent-[#7c5cff] cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-2">
                  <span className="text-[#9ca3af] font-medium">Line Height</span>
                  <span className="text-[#c4b5fd] font-semibold">
                    {preferences.lineHeight.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={1.4}
                  max={2.2}
                  step={0.05}
                  value={preferences.lineHeight}
                  onChange={(e) => onUpdatePreferences({ lineHeight: Number(e.target.value) })}
                  className="w-full accent-[#7c5cff] cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-2">
                  <span className="text-[#9ca3af] font-medium">Paragraph Spacing</span>
                  <span className="text-[#c4b5fd] font-semibold">
                    {preferences.paragraphSpacing.toFixed(2)}em
                  </span>
                </div>
                <input
                  type="range"
                  min={0.8}
                  max={2.2}
                  step={0.1}
                  value={preferences.paragraphSpacing}
                  onChange={(e) =>
                    onUpdatePreferences({ paragraphSpacing: Number(e.target.value) })
                  }
                  className="w-full accent-[#7c5cff] cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-2">
                  <span className="text-[#9ca3af] font-medium">Column Width</span>
                  <span className="text-[#c4b5fd] font-semibold">{preferences.maxWidth}px</span>
                </div>
                <input
                  type="range"
                  min={560}
                  max={1040}
                  step={20}
                  value={preferences.maxWidth}
                  onChange={(e) => onUpdatePreferences({ maxWidth: Number(e.target.value) })}
                  className="w-full accent-[#7c5cff] cursor-pointer"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-[#8d8d9e] mb-2.5">
                  Alignment
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onUpdatePreferences({ textAlign: 'left' })}
                    className={`inline-flex items-center justify-center gap-2 py-2 rounded-xl border text-xs transition cursor-pointer ${
                      preferences.textAlign === 'left'
                        ? 'border-[#8b6cff] bg-[#7c5cff]/15 text-white'
                        : 'border-[#272736] text-[#b4b4c5]'
                    }`}
                  >
                    <AlignLeft className="w-3.5 h-3.5" />
                    Left
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdatePreferences({ textAlign: 'justify' })}
                    className={`inline-flex items-center justify-center gap-2 py-2 rounded-xl border text-xs transition cursor-pointer ${
                      preferences.textAlign === 'justify'
                        ? 'border-[#8b6cff] bg-[#7c5cff]/15 text-white'
                        : 'border-[#272736] text-[#b4b4c5]'
                    }`}
                  >
                    <AlignJustify className="w-3.5 h-3.5" />
                    Justify
                  </button>
                </div>
              </div>

              {chapter.chapterType === 'text' && loadedContent && (
                <div>
                  <div className="flex justify-between text-xs mb-2">
                    <span className="text-[#9ca3af] font-medium">Audio Speed (TTS)</span>
                    <span className="text-[#c4b5fd] font-semibold">{ttsRate.toFixed(1)}x</span>
                  </div>
                  <input
                    type="range"
                    min={0.7}
                    max={2.0}
                    step={0.1}
                    value={ttsRate}
                    onChange={(e) => setTtsRate(Number(e.target.value))}
                    className="w-full accent-[#7c5cff] cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={toggleTts}
                    className="mt-2.5 w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#222231] hover:bg-[#2b2b3d] py-2 text-xs font-medium text-white cursor-pointer"
                  >
                    {ttsPlaying ? (
                      <Pause className="w-3.5 h-3.5" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    {ttsPlaying ? 'Stop Reading Aloud' : 'Read Chapter Aloud'}
                  </button>
                </div>
              )}
            </div>

            <div className="p-4 border-t border-[#242432]">
              <button
                type="button"
                onClick={() =>
                  onUpdatePreferences({
                    theme: DEFAULT_PREFERENCES.theme,
                    fontFamily: DEFAULT_PREFERENCES.fontFamily,
                    fontSize: DEFAULT_PREFERENCES.fontSize,
                    lineHeight: DEFAULT_PREFERENCES.lineHeight,
                    paragraphSpacing: DEFAULT_PREFERENCES.paragraphSpacing,
                    maxWidth: DEFAULT_PREFERENCES.maxWidth,
                    textAlign: DEFAULT_PREFERENCES.textAlign,
                  })
                }
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#1f1f2c] hover:bg-[#29293a] py-2.5 text-xs font-medium text-[#c4c4d4] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset to Fenrir Default
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bookmark & Note Modal */}
      {showBookmarkModal && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => e.target === e.currentTarget && setShowBookmarkModal(false)}
        >
          <div className="w-full max-w-md rounded-2xl bg-[#16161e] text-[#ececf1] border border-[#2a2a3a] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#242432] flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">
                Bookmark — Chapter {chapter.chapterNumber}
              </h3>
              <button
                type="button"
                onClick={() => setShowBookmarkModal(false)}
                className="p-1 text-[#8d8d9e] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5">
              <div>
                <label className="block text-xs text-[#9ca3af] mb-1">
                  Quote / Excerpt (optional)
                </label>
                <textarea
                  rows={2}
                  value={excerpt}
                  onChange={(e) => setExcerpt(e.target.value)}
                  placeholder="Paste a memorable line from this chapter…"
                  className="w-full rounded-lg bg-[#1d1d28] border border-[#2e2e40] px-3 py-2 text-xs text-white resize-none"
                />
              </div>
              <div>
                <label className="block text-xs text-[#9ca3af] mb-1">Personal Note</label>
                <textarea
                  rows={3}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Character notes, theories, reminders…"
                  className="w-full rounded-lg bg-[#1d1d28] border border-[#2e2e40] px-3 py-2 text-xs text-white resize-none"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 border-t border-[#242432] bg-[#121218] flex items-center justify-between">
              {chapterBookmark ? (
                <button
                  type="button"
                  onClick={async () => {
                    await onDeleteBookmark(chapterBookmark.id);
                    setShowBookmarkModal(false);
                  }}
                  className="text-xs text-rose-400 hover:underline cursor-pointer"
                >
                  Remove Bookmark
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowBookmarkModal(false)}
                  className="rounded-lg px-3.5 py-2 text-xs text-[#b4b4c4] hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveBookmark}
                  disabled={savingBookmark}
                  className="rounded-lg bg-[#7c5cff] hover:bg-[#6b48ff] px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  {savingBookmark ? 'Saving…' : 'Save Bookmark'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
