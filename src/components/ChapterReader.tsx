import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignJustify,
  AlignLeft,
  ArrowLeft,
  ArrowUp,
  Bookmark as BookmarkIcon,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Home,
  List,
  Loader2,
  Minus,
  Pause,
  Plus,
  RotateCcw,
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
import { ModalDialog } from './ModalDialog';

interface ChapterReaderProps {
  book: Book;
  chapters: Chapter[];
  chapter: Chapter;
  preferences: ReaderPreferences;
  chapterBookmark?: Bookmark | null;
  onBackToBook: () => void;
  onGoHome: () => void;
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
  onGoHome,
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
  const [chromeVisible, setChromeVisible] = useState(true);
  const [dockHidden, setDockHidden] = useState(false);
  const [scrollProgress, setScrollProgress] = useState(0);
  const lastScrollY = useRef(0);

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

  // Manga / Manhwa display mode (defaults to vertical strip for seamless scrolling)
  const [mangaMode, setMangaMode] = useState<'strip' | 'single'>('strip');
  const [mangaPageIndex, setMangaPageIndex] = useState(0);

  // Manga QoL preferences (with safe defaults for existing saved prefs)
  const mangaWidth = preferences.mangaWidth ?? DEFAULT_PREFERENCES.mangaWidth ?? 840;
  const mangaContinuousScroll =
    preferences.mangaContinuousScroll ?? DEFAULT_PREFERENCES.mangaContinuousScroll ?? true;
  const mangaPageGap = preferences.mangaPageGap ?? DEFAULT_PREFERENCES.mangaPageGap ?? 0;
  const mangaBrightness = preferences.mangaBrightness ?? DEFAULT_PREFERENCES.mangaBrightness ?? 100;

  // Continuous scroll & 3-chapter image preloading state
  const [chapterPagesMap, setChapterPagesMap] = useState<Record<string, string[]>>({});
  const [loadingExtraChapterIds, setLoadingExtraChapterIds] = useState<Record<string, boolean>>({});
  const [streamChapterIds, setStreamChapterIds] = useState<string[]>([chapter.id]);
  const streamChapterIdsRef = useRef<string[]>([chapter.id]);
  const preloadedImageUrlsRef = useRef<Set<string>>(new Set());
  const sentinelRef = useRef<HTMLDivElement>(null);
  const chapterSectionRefs = useRef<Map<string, HTMLElement>>(new Map());
  const lastTrackedChapterIdRef = useRef<string>(chapter.id);

  // Text-to-Speech
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [ttsRate, setTtsRate] = useState(1.0);

  const theme = READER_THEMES[preferences.theme] || READER_THEMES.fenrir;
  const isLightReader = preferences.theme === 'sepia' || preferences.theme === 'light';

  const currentIdx = useMemo(
    () => chapters.findIndex((c) => c.id === chapter.id),
    [chapters, chapter.id]
  );
  const prevChapter = currentIdx > 0 ? chapters[currentIdx - 1] : null;
  const nextChapter =
    currentIdx >= 0 && currentIdx < chapters.length - 1 ? chapters[currentIdx + 1] : null;

  const isImageBook = book.contentType === 'manga' || book.contentType === 'webtoon';
  const isImageChapter =
    chapter.chapterType === 'images' ||
    loadedPages.length > 0 ||
    (isImageBook && !loadedContent.trim());
  const isChapterImages = (c: Chapter) =>
    c.chapterType === 'images' || (c.pages?.length || 0) > 0 || isImageBook;

  const preloadImageUrls = (urls: string[]) => {
    if (typeof window === 'undefined') return;
    for (const url of urls) {
      if (!url || preloadedImageUrlsRef.current.has(url)) continue;
      preloadedImageUrlsRef.current.add(url);
      const img = new window.Image();
      img.decoding = 'async';
      img.src = url;
    }
  };

  useEffect(() => {
    streamChapterIdsRef.current = streamChapterIds;
  }, [streamChapterIds]);

  // Keep stream anchored cleanly when chapter changes manually vs via continuous scroll
  useEffect(() => {
    lastTrackedChapterIdRef.current = chapter.id;
    const isInCurrentStream =
      isImageChapter &&
      mangaMode === 'strip' &&
      mangaContinuousScroll &&
      streamChapterIdsRef.current.includes(chapter.id);

    if (!isInCurrentStream) {
      setStreamChapterIds([chapter.id]);
      streamChapterIdsRef.current = [chapter.id];
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      setScrollProgress(0);
      setChromeVisible(true);
      setMangaPageIndex(0);
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      setTtsPlaying(false);
    }
  }, [chapter.id, isImageChapter, mangaMode, mangaContinuousScroll]);

  // When turning continuous scroll off or switching to single page, collapse stream to active chapter
  useEffect(() => {
    if (!mangaContinuousScroll || mangaMode !== 'strip') {
      setStreamChapterIds([chapter.id]);
      streamChapterIdsRef.current = [chapter.id];
    }
  }, [mangaContinuousScroll, mangaMode, chapter.id]);

  // Fetch active chapter content from Google Drive when Drive-backed, else use inline content
  useEffect(() => {
    let cancelled = false;
    setContentError(null);
    setNeedsDriveReconnect(false);

    if (!chapter.driveFileId) {
      const inlinePages = chapter.pages || [];
      setLoadedContent(chapter.content || '');
      setLoadedPages(inlinePages);
      if ((chapter.chapterType === 'images' || inlinePages.length > 0) && inlinePages.length > 0) {
        setChapterPagesMap((prev) => ({ ...prev, [chapter.id]: inlinePages }));
        preloadImageUrls(inlinePages);
      }
      setContentLoading(false);
      return;
    }

    // If already cached in chapterPagesMap (from preloading / continuous scroll), render instantly
    if (isImageChapter && chapterPagesMap[chapter.id]?.length) {
      setLoadedPages(chapterPagesMap[chapter.id]);
      setContentLoading(false);
      return;
    }

    setContentLoading(true);
    fetchChapterContent(chapter)
      .then((data) => {
        if (cancelled) return;
        const pages = data.pages || [];
        setLoadedContent(data.content || '');
        setLoadedPages(pages);
        if (pages.length > 0) {
          setChapterPagesMap((prev) => ({ ...prev, [chapter.id]: pages }));
          preloadImageUrls(pages);
        }
        setContentLoading(false);

        // For text chapters, keep preloading next 1 chapter
        if (pages.length === 0 && !isImageBook && nextChapter?.driveFileId) {
          fetchChapterContent(nextChapter).catch(() => {});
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
  }, [
    chapter.id,
    chapter.driveFileId,
    chapter.content,
    chapter.pages,
    chapter.chapterType,
    isImageBook,
    nextChapter?.id,
    nextChapter?.driveFileId,
    reloadNonce,
  ]);

  // For Manga/Manhwa: preload ALL images for the active/tail chapter AND the next 3 chapters
  const tailChapterId =
    isImageChapter && mangaMode === 'strip' && mangaContinuousScroll
      ? streamChapterIds[streamChapterIds.length - 1] || chapter.id
      : chapter.id;

  const tailIdx = useMemo(
    () => chapters.findIndex((c) => c.id === tailChapterId),
    [chapters, tailChapterId]
  );

  useEffect(() => {
    if (!isImageChapter || tailIdx < 0) return;
    let cancelled = false;

    const upcoming = chapters
      .slice(tailIdx + 1, tailIdx + 4)
      .filter((c) => isChapterImages(c));

    for (const target of upcoming) {
      if (chapterPagesMap[target.id]?.length) {
        preloadImageUrls(chapterPagesMap[target.id]);
        continue;
      }
      if (!target.driveFileId) {
        const inlinePages = target.pages || [];
        if (inlinePages.length > 0) {
          setChapterPagesMap((prev) => ({ ...prev, [target.id]: inlinePages }));
          preloadImageUrls(inlinePages);
        }
        continue;
      }

      fetchChapterContent(target)
        .then((data) => {
          if (cancelled) return;
          const pages = data.pages || [];
          if (pages.length > 0) {
            setChapterPagesMap((prev) =>
              prev[target.id] ? prev : { ...prev, [target.id]: pages }
            );
            preloadImageUrls(pages);
          }
        })
        .catch(() => {
          // Silent background preload failure; will retry if user opens/reaches chapter
        });
    }

    return () => {
      cancelled = true;
    };
  }, [isImageChapter, isImageBook, tailIdx, chapters, chapterPagesMap]);

  // Count how many of the next 3 image chapters are already preloaded
  const preloadedAheadCount = useMemo(() => {
    if (!isImageChapter || currentIdx < 0) return 0;
    const nextThree = chapters
      .slice(currentIdx + 1, currentIdx + 4)
      .filter((c) => isChapterImages(c));
    return nextThree.filter(
      (c) => Boolean(chapterPagesMap[c.id]?.length) || (!c.driveFileId && (c.pages?.length || 0) > 0)
    ).length;
  }, [isImageChapter, isImageBook, currentIdx, chapters, chapterPagesMap]);

  // Continuous scroll: append the next chapter seamlessly when nearing the bottom
  useEffect(() => {
    if (
      !isImageChapter ||
      mangaMode !== 'strip' ||
      !mangaContinuousScroll ||
      contentLoading
    ) {
      return;
    }

    const sentinel = sentinelRef.current;
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        const currentStream = streamChapterIdsRef.current;
        const lastId = currentStream[currentStream.length - 1];
        const lastIndex = chapters.findIndex((c) => c.id === lastId);
        if (lastIndex < 0 || lastIndex >= chapters.length - 1) return;

        const nextCh = chapters[lastIndex + 1];
        if (!nextCh || !isChapterImages(nextCh)) return;
        if (currentStream.includes(nextCh.id)) return;

        setStreamChapterIds((prev) => (prev.includes(nextCh.id) ? prev : [...prev, nextCh.id]));

        if (!chapterPagesMap[nextCh.id]?.length && nextCh.driveFileId) {
          setLoadingExtraChapterIds((prev) => ({ ...prev, [nextCh.id]: true }));
          fetchChapterContent(nextCh)
            .then((data) => {
              const pages = data.pages || [];
              setChapterPagesMap((prev) => ({ ...prev, [nextCh.id]: pages }));
              preloadImageUrls(pages);
            })
            .catch(() => {})
            .finally(() => {
              setLoadingExtraChapterIds((prev) => {
                const next = { ...prev };
                delete next[nextCh.id];
                return next;
              });
            });
        }
      },
      { rootMargin: '1400px 0px' }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    isImageChapter,
    isImageBook,
    mangaMode,
    mangaContinuousScroll,
    contentLoading,
    chapters,
    chapterPagesMap,
    streamChapterIds.length,
  ]);

  // Track which chapter in the continuous scroll stream is currently visible and sync progress
  useEffect(() => {
    if (
      !isImageChapter ||
      mangaMode !== 'strip' ||
      !mangaContinuousScroll ||
      streamChapterIds.length <= 1
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible.length === 0) return;

        const visibleId = visible[0].target.getAttribute('data-chapter-id');
        if (!visibleId || visibleId === lastTrackedChapterIdRef.current) return;

        const found = chapters.find((c) => c.id === visibleId);
        if (found) {
          lastTrackedChapterIdRef.current = found.id;
          onSelectChapter(found);
        }
      },
      { rootMargin: '-25% 0px -55% 0px', threshold: [0, 0.1, 0.25] }
    );

    streamChapterIds.forEach((id) => {
      const el = chapterSectionRefs.current.get(id);
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, [
    isImageChapter,
    mangaMode,
    mangaContinuousScroll,
    streamChapterIds,
    chapters,
    onSelectChapter,
  ]);

  const paragraphs = useMemo(() => {
    if (isImageChapter) return [];
    return (loadedContent || '')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
  }, [loadedContent, isImageChapter]);

  // Reading progress bar + auto-hide top bar on scroll down (Fenrir Realm behavior)
  useEffect(() => {
    const onScroll = () => {
      const y = window.scrollY;
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      setScrollProgress(docHeight > 0 ? Math.min(100, Math.max(0, (y / docHeight) * 100)) : 0);

      if (y < 80) {
        setChromeVisible(true);
      } else if (y > lastScrollY.current + 12 && !showSettings && !showToc) {
        setChromeVisible(false);
      } else if (y < lastScrollY.current - 12) {
        setChromeVisible(true);
      }
      lastScrollY.current = y;
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [showSettings, showToc]);

  useEffect(() => {
    setExcerpt(chapterBookmark?.excerpt || '');
    setNote(chapterBookmark?.note || '');
  }, [chapterBookmark, chapter.id]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.key === 'Escape') {
        setShowToc(false);
        setShowSettings(false);
      } else if (e.key === 'ArrowLeft' && prevChapter) {
        onSelectChapter(prevChapter);
      } else if (e.key === 'ArrowRight' && nextChapter) {
        onSelectChapter(nextChapter);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [prevChapter, nextChapter, onSelectChapter]);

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

  const hoverSurface = isLightReader ? 'hover:bg-black/8' : 'hover:bg-white/10';
  const subtlePillBg = isLightReader ? 'bg-black/6' : 'bg-white/8';

  const clampStep = (val: number, delta: number, min: number, max: number, digits = 0) => {
    const next = Math.min(max, Math.max(min, val + delta));
    return digits > 0 ? Number(next.toFixed(digits)) : Math.round(next);
  };

  return (
    <div
      className="min-h-screen transition-colors duration-200 pb-24"
      style={{ backgroundColor: theme.bg, color: theme.text }}
    >
      {/* Fenrir Realm 3px Crimson Reading Progress Bar */}
      <div className="fixed top-0 inset-x-0 h-[3px] z-50 bg-transparent pointer-events-none">
        <div
          className="h-full bg-[#cf2925] transition-[width] duration-100"
          style={{ width: `${scrollProgress}%` }}
        />
      </div>

      {/* Minimal Auto-Hiding Top Reader Header */}
      <header
        className={`fixed top-[3px] inset-x-0 z-30 border-b backdrop-blur-md transition-transform duration-200 ${
          chromeVisible ? 'translate-y-0' : '-translate-y-[120%]'
        }`}
        style={{
          backgroundColor: `${theme.bg}e8`,
          borderColor: theme.border,
        }}
      >
        <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={onGoHome}
              className={`p-2 rounded-md transition cursor-pointer shrink-0 ${hoverSurface}`}
              title="Library"
              aria-label="Library"
            >
              <Home className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onBackToBook}
              className={`p-2 rounded-md transition cursor-pointer shrink-0 ${hoverSurface}`}
              title="Back to book"
              aria-label="Back to book"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0 pl-1">
              <p className="text-xs truncate" style={{ color: theme.muted }}>
                {book.title}
              </p>
              <p className="text-xs font-semibold truncate tabular-nums">
                Chapter {chapter.chapterNumber} of {chapters.length}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onGoHome}
            className="hidden sm:inline-flex items-center justify-center rounded-md overflow-hidden border border-white/10 shrink-0 cursor-pointer hover:scale-105 transition-transform"
            title="ReadMe"
            aria-label="Go to library"
          >
            <img src="/art/emblem.jpg" alt="" aria-hidden="true" className="w-7 h-7 object-cover" />
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setShowSettings(false);
                setShowToc(true);
              }}
              className={`p-2 rounded-md transition cursor-pointer ${hoverSurface}`}
              title="Chapters"
              aria-label="Chapters"
            >
              <List className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setDockHidden((v) => !v);
                setShowSettings(false);
              }}
              className={`p-2 rounded-md transition cursor-pointer ${hoverSurface}`}
              title={dockHidden ? 'Show floating dock' : 'Hide floating dock'}
              aria-label={dockHidden ? 'Show floating dock' : 'Hide floating dock'}
            >
              {dockHidden ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Centered Reading Column */}
      <main
        className={`mx-auto pt-24 pb-12 ${
          isImageChapter && mangaWidth === 0
            ? 'px-0 sm:px-4'
            : 'px-5 sm:px-8 lg:px-12'
        }`}
        style={{
          maxWidth: isImageChapter
            ? mangaWidth === 0
              ? '100%'
              : `${mangaWidth}px`
            : preferences.maxWidth === 0
              ? '100%'
              : `${preferences.maxWidth}px`,
        }}
      >
        <div className="text-center mb-12">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">{chapter.title}</h1>
          <div
            className="mt-3 flex items-center justify-center gap-4 text-xs tabular-nums"
            style={{ color: theme.muted }}
          >
            <span>{chapter.readTimeMinutes} min read</span>
            <span>{formatShortDate(chapter.addedAt)}</span>
          </div>
        </div>

        {contentLoading ? (
          <div className="py-24 flex flex-col items-center justify-center gap-3">
            <Loader2 className="w-7 h-7 animate-spin text-[#cf2925]" />
            <p className="text-xs" style={{ color: theme.muted }}>
              Loading chapter from Google Drive…
            </p>
          </div>
        ) : contentError ? (
          <div
            role="alert"
            className="rounded-xl border p-8 text-center space-y-4"
            style={{ borderColor: theme.border, backgroundColor: theme.surface }}
          >
            <p className="text-sm font-medium text-rose-400">{contentError}</p>
            {needsDriveReconnect ? (
              <button
                type="button"
                onClick={async () => {
                  const ok = await onRequireDriveAuth();
                  if (ok) setReloadNonce((n) => n + 1);
                }}
                className="inline-flex items-center gap-2 rounded-md bg-[#cf2925] hover:bg-[#b6221e] px-5 py-2.5 text-xs font-semibold text-[#fff1f2] cursor-pointer"
              >
                Connect Google Drive
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-medium cursor-pointer ${subtlePillBg}`}
              >
                Retry
              </button>
            )}
          </div>
        ) : isImageChapter ? (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-center gap-2 px-4">
              <button
                type="button"
                onClick={() => setMangaMode('strip')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  mangaMode === 'strip' ? 'bg-[#cf2925] text-[#fff1f2]' : subtlePillBg
                }`}
              >
                Vertical strip ({loadedPages.length})
              </button>
              <button
                type="button"
                onClick={() => setMangaMode('single')}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  mangaMode === 'single' ? 'bg-[#cf2925] text-[#fff1f2]' : subtlePillBg
                }`}
              >
                Single page
              </button>
              {mangaMode === 'strip' && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdatePreferences({ mangaContinuousScroll: !mangaContinuousScroll })
                  }
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    mangaContinuousScroll ? 'bg-[#cf2925]/15 text-[#e4423b]' : subtlePillBg
                  }`}
                >
                  Continuous scroll: {mangaContinuousScroll ? 'On' : 'Off'}
                </button>
              )}

              {/* Direct inline image width slider for manga/manhwa */}
              <div
                className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs ${subtlePillBg}`}
              >
                <span style={{ color: theme.muted }}>Width</span>
                <input
                  type="range"
                  min={320}
                  max={1600}
                  step={40}
                  aria-label="Image width"
                  value={mangaWidth === 0 ? 1600 : Math.min(1600, Math.max(320, mangaWidth))}
                  onChange={(e) => onUpdatePreferences({ mangaWidth: Number(e.target.value) })}
                  className="w-24 sm:w-32 cursor-pointer"
                />
                <span className="font-medium tabular-nums w-12 text-right">
                  {mangaWidth === 0 ? 'Full' : `${mangaWidth}px`}
                </span>
                <button
                  type="button"
                  onClick={() => onUpdatePreferences({ mangaWidth: mangaWidth === 0 ? 840 : 0 })}
                  className={`rounded px-1.5 py-0.5 text-[11px] font-medium cursor-pointer ${
                    mangaWidth === 0 ? 'bg-[#cf2925] text-[#fff1f2]' : hoverSurface
                  }`}
                >
                  Full
                </button>
              </div>
            </div>

            {mangaMode === 'strip' ? (
              <div className="flex flex-col items-center w-full">
                {(mangaContinuousScroll ? streamChapterIds : [chapter.id]).map((cid, streamPos) => {
                  const chObj = chapters.find((c) => c.id === cid) || chapter;
                  const pages =
                    cid === chapter.id
                      ? chapterPagesMap[cid] || loadedPages
                      : chapterPagesMap[cid] || chObj.pages || [];
                  const isLoadingCh = Boolean(loadingExtraChapterIds[cid]);

                  return (
                    <section
                      key={cid}
                      data-chapter-id={cid}
                      ref={(el) => {
                        if (el) chapterSectionRefs.current.set(cid, el);
                        else chapterSectionRefs.current.delete(cid);
                      }}
                      className="w-full flex flex-col items-center"
                    >
                      {streamPos > 0 && (
                        <div
                          className="w-full my-10 py-6 border-y text-center px-4"
                          style={{ borderColor: theme.border }}
                        >
                          <p className="text-xs font-medium tabular-nums" style={{ color: theme.muted }}>
                            Chapter {chObj.chapterNumber} of {chapters.length}
                          </p>
                          <h2 className="mt-1 text-lg sm:text-xl font-semibold tracking-tight">
                            {chObj.title}
                          </h2>
                        </div>
                      )}

                      {isLoadingCh && pages.length === 0 ? (
                        <div
                          className="py-16 flex items-center justify-center gap-2 text-xs"
                          style={{ color: theme.muted }}
                        >
                          <Loader2 className="w-4 h-4 animate-spin text-[#cf2925]" />
                          <span>Loading Chapter {chObj.chapterNumber}…</span>
                        </div>
                      ) : (
                        <div
                          className="w-full flex flex-col items-center"
                          style={{
                            gap: `${mangaPageGap}px`,
                            filter:
                              mangaBrightness < 100
                                ? `brightness(${mangaBrightness}%)`
                                : undefined,
                          }}
                        >
                          {pages.map((src, idx) => (
                            <img
                              key={`${cid}-${idx}`}
                              src={src}
                              alt={`Chapter ${chObj.chapterNumber}, Page ${idx + 1}`}
                              className="w-full block select-none"
                              loading="eager"
                              decoding="async"
                            />
                          ))}
                        </div>
                      )}
                    </section>
                  );
                })}

                {mangaContinuousScroll && tailIdx >= 0 && tailIdx < chapters.length - 1 && (
                  <div
                    ref={sentinelRef}
                    className="w-full py-10 flex items-center justify-center text-xs"
                    style={{ color: theme.muted }}
                  >
                    <Loader2 className="w-4 h-4 animate-spin mr-2 text-[#cf2925]" />
                    <span>Loading next chapter…</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center space-y-4">
                {loadedPages[mangaPageIndex] && (
                  <img
                    src={loadedPages[mangaPageIndex]}
                    alt={`Page ${mangaPageIndex + 1}`}
                    className="w-full rounded-md cursor-pointer select-none"
                    style={{
                      filter:
                        mangaBrightness < 100 ? `brightness(${mangaBrightness}%)` : undefined,
                    }}
                    loading="eager"
                    decoding="async"
                    onClick={() => {
                      if (mangaPageIndex < loadedPages.length - 1) {
                        setMangaPageIndex((i) => i + 1);
                      } else if (nextChapter) {
                        onSelectChapter(nextChapter);
                      }
                    }}
                  />
                )}
                <div className="flex items-center gap-4 text-xs tabular-nums">
                  <button
                    type="button"
                    disabled={mangaPageIndex === 0}
                    onClick={() => setMangaPageIndex((i) => Math.max(0, i - 1))}
                    className={`rounded-md px-3 py-1.5 disabled:opacity-40 cursor-pointer ${subtlePillBg}`}
                  >
                    Previous page
                  </button>
                  <span>
                    Page {mangaPageIndex + 1} of {loadedPages.length}
                  </span>
                  <button
                    type="button"
                    disabled={mangaPageIndex >= loadedPages.length - 1 && !nextChapter}
                    onClick={() => {
                      if (mangaPageIndex < loadedPages.length - 1) {
                        setMangaPageIndex((i) => i + 1);
                      } else if (nextChapter) {
                        onSelectChapter(nextChapter);
                      }
                    }}
                    className={`rounded-md px-3 py-1.5 disabled:opacity-40 cursor-pointer ${subtlePillBg}`}
                  >
                    {mangaPageIndex >= loadedPages.length - 1 && nextChapter
                      ? 'Next chapter'
                      : 'Next page'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <article
            className={FONT_CLASS_MAP[preferences.fontFamily] || 'font-reader-sans'}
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

        {/* Post-Chapter Navigation Footer */}
        {!(
          isImageChapter &&
          mangaMode === 'strip' &&
          mangaContinuousScroll &&
          tailIdx < chapters.length - 1
        ) && (
          <>
            <nav
              aria-label="Chapter navigation"
              className="mt-16 pt-8 border-t flex items-center justify-between gap-3 px-4"
              style={{ borderColor: theme.border }}
            >
              <button
                type="button"
                disabled={!prevChapter}
                onClick={() => prevChapter && onSelectChapter(prevChapter)}
                className={`inline-flex items-center gap-2 rounded-md px-4 py-2.5 text-sm font-medium border transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${hoverSurface}`}
                style={{ borderColor: theme.border }}
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Previous chapter</span>
              </button>

              <button
                type="button"
                disabled={!nextChapter}
                onClick={() => nextChapter && onSelectChapter(nextChapter)}
                className="inline-flex items-center gap-2 rounded-md px-5 py-2.5 text-sm font-semibold bg-[#cf2925] hover:bg-[#b6221e] text-[#fff1f2] transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
              >
                <span>Next chapter</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </nav>

            <p className="mt-4 text-center text-xs" style={{ color: theme.muted }}>
              Use ← and → arrow keys to navigate between chapters
            </p>
          </>
        )}
      </main>

      {/* Fenrir Realm Floating AA Settings Popover (anchored above dock) */}
      {showSettings && !dockHidden && (
        <div
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-40 w-[calc(100vw-2rem)] max-w-md max-h-[calc(100dvh-7rem)] overflow-y-auto rounded-xl border shadow-2xl p-5 space-y-5"
          style={{
            backgroundColor: theme.surface,
            borderColor: theme.border,
            color: theme.text,
          }}
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Reader settings</h2>
            <button
              type="button"
              onClick={() => setShowSettings(false)}
              aria-label="Close reader settings"
              className={`p-1 rounded-md cursor-pointer ${hoverSurface}`}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* 5 Theme Swatches */}
          <div className="grid grid-cols-5 gap-2">
            {(Object.keys(READER_THEMES) as ReaderThemeId[]).map((tid) => {
              const t = READER_THEMES[tid];
              const active = preferences.theme === tid;
              return (
                <button
                  key={tid}
                  type="button"
                  onClick={() => onUpdatePreferences({ theme: tid })}
                  className={`flex flex-col items-center gap-1.5 p-2 rounded-lg border text-xs transition cursor-pointer ${
                    active ? 'border-[#cf2925]' : ''
                  }`}
                  style={{
                    borderColor: active ? '#cf2925' : theme.border,
                  }}
                >
                  <span
                    className="w-6 h-6 rounded-full border border-white/20"
                    style={{ backgroundColor: t.swatch }}
                  />
                  <span className="text-[11px] truncate w-full text-center">{t.name}</span>
                </button>
              );
            })}
          </div>

          {isImageChapter ? (
            /* Manga / Manhwa Reader QoL Settings */
            <div className="space-y-4 text-xs">
              {/* Reading mode */}
              <div className="space-y-1.5">
                <span style={{ color: theme.muted }}>Reading mode</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ['strip', 'Vertical strip'],
                      ['single', 'Single page'],
                    ] as const
                  ).map(([val, label]) => {
                    const active = mangaMode === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setMangaMode(val)}
                        className={`py-1.5 rounded-md border font-medium transition cursor-pointer ${
                          active ? 'bg-[#cf2925] text-[#fff1f2] border-[#cf2925]' : hoverSurface
                        }`}
                        style={active ? undefined : { borderColor: theme.border }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Continuous scroll toggle + preload status */}
              {mangaMode === 'strip' && (
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="block font-medium">Continuous chapters</span>
                    <span className="text-[11px]" style={{ color: theme.muted }}>
                      {preloadedAheadCount > 0
                        ? `Next ${preloadedAheadCount} ${preloadedAheadCount === 1 ? 'chapter' : 'chapters'} preloaded`
                        : 'Scroll straight into the next chapter'}
                    </span>
                  </div>
                  <div
                    className="inline-flex rounded-md border p-0.5 shrink-0"
                    style={{ borderColor: theme.border }}
                  >
                    <button
                      type="button"
                      onClick={() => onUpdatePreferences({ mangaContinuousScroll: true })}
                      className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                        mangaContinuousScroll ? 'bg-[#cf2925] text-[#fff1f2]' : ''
                      }`}
                    >
                      On
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdatePreferences({ mangaContinuousScroll: false })}
                      className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                        !mangaContinuousScroll ? 'bg-[#cf2925] text-[#fff1f2]' : ''
                      }`}
                    >
                      Off
                    </button>
                  </div>
                </div>
              )}

              {/* Image width presets + custom slider */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span style={{ color: theme.muted }}>Image width</span>
                  <span className="font-medium tabular-nums">
                    {mangaWidth === 0 ? 'Full' : `${mangaWidth}px`}
                  </span>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      ['Compact', 680],
                      ['Standard', 840],
                      ['Wide', 1120],
                      ['Full', 0],
                    ] as const
                  ).map(([label, width]) => {
                    const active = mangaWidth === width;
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => onUpdatePreferences({ mangaWidth: width })}
                        className={`py-1.5 rounded-md border font-medium transition cursor-pointer ${
                          active ? 'bg-[#cf2925] text-[#fff1f2] border-[#cf2925]' : hoverSurface
                        }`}
                        style={active ? undefined : { borderColor: theme.border }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Decrease image width"
                    onClick={() => {
                      const current = mangaWidth === 0 ? 1600 : mangaWidth;
                      onUpdatePreferences({
                        mangaWidth: clampStep(current, -40, 320, 1600),
                      });
                    }}
                    className={`p-1.5 rounded-md border cursor-pointer shrink-0 ${hoverSurface}`}
                    style={{ borderColor: theme.border }}
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <input
                    type="range"
                    min={320}
                    max={1600}
                    step={40}
                    aria-label="Custom image width"
                    value={mangaWidth === 0 ? 1600 : Math.min(1600, Math.max(320, mangaWidth))}
                    onChange={(e) => onUpdatePreferences({ mangaWidth: Number(e.target.value) })}
                    className="flex-1 cursor-pointer"
                  />
                  <button
                    type="button"
                    aria-label="Increase image width"
                    onClick={() => {
                      const current = mangaWidth === 0 ? 1600 : mangaWidth;
                      onUpdatePreferences({
                        mangaWidth: clampStep(current, 40, 320, 1600),
                      });
                    }}
                    className={`p-1.5 rounded-md border cursor-pointer shrink-0 ${hoverSurface}`}
                    style={{ borderColor: theme.border }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Page gap (strip mode) + Brightness */}
              <div className="grid grid-cols-2 gap-3">
                {mangaMode === 'strip' && (
                  <div className="space-y-1.5">
                    <span style={{ color: theme.muted }}>Page gap</span>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          [0, 'None'],
                          [8, 'Tight'],
                          [20, 'Wide'],
                        ] as const
                      ).map(([gap, label]) => {
                        const active = mangaPageGap === gap;
                        return (
                          <button
                            key={label}
                            type="button"
                            onClick={() => onUpdatePreferences({ mangaPageGap: gap })}
                            className={`py-1 rounded-md border text-[11px] font-medium transition cursor-pointer ${
                              active
                                ? 'bg-[#cf2925] text-[#fff1f2] border-[#cf2925]'
                                : hoverSurface
                            }`}
                            style={active ? undefined : { borderColor: theme.border }}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className={`space-y-1.5 ${mangaMode !== 'strip' ? 'col-span-2' : ''}`}>
                  <span style={{ color: theme.muted }}>Brightness</span>
                  <div className="grid grid-cols-3 gap-1">
                    {([100, 85, 70] as const).map((level) => {
                      const active = mangaBrightness === level;
                      return (
                        <button
                          key={level}
                          type="button"
                          onClick={() => onUpdatePreferences({ mangaBrightness: level })}
                          className={`py-1 rounded-md border text-[11px] font-medium tabular-nums transition cursor-pointer ${
                            active
                              ? 'bg-[#cf2925] text-[#fff1f2] border-[#cf2925]'
                              : hoverSurface
                          }`}
                          style={active ? undefined : { borderColor: theme.border }}
                        >
                          {level}%
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Font Family Select (body font in dropdown) */}
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="reader-font-select" className="text-xs font-medium" style={{ color: theme.muted }}>
                  Font
                </label>
                <select
                  id="reader-font-select"
                  value={preferences.fontFamily}
                  onChange={(e) =>
                    onUpdatePreferences({ fontFamily: e.target.value as ReaderFontFamily })
                  }
                  className="rounded-md border px-2.5 py-1.5 text-xs font-reader-sans cursor-pointer focus:outline-none"
                  style={{
                    backgroundColor: theme.bg,
                    borderColor: theme.border,
                    color: theme.text,
                  }}
                >
                  <option value="sans">Inter</option>
                  <option value="literata">Literata</option>
                  <option value="serif">Source Serif 4</option>
                  <option value="mono">JetBrains Mono</option>
                </select>
              </div>

              {/* Fenrir Realm Stepper Controls */}
              <div className="grid grid-cols-2 gap-3 text-xs">
                {/* Font size */}
                <div className="space-y-1.5">
                  <span style={{ color: theme.muted }}>Font size</span>
                  <div
                    className="flex items-center justify-between rounded-md border px-1.5 py-1 tabular-nums"
                    style={{ borderColor: theme.border, backgroundColor: theme.bg }}
                  >
                    <button
                      type="button"
                      aria-label="Decrease font size"
                      onClick={() =>
                        onUpdatePreferences({
                          fontSize: clampStep(preferences.fontSize, -1, 14, 28),
                        })
                      }
                      className={`p-1 rounded cursor-pointer ${hoverSurface}`}
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="font-medium">{preferences.fontSize}px</span>
                    <button
                      type="button"
                      aria-label="Increase font size"
                      onClick={() =>
                        onUpdatePreferences({
                          fontSize: clampStep(preferences.fontSize, 1, 14, 28),
                        })
                      }
                      className={`p-1 rounded cursor-pointer ${hoverSurface}`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Line height */}
                <div className="space-y-1.5">
                  <span style={{ color: theme.muted }}>Line height</span>
                  <div
                    className="flex items-center justify-between rounded-md border px-1.5 py-1 tabular-nums"
                    style={{ borderColor: theme.border, backgroundColor: theme.bg }}
                  >
                    <button
                      type="button"
                      aria-label="Decrease line height"
                      onClick={() =>
                        onUpdatePreferences({
                          lineHeight: clampStep(preferences.lineHeight, -0.05, 1.4, 2.2, 2),
                        })
                      }
                      className={`p-1 rounded cursor-pointer ${hoverSurface}`}
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="font-medium">{preferences.lineHeight.toFixed(2)}</span>
                    <button
                      type="button"
                      aria-label="Increase line height"
                      onClick={() =>
                        onUpdatePreferences({
                          lineHeight: clampStep(preferences.lineHeight, 0.05, 1.4, 2.2, 2),
                        })
                      }
                      className={`p-1 rounded cursor-pointer ${hoverSurface}`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Paragraph spacing */}
                <div className="space-y-1.5 col-span-2">
                  <span style={{ color: theme.muted }}>Paragraph gap</span>
                  <div
                    className="flex items-center justify-between rounded-md border px-1.5 py-1 tabular-nums"
                    style={{ borderColor: theme.border, backgroundColor: theme.bg }}
                  >
                    <button
                      type="button"
                      aria-label="Decrease paragraph gap"
                      onClick={() =>
                        onUpdatePreferences({
                          paragraphSpacing: clampStep(preferences.paragraphSpacing, -0.1, 0.8, 2.2, 2),
                        })
                      }
                      className={`p-1 rounded cursor-pointer ${hoverSurface}`}
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="font-medium">{preferences.paragraphSpacing.toFixed(1)}em</span>
                    <button
                      type="button"
                      aria-label="Increase paragraph gap"
                      onClick={() =>
                        onUpdatePreferences({
                          paragraphSpacing: clampStep(preferences.paragraphSpacing, 0.1, 0.8, 2.2, 2),
                        })
                      }
                      className={`p-1 rounded cursor-pointer ${hoverSurface}`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Novel Text Width Presets + Custom Slider */}
              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span style={{ color: theme.muted }}>Text width</span>
                  <span className="font-medium tabular-nums">
                    {preferences.maxWidth === 0 ? 'Full' : `${preferences.maxWidth}px`}
                  </span>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      ['Narrow', 760],
                      ['Medium', 960],
                      ['Wide', 1200],
                      ['Full', 0],
                    ] as const
                  ).map(([label, width]) => {
                    const active = preferences.maxWidth === width;
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => onUpdatePreferences({ maxWidth: width })}
                        className={`py-1.5 rounded-md border text-xs font-medium transition cursor-pointer ${
                          active ? 'bg-[#cf2925] text-[#fff1f2] border-[#cf2925]' : hoverSurface
                        }`}
                        style={active ? undefined : { borderColor: theme.border }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Decrease text width"
                    onClick={() => {
                      const current = preferences.maxWidth === 0 ? 1600 : preferences.maxWidth;
                      onUpdatePreferences({
                        maxWidth: clampStep(current, -40, 560, 1600),
                      });
                    }}
                    className={`p-1.5 rounded-md border cursor-pointer shrink-0 ${hoverSurface}`}
                    style={{ borderColor: theme.border }}
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <input
                    type="range"
                    min={560}
                    max={1600}
                    step={40}
                    aria-label="Custom text width"
                    value={preferences.maxWidth === 0 ? 1600 : Math.min(1600, Math.max(560, preferences.maxWidth))}
                    onChange={(e) => onUpdatePreferences({ maxWidth: Number(e.target.value) })}
                    className="flex-1 cursor-pointer"
                  />
                  <button
                    type="button"
                    aria-label="Increase text width"
                    onClick={() => {
                      const current = preferences.maxWidth === 0 ? 1600 : preferences.maxWidth;
                      onUpdatePreferences({
                        maxWidth: clampStep(current, 40, 560, 1600),
                      });
                    }}
                    className={`p-1.5 rounded-md border cursor-pointer shrink-0 ${hoverSurface}`}
                    style={{ borderColor: theme.border }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Alignment + Audio speed */}
              <div className="flex items-center justify-between gap-3 pt-1">
                <div className="inline-flex rounded-md border p-0.5" style={{ borderColor: theme.border }}>
                  <button
                    type="button"
                    onClick={() => onUpdatePreferences({ textAlign: 'left' })}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                      preferences.textAlign === 'left' ? 'bg-[#cf2925] text-[#fff1f2]' : ''
                    }`}
                  >
                    <AlignLeft className="w-3.5 h-3.5" />
                    Left
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdatePreferences({ textAlign: 'justify' })}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                      preferences.textAlign === 'justify' ? 'bg-[#cf2925] text-[#fff1f2]' : ''
                    }`}
                  >
                    <AlignJustify className="w-3.5 h-3.5" />
                    Justify
                  </button>
                </div>

                <div
                  className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs tabular-nums"
                  style={{ borderColor: theme.border }}
                >
                  <span style={{ color: theme.muted }}>TTS</span>
                  <button
                    type="button"
                    aria-label="Decrease audio speed"
                    onClick={() => setTtsRate((r) => clampStep(r, -0.1, 0.7, 2.0, 1))}
                    className={`p-0.5 rounded cursor-pointer ${hoverSurface}`}
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span>{ttsRate.toFixed(1)}x</span>
                  <button
                    type="button"
                    aria-label="Increase audio speed"
                    onClick={() => setTtsRate((r) => clampStep(r, 0.1, 0.7, 2.0, 1))}
                    className={`p-0.5 rounded cursor-pointer ${hoverSurface}`}
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </>
          )}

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
                mangaWidth: DEFAULT_PREFERENCES.mangaWidth,
                mangaContinuousScroll: DEFAULT_PREFERENCES.mangaContinuousScroll,
                mangaPageGap: DEFAULT_PREFERENCES.mangaPageGap,
                mangaBrightness: DEFAULT_PREFERENCES.mangaBrightness,
              })
            }
            className={`w-full inline-flex items-center justify-center gap-2 rounded-md border py-2 text-xs font-medium transition cursor-pointer ${hoverSurface}`}
            style={{ borderColor: theme.border }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset to defaults
          </button>
        </div>
      )}

      {/* Fenrir Realm Floating Bottom Reader Dock */}
      {!dockHidden && (
        <div
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 rounded-full border px-2 py-1.5 shadow-xl backdrop-blur-md"
          style={{
            backgroundColor: `${theme.surface}f2`,
            borderColor: theme.border,
            color: theme.text,
          }}
          role="toolbar"
          aria-label="Reader controls"
        >
          <button
            type="button"
            disabled={!prevChapter}
            onClick={() => prevChapter && onSelectChapter(prevChapter)}
            className={`w-9 h-9 rounded-full inline-flex items-center justify-center transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${hoverSurface}`}
            title="Previous chapter"
            aria-label="Previous chapter"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              setShowSettings(false);
              setShowToc(true);
            }}
            className={`w-9 h-9 rounded-full inline-flex items-center justify-center transition cursor-pointer ${hoverSurface}`}
            title="Chapters"
            aria-label="Chapters"
          >
            <List className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              setShowToc(false);
              setShowSettings((v) => !v);
            }}
            className={`h-9 px-3 rounded-full inline-flex items-center justify-center text-xs font-semibold transition cursor-pointer ${
              showSettings ? 'bg-[#cf2925] text-[#fff1f2]' : hoverSurface
            }`}
            title="Reader settings"
            aria-label="Reader settings"
            aria-expanded={showSettings}
          >
            AA
          </button>

          <button
            type="button"
            onClick={() => setShowBookmarkModal(true)}
            className={`w-9 h-9 rounded-full inline-flex items-center justify-center transition cursor-pointer ${
              chapterBookmark ? 'text-[#cf2925]' : hoverSurface
            }`}
            title="Bookmark chapter"
            aria-label="Bookmark chapter"
          >
            <BookmarkIcon className={`w-4 h-4 ${chapterBookmark ? 'fill-current' : ''}`} />
          </button>

          {chapter.chapterType === 'text' &&
            typeof window !== 'undefined' &&
            'speechSynthesis' in window && (
              <button
                type="button"
                onClick={toggleTts}
                className={`w-9 h-9 rounded-full inline-flex items-center justify-center transition cursor-pointer ${
                  ttsPlaying ? 'bg-[#cf2925] text-[#fff1f2]' : hoverSurface
                }`}
                title={ttsPlaying ? 'Stop audio' : 'Read aloud'}
                aria-label={ttsPlaying ? 'Stop audio' : 'Read aloud'}
              >
                {ttsPlaying ? <Pause className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
            )}

          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className={`w-9 h-9 rounded-full inline-flex items-center justify-center transition cursor-pointer ${hoverSurface}`}
            title="Scroll to top"
            aria-label="Scroll to top"
          >
            <ArrowUp className="w-4 h-4" />
          </button>

          <button
            type="button"
            disabled={!nextChapter}
            onClick={() => nextChapter && onSelectChapter(nextChapter)}
            className={`w-9 h-9 rounded-full inline-flex items-center justify-center transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${hoverSurface}`}
            title="Next chapter"
            aria-label="Next chapter"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Table of Contents Slide-Over Drawer */}
      {showToc && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex justify-end"
          onClick={(e) => e.target === e.currentTarget && setShowToc(false)}
        >
          <div className="w-full max-w-sm bg-[var(--surface)] text-[var(--fg)] border-l border-[var(--border)] h-full flex flex-col shadow-2xl">
            <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
              <h2 className="text-sm font-semibold">Chapters ({chapters.length})</h2>
              <button
                type="button"
                onClick={() => setShowToc(false)}
                aria-label="Close chapters"
                className="p-1.5 rounded-md text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 border-b border-[var(--border)]">
              <input
                type="search"
                value={tocQuery}
                onChange={(e) => setTocQuery(e.target.value)}
                placeholder="Filter chapters…"
                aria-label="Filter chapters"
                className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none px-3 py-1.5 text-xs text-[var(--fg)]"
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
                    className={`w-full text-left rounded-md px-3 py-2.5 text-xs transition cursor-pointer flex items-center justify-between gap-2 ${
                      active
                        ? 'bg-[var(--primary)]/15 text-[var(--fg)] border border-[var(--primary)]'
                        : 'text-[var(--fg-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)]'
                    }`}
                  >
                    <span className="truncate">
                      <span className="text-[var(--fg-muted)] mr-2 tabular-nums">
                        Ch. {ch.chapterNumber}
                      </span>
                      {ch.title}
                    </span>
                    <span className="text-[11px] text-[var(--fg-muted)] shrink-0 tabular-nums">
                      {ch.readTimeMinutes}m
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Bookmark Native Dialog */}
      <ModalDialog
        open={showBookmarkModal}
        onClose={() => setShowBookmarkModal(false)}
        ariaLabelledBy="bookmark-modal-title"
        className="w-full max-w-md"
      >
        <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
          <h1 id="bookmark-modal-title" className="text-base font-semibold text-[var(--fg)]">
            Bookmark Chapter {chapter.chapterNumber}
          </h1>
          <button
            type="button"
            onClick={() => setShowBookmarkModal(false)}
            aria-label="Close"
            className="p-1 text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 space-y-4">
          <div>
            <label htmlFor="bm-excerpt" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
              Quote
            </label>
            <textarea
              id="bm-excerpt"
              rows={2}
              value={excerpt}
              onChange={(e) => setExcerpt(e.target.value)}
              placeholder="Paste a passage from this chapter…"
              className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none px-3 py-2 text-sm text-[var(--fg)] resize-none"
            />
          </div>
          <div>
            <label htmlFor="bm-note" className="block text-xs font-medium text-[var(--fg-muted)] mb-1">
              Note
            </label>
            <textarea
              id="bm-note"
              rows={3}
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Write a note…"
              className="w-full rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus:border-[var(--primary)] focus:outline-none px-3 py-2 text-sm text-[var(--fg)] resize-none"
            />
          </div>
        </div>
        <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--surface-subtle)] flex items-center justify-between">
          {chapterBookmark ? (
            <button
              type="button"
              onClick={async () => {
                await onDeleteBookmark(chapterBookmark.id);
                setShowBookmarkModal(false);
              }}
              className="text-xs font-medium text-[var(--destructive)] hover:underline cursor-pointer"
            >
              Delete bookmark
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setShowBookmarkModal(false)}
              className="rounded-md px-3.5 py-2 text-sm font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveBookmark}
              disabled={savingBookmark}
              className="rounded-md bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 px-4 py-2 text-sm font-semibold text-[var(--primary-fg)] cursor-pointer"
            >
              {savingBookmark ? 'Saving…' : 'Save bookmark'}
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
