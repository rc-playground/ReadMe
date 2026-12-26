import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  CheckCircle2,
  Compass,
  HardDrive,
  Library,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import {
  auth,
  isAuthorizedEmail,
  signOutUser,
} from './firebase';
import {
  connectGoogleDriveInteractive,
  deleteBookmarkApi,
  DriveAuthNeededError,
  fetchBookChapters,
  fetchLibrary,
  saveBookmarkApi,
  savePreferencesApi,
  syncFromDrive,
  updateBookMeta,
} from './api';
import {
  clearAccessToken,
  hasValidAccessToken,
  initGoogleAuth,
} from './services/googleAuth';
import type { Book, Bookmark, Chapter, ContentType, ReaderPreferences, ReadingStatus } from './types';
import { DEFAULT_PREFERENCES } from './types';
import { AuthGate } from './components/AuthGate';
import { LibraryView, type LibraryLayoutMode, type SortKey } from './components/LibraryView';
import { BookDetailView, type BookDetailTab } from './components/BookDetailView';
import { ChapterReader } from './components/ChapterReader';
import { UploadModal } from './components/UploadModal';

type ViewMode = 'library' | 'browse' | 'book' | 'reader';

function getInitialUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const viewParam = params.get('view');
  const view: ViewMode =
    viewParam === 'browse' || viewParam === 'book' || viewParam === 'reader'
      ? viewParam
      : 'library';
  const statusParam = params.get('status');
  const status: 'all' | ReadingStatus =
    statusParam === 'reading' ||
    statusParam === 'plan_to_read' ||
    statusParam === 'completed' ||
    statusParam === 'on_hold' ||
    statusParam === 'dropped'
      ? statusParam
      : 'all';
  const typeParam = params.get('type');
  const type: 'all' | ContentType =
    typeParam === 'webnovel' ||
    typeParam === 'ebook' ||
    typeParam === 'manga' ||
    typeParam === 'webtoon'
      ? typeParam
      : 'all';
  const sortParam = params.get('sort');
  const sort: SortKey =
    sortParam === 'updated' || sortParam === 'added' || sortParam === 'title'
      ? sortParam
      : 'lastRead';
  const layout: LibraryLayoutMode = params.get('layout') === 'list' ? 'list' : 'grid';
  const tabParam = params.get('tab');
  const tab: BookDetailTab =
    tabParam === 'search' || tabParam === 'bookmarks' ? tabParam : 'chapters';

  return {
    view,
    bookId: params.get('book') || null,
    chapterId: params.get('chapter') || null,
    tab,
    status,
    type,
    tag: params.get('tag') || null,
    q: params.get('q') || '',
    sort,
    layout,
  };
}

export default function App() {
  const initial = useMemo(() => getInitialUrlParams(), []);

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [driveConnected, setDriveConnected] = useState(() => hasValidAccessToken());
  const [syncing, setSyncing] = useState(false);
  const [syncBanner, setSyncBanner] = useState<{
    kind: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);
  const autoSyncedRef = useRef(false);

  const [siteTheme, setSiteTheme] = useState<'dark' | 'light'>(() => {
    if (typeof window === 'undefined') return 'dark';
    return window.localStorage.getItem('readme-site-theme') === 'light' ? 'light' : 'dark';
  });

  const [books, setBooks] = useState<Book[]>([]);
  const [booksLoading, setBooksLoading] = useState(false);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [preferences, setPreferences] = useState<ReaderPreferences>({
    ...DEFAULT_PREFERENCES,
    ownerId: '',
    updatedAt: '',
  });

  // Navigation & URL-synced filter state
  const [view, setView] = useState<ViewMode>(initial.view);
  const [selectedBookId, setSelectedBookId] = useState<string | null>(initial.bookId);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(initial.chapterId);
  const [bookTab, setBookTab] = useState<BookDetailTab>(initial.tab);

  const [statusFilter, setStatusFilter] = useState<'all' | ReadingStatus>(initial.status);
  const [typeFilter, setTypeFilter] = useState<'all' | ContentType>(initial.type);
  const [selectedTag, setSelectedTag] = useState<string | null>(initial.tag);
  const [searchQuery, setSearchQuery] = useState(initial.q);
  const [sortBy, setSortBy] = useState<SortKey>(initial.sort);
  const [layoutMode, setLayoutMode] = useState<LibraryLayoutMode>(initial.layout);
  const [filtersOpen, setFiltersOpen] = useState(
    initial.view === 'browse' ||
      initial.status !== 'all' ||
      initial.type !== 'all' ||
      Boolean(initial.tag)
  );

  // Chapters for currently selected book (loaded once per book from Drive toc.json)
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chaptersLoading, setChaptersLoading] = useState(false);
  const chaptersCacheRef = useRef<Map<string, Chapter[]>>(new Map());

  // Upload modal state
  const [uploadModalMode, setUploadModalMode] = useState<'new' | 'append' | null>(null);

  const authorized = Boolean(user && isAuthorizedEmail(user.email, user.emailVerified));

  useEffect(() => {
    initGoogleAuth();
  }, []);

  const loadLibraryFromDrive = useCallback(async () => {
    if (!hasValidAccessToken()) {
      setDriveConnected(false);
      setBooksLoading(false);
      return;
    }
    setBooksLoading(true);
    try {
      const data = await fetchLibrary();
      setBooks(data.books || []);
      setBookmarks(data.bookmarks || []);
      if (data.preferences) {
        setPreferences({
          ...DEFAULT_PREFERENCES,
          ...data.preferences,
        });
      }
    } catch (err: unknown) {
      if (err instanceof DriveAuthNeededError) {
        setDriveConnected(false);
      } else {
        setSyncBanner({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to load library.',
        });
      }
    } finally {
      setBooksLoading(false);
    }
  }, []);

  const handleConnectDrive = useCallback(async (): Promise<boolean> => {
    try {
      const ok = await connectGoogleDriveInteractive();
      const valid = ok || hasValidAccessToken();
      setDriveConnected(valid);
      if (valid) {
        setSyncBanner({ kind: 'success', text: 'Google Drive connected.' });
        await loadLibraryFromDrive();
        return true;
      }
      return false;
    } catch (err: unknown) {
      setSyncBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to connect Google Drive.',
      });
      return false;
    }
  }, [loadLibraryFromDrive]);

  const runDriveSync = useCallback(
    async (silentIfEmpty = false) => {
      if (!hasValidAccessToken()) {
        setDriveConnected(false);
        if (!silentIfEmpty) {
          const ok = await handleConnectDrive();
          if (!ok) return;
        } else {
          return;
        }
      }

      setSyncing(true);
      if (!silentIfEmpty) setSyncBanner(null);

      try {
        const res = await syncFromDrive();
        if (Array.isArray(res.books)) {
          setBooks(res.books);
          chaptersCacheRef.current.clear();
        }
        const totalChanges =
          res.importedBooks +
          res.updatedBooks +
          res.newChapters +
          (res.duplicatesRemoved || 0);
        if (totalChanges > 0) {
          const parts = [];
          if (res.importedBooks > 0)
            parts.push(`${res.importedBooks} new book${res.importedBooks === 1 ? '' : 's'}`);
          if (res.updatedBooks > 0) parts.push(`${res.updatedBooks} updated`);
          if (res.newChapters > 0)
            parts.push(`${res.newChapters} new chapter${res.newChapters === 1 ? '' : 's'}`);
          if ((res.duplicatesRemoved || 0) > 0)
            parts.push(
              `${res.duplicatesRemoved} duplicate${res.duplicatesRemoved === 1 ? '' : 's'} cleaned`
            );
          setSyncBanner({
            kind: 'success',
            text: `Drive sync complete: ${parts.join(' · ')}.`,
          });
        } else if (!silentIfEmpty) {
          setSyncBanner({
            kind: 'info',
            text: 'Your library is already up to date with Google Drive.',
          });
        }
      } catch (err: unknown) {
        if (err instanceof DriveAuthNeededError) {
          setDriveConnected(false);
          if (!silentIfEmpty) {
            setSyncBanner({ kind: 'error', text: err.message });
          }
        } else if (!silentIfEmpty) {
          setSyncBanner({
            kind: 'error',
            text: err instanceof Error ? err.message : 'Drive sync failed.',
          });
        }
      } finally {
        setSyncing(false);
      }
    },
    [handleConnectDrive]
  );

  const handleOpenUploadModal = async (mode: 'new' | 'append') => {
    if (!hasValidAccessToken()) {
      const ok = await handleConnectDrive();
      if (!ok) return;
    }
    setUploadModalMode(mode);
  };

  // Apply site theme to root <html>
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('light', siteTheme === 'light');
    root.classList.toggle('dark', siteTheme === 'dark');
    window.localStorage.setItem('readme-site-theme', siteTheme);
  }, [siteTheme]);

  // Keep URL query params in sync with navigation, tabs, and filters
  useEffect(() => {
    const params = new URLSearchParams();
    if (view !== 'library') params.set('view', view);
    if ((view === 'book' || view === 'reader') && selectedBookId) {
      params.set('book', selectedBookId);
    }
    if (view === 'reader' && selectedChapterId) {
      params.set('chapter', selectedChapterId);
    }
    if (view === 'book' && bookTab !== 'chapters') {
      params.set('tab', bookTab);
    }
    if (view === 'library' || view === 'browse') {
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (typeFilter !== 'all') params.set('type', typeFilter);
      if (selectedTag) params.set('tag', selectedTag);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      if (sortBy !== 'lastRead') params.set('sort', sortBy);
      if (layoutMode !== 'grid') params.set('layout', layoutMode);
    }
    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
    if (nextUrl !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(null, '', nextUrl);
    }
  }, [
    view,
    selectedBookId,
    selectedChapterId,
    bookTab,
    statusFilter,
    typeFilter,
    selectedTag,
    searchQuery,
    sortBy,
    layoutMode,
  ]);

  // Auth listener (Firebase Auth only — 0 Firestore reads!)
  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser || !isAuthorizedEmail(currentUser.email, currentUser.emailVerified)) {
        clearAccessToken();
        setDriveConnected(false);
        autoSyncedRef.current = false;
        chaptersCacheRef.current.clear();
        setBooks([]);
        setBookmarks([]);
        setChapters([]);
        setBooksLoading(false);
        return;
      }

      const validDrive = hasValidAccessToken();
      setDriveConnected(validDrive);
      if (validDrive) {
        loadLibraryFromDrive();
      }
    });

    return () => unsubAuth();
  }, [loadLibraryFromDrive]);

  // Automatic background sync check on load once Drive is connected
  useEffect(() => {
    if (authorized && driveConnected && !autoSyncedRef.current) {
      autoSyncedRef.current = true;
      runDriveSync(true);
    }
  }, [authorized, driveConnected, runDriveSync]);

  // Load TOC for the currently selected book from Drive (cached in memory per book)
  useEffect(() => {
    if (!user || !authorized || !selectedBookId || !driveConnected) {
      setChapters([]);
      return;
    }

    const cached = chaptersCacheRef.current.get(selectedBookId);
    if (cached) {
      setChapters(cached);
      setChaptersLoading(false);
      return;
    }

    let cancelled = false;
    setChaptersLoading(true);
    fetchBookChapters(selectedBookId)
      .then((list) => {
        if (cancelled) return;
        list.sort((a, b) => a.chapterNumber - b.chapterNumber);
        chaptersCacheRef.current.set(selectedBookId, list);
        setChapters(list);
        setChaptersLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setChaptersLoading(false);
        if (err instanceof DriveAuthNeededError) {
          setDriveConnected(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [user, authorized, selectedBookId, driveConnected]);

  const selectedBook = useMemo(
    () => books.find((b) => b.id === selectedBookId) || null,
    [books, selectedBookId]
  );

  const selectedChapter = useMemo(() => {
    if (!selectedChapterId) return null;
    return chapters.find((c) => c.id === selectedChapterId) || null;
  }, [chapters, selectedChapterId]);

  const bookBookmarks = useMemo(
    () => bookmarks.filter((bm) => bm.bookId === selectedBookId),
    [bookmarks, selectedBookId]
  );

  const activeChapterBookmark = useMemo(
    () => bookBookmarks.find((bm) => bm.chapterId === selectedChapterId) || null,
    [bookBookmarks, selectedChapterId]
  );

  // Persist exact chapter progress & update reading stats in Google Drive library.json
  const openChapter = async (book: Book, chapter: Chapter) => {
    setSelectedBookId(book.id);
    setSelectedChapterId(chapter.id);
    setView('reader');

    if (!user) return;
    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    const nextStatus: ReadingStatus =
      book.status === 'plan_to_read'
        ? 'reading'
        : chapter.chapterNumber >= book.chapterCount && book.chapterCount > 0
          ? 'completed'
          : book.status;

    const bookUpdates = {
      currentChapterNumber: chapter.chapterNumber,
      currentChapterId: chapter.id,
      lastReadAt: now,
      status: nextStatus,
      updatedAt: now,
    };

    // Optimistic state update
    setBooks((prev) => prev.map((b) => (b.id === book.id ? { ...b, ...bookUpdates } : b)));

    try {
      await updateBookMeta(book.id, bookUpdates);

      const isNewDay = preferences.lastReadDate !== today;
      const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const nextStreak = !preferences.lastReadDate
        ? 1
        : preferences.lastReadDate === today
          ? Math.max(1, preferences.readingStreakDays || 1)
          : preferences.lastReadDate === yesterday
            ? (preferences.readingStreakDays || 0) + 1
            : 1;

      const isDifferentChapter = book.currentChapterId !== chapter.id;
      if (isDifferentChapter || isNewDay) {
        const nextPrefs: ReaderPreferences = {
          ...DEFAULT_PREFERENCES,
          ...preferences,
          ownerId: user.uid,
          totalChaptersRead:
            (preferences.totalChaptersRead || 0) + (isDifferentChapter ? 1 : 0),
          totalWordsRead:
            (preferences.totalWordsRead || 0) +
            (isDifferentChapter ? chapter.wordCount || 0 : 0),
          readingStreakDays: nextStreak,
          lastReadDate: today,
          updatedAt: now,
        };
        setPreferences(nextPrefs);
        await savePreferencesApi(nextPrefs);
      }
    } catch (err) {
      if (err instanceof DriveAuthNeededError) setDriveConnected(false);
    }
  };

  const handleContinueReading = (book: Book) => {
    setSelectedBookId(book.id);
    if (book.currentChapterId) {
      setSelectedChapterId(book.currentChapterId);
      setView('reader');
    } else {
      setBookTab('chapters');
      setView('book');
    }
  };

  useEffect(() => {
    if (view === 'reader' && selectedBook && chapters.length > 0 && !selectedChapter) {
      const target =
        chapters.find((c) => c.id === selectedChapterId) ||
        chapters.find((c) => c.chapterNumber === selectedBook.currentChapterNumber) ||
        chapters[0];
      if (target) {
        setSelectedChapterId(target.id);
      }
    }
  }, [view, selectedBook, chapters, selectedChapter, selectedChapterId]);

  const handleUpdateBook = async (
    bookId: string,
    updates: Partial<
      Pick<Book, 'title' | 'author' | 'synopsis' | 'contentType' | 'status' | 'tags' | 'coverDataUrl'>
    >
  ) => {
    const now = new Date().toISOString();
    setBooks((prev) => prev.map((b) => (b.id === bookId ? { ...b, ...updates, updatedAt: now } : b)));
    try {
      await updateBookMeta(bookId, updates);
    } catch (err) {
      if (err instanceof DriveAuthNeededError) setDriveConnected(false);
    }
  };

  const handleUpdatePreferences = async (updates: Partial<ReaderPreferences>) => {
    if (!user) return;
    const next: ReaderPreferences = {
      ...DEFAULT_PREFERENCES,
      ...preferences,
      ...updates,
      ownerId: user.uid,
      updatedAt: new Date().toISOString(),
    };
    setPreferences(next);
    try {
      await savePreferencesApi(next);
    } catch (err) {
      if (err instanceof DriveAuthNeededError) setDriveConnected(false);
    }
  };

  const handleSaveBookmark = async (data: { excerpt: string; note: string }) => {
    if (!user || !selectedBook || !selectedChapter) return;
    const bmId = activeChapterBookmark?.id || `${selectedBook.id}_${selectedChapter.id}`;
    try {
      const saved = await saveBookmarkApi(bmId, {
        bookId: selectedBook.id,
        chapterId: selectedChapter.id,
        chapterNumber: selectedChapter.chapterNumber,
        chapterTitle: selectedChapter.title,
        excerpt: data.excerpt.slice(0, 1000),
        note: data.note.slice(0, 4000),
      });
      setBookmarks((prev) => {
        const filtered = prev.filter((b) => b.id !== saved.id);
        return [saved, ...filtered];
      });
    } catch (err) {
      if (err instanceof DriveAuthNeededError) setDriveConnected(false);
    }
  };

  const handleDeleteBookmark = async (bookmarkId: string) => {
    setBookmarks((prev) => prev.filter((b) => b.id !== bookmarkId));
    try {
      await deleteBookmarkApi(bookmarkId);
    } catch (err) {
      if (err instanceof DriveAuthNeededError) setDriveConnected(false);
    }
  };

  const navigateHome = () => {
    setView('library');
    setSelectedBookId(null);
    setSelectedChapterId(null);
    setStatusFilter('all');
    setTypeFilter('all');
    setSelectedTag(null);
    setSearchQuery('');
    setFiltersOpen(false);
  };

  const navigateBrowse = (presetStatus?: 'all' | ReadingStatus) => {
    setView('browse');
    setSelectedBookId(null);
    setSelectedChapterId(null);
    if (presetStatus) setStatusFilter(presetStatus);
    setFiltersOpen(true);
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center">
        <div className="w-7 h-7 rounded-full border-2 border-[var(--primary)] border-t-transparent animate-spin" />
      </div>
    );
  }

  if (!user) {
    return <AuthGate />;
  }

  if (!authorized) {
    return <AuthGate unauthorizedEmail={user.email} />;
  }

  if (view === 'reader' && selectedBook && selectedChapter) {
    return (
      <ChapterReader
        book={selectedBook}
        chapters={chapters}
        chapter={selectedChapter}
        preferences={preferences}
        chapterBookmark={activeChapterBookmark}
        onBackToBook={() => setView('book')}
        onGoHome={navigateHome}
        onSelectChapter={(ch) => openChapter(selectedBook, ch)}
        onUpdatePreferences={handleUpdatePreferences}
        onSaveBookmark={handleSaveBookmark}
        onDeleteBookmark={handleDeleteBookmark}
        onRequireDriveAuth={handleConnectDrive}
      />
    );
  }

  const activeFilterCount =
    (statusFilter !== 'all' ? 1 : 0) + (typeFilter !== 'all' ? 1 : 0) + (selectedTag ? 1 : 0);

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex flex-col">
      {/* Fenrir Realm 72px Top Navigation Bar */}
      <header className="sticky top-0 z-30 h-[72px] bg-[var(--surface)] border-b border-[var(--border)]">
        <div className="h-full max-w-[1536px] mx-auto px-5 flex items-center justify-between gap-4">
          {/* Left: Brand + Primary Nav */}
          <div className="flex items-center gap-6 h-full min-w-0">
            <button
              type="button"
              onClick={navigateHome}
              className="flex items-center gap-2.5 cursor-pointer group shrink-0"
            >
              <img
                src="/art/emblem.jpg"
                alt=""
                aria-hidden="true"
                className="w-9 h-9 rounded-lg object-cover border border-[var(--border)] transition-transform duration-200 group-hover:scale-105 group-hover:rotate-3"
              />
              <span className="font-brand text-xl font-bold tracking-tight text-[var(--fg)]">
                ReadMe
              </span>
            </button>

            <nav aria-label="Primary" className="hidden md:flex items-center gap-1 h-full">
              <button
                type="button"
                onClick={navigateHome}
                className={`h-full px-3 inline-flex items-center gap-2 text-sm font-medium border-b-2 transition cursor-pointer ${
                  view === 'library' && statusFilter === 'all'
                    ? 'border-[var(--primary)] text-[var(--primary)]'
                    : 'border-transparent text-[var(--fg-secondary)] hover:text-[var(--primary)]'
                }`}
              >
                <Library className="w-4 h-4" />
                Library
              </button>
              <button
                type="button"
                onClick={() => navigateBrowse('all')}
                className={`h-full px-3 inline-flex items-center gap-2 text-sm font-medium border-b-2 transition cursor-pointer ${
                  view === 'browse' && statusFilter !== 'reading'
                    ? 'border-[var(--primary)] text-[var(--primary)]'
                    : 'border-transparent text-[var(--fg-secondary)] hover:text-[var(--primary)]'
                }`}
              >
                <Compass className="w-4 h-4" />
                Browse
              </button>
              <button
                type="button"
                onClick={() => navigateBrowse('reading')}
                className={`h-full px-3 inline-flex items-center gap-2 text-sm font-medium border-b-2 transition cursor-pointer ${
                  statusFilter === 'reading' && (view === 'browse' || view === 'library')
                    ? 'border-[var(--primary)] text-[var(--primary)]'
                    : 'border-transparent text-[var(--fg-secondary)] hover:text-[var(--primary)]'
                }`}
              >
                Reading
              </button>
            </nav>
          </div>

          {/* Right: Fenrir Compound Search + Theme Toggle + Sync from Drive + Upload + Account */}
          <div className="flex items-center gap-2.5">
            <div className="hidden sm:flex items-center rounded-md bg-[var(--surface-elevated)] border border-[var(--input-border)] focus-within:border-[var(--primary)] transition h-9 pl-3 pr-1">
              <Search className="w-4 h-4 text-[var(--fg-muted)] shrink-0" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  if (view === 'book') {
                    setView('browse');
                    setSelectedBookId(null);
                  }
                }}
                placeholder="Search library…"
                aria-label="Search library"
                className="w-32 lg:w-48 bg-transparent px-2.5 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  if (view === 'book') {
                    navigateBrowse();
                  } else {
                    setFiltersOpen((v) => !v);
                  }
                }}
                className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium transition cursor-pointer ${
                  filtersOpen || activeFilterCount > 0
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                    : 'bg-[var(--surface)] text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Filter</span>
                {activeFilterCount > 0 && <span>{activeFilterCount}</span>}
              </button>
            </div>

            <button
              type="button"
              onClick={() => runDriveSync(false)}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 h-9 rounded-md border border-[var(--input-border)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] px-3 text-sm font-medium text-[var(--fg)] transition cursor-pointer disabled:opacity-60"
              title="Sync your ReadMe Google Drive folder"
            >
              <RefreshCw
                className={`w-4 h-4 text-[var(--primary)] ${syncing ? 'animate-spin' : ''}`}
              />
              <span className="hidden xl:inline">{syncing ? 'Syncing…' : 'Sync Drive'}</span>
            </button>

            <button
              type="button"
              onClick={() => setSiteTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="w-9 h-9 rounded-md border border-[var(--input-border)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] inline-flex items-center justify-center text-[var(--fg-secondary)] hover:text-[var(--fg)] transition cursor-pointer"
              title={siteTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-label={siteTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {siteTheme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => handleOpenUploadModal('new')}
              className="inline-flex items-center gap-1.5 h-9 rounded-md border border-[var(--input-border)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] px-3.5 text-sm font-medium text-[var(--fg)] transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span className="hidden sm:inline">Upload book</span>
            </button>

            <div className="flex items-center gap-1.5 pl-2 border-l border-[var(--border)]">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'Account'}
                  className="w-8 h-8 rounded-full border border-[var(--border)]"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-[var(--surface-elevated)] flex items-center justify-center text-xs font-semibold text-[var(--fg)]">
                  {(user.email || 'U')[0].toUpperCase()}
                </div>
              )}
              <button
                type="button"
                onClick={() => signOutUser()}
                className="w-9 h-9 rounded-md inline-flex items-center justify-center text-[var(--fg-muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-elevated)] transition cursor-pointer"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Google Drive Connection Banner */}
      {!driveConnected && (
        <div className="bg-[var(--surface-subtle)] border-b border-[var(--border)]">
          <div className="max-w-[1536px] mx-auto px-5 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs text-[var(--fg-secondary)]">
              <HardDrive className="w-4 h-4 text-[var(--primary)] shrink-0" />
              <span>
                Connect Google Drive to sync your <strong>ReadMe</strong> folder, upload new books,
                and read Drive-stored chapters.
              </span>
            </div>
            <button
              type="button"
              onClick={handleConnectDrive}
              className="gsi-material-button inline-flex items-center gap-2.5 rounded-md border border-[var(--input-border)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--fg)] transition cursor-pointer"
            >
              <svg
                version="1.1"
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 48 48"
                className="h-4 w-4 shrink-0"
                aria-hidden="true"
              >
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>
              <span>Connect Google Drive</span>
            </button>
          </div>
        </div>
      )}

      {/* Sync Status Banner */}
      {syncBanner && (
        <div
          role={syncBanner.kind === 'error' ? 'alert' : 'status'}
          className={`border-b ${
            syncBanner.kind === 'error'
              ? 'bg-rose-500/10 border-rose-500/25 text-rose-400'
              : syncBanner.kind === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-400'
                : 'bg-[var(--surface-subtle)] border-[var(--border)] text-[var(--fg-secondary)]'
          }`}
        >
          <div className="max-w-[1536px] mx-auto px-5 py-2 flex items-center justify-between gap-3 text-xs">
            <span className="inline-flex items-center gap-2">
              {syncBanner.kind === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
              {syncBanner.text}
            </span>
            <button
              type="button"
              onClick={() => setSyncBanner(null)}
              className="p-1 opacity-75 hover:opacity-100 cursor-pointer"
              aria-label="Dismiss"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1">
        {view === 'book' && selectedBook ? (
          <BookDetailView
            book={selectedBook}
            chapters={chapters}
            chaptersLoading={chaptersLoading}
            bookmarks={bookBookmarks}
            activeTab={bookTab}
            onChangeTab={setBookTab}
            onBack={() => {
              setView('library');
              setSelectedBookId(null);
            }}
            onOpenChapter={(ch) => openChapter(selectedBook, ch)}
            onOpenAppend={() => handleOpenUploadModal('append')}
            onUpdateBook={handleUpdateBook}
            onDeleteBookmark={handleDeleteBookmark}
            onDeletedBook={() => {
              const removedId = selectedBook.id;
              chaptersCacheRef.current.delete(removedId);
              setBooks((prev) => prev.filter((b) => b.id !== removedId));
              setBookmarks((prev) => prev.filter((bm) => bm.bookId !== removedId));
              setView('library');
              setSelectedBookId(null);
            }}
          />
        ) : (
          <LibraryView
            books={books}
            loading={booksLoading}
            mode={view === 'browse' ? 'browse' : 'home'}
            statusFilter={statusFilter}
            typeFilter={typeFilter}
            selectedTag={selectedTag}
            searchQuery={searchQuery}
            sortBy={sortBy}
            layoutMode={layoutMode}
            filtersOpen={filtersOpen}
            onStatusChange={setStatusFilter}
            onTypeChange={setTypeFilter}
            onTagChange={setSelectedTag}
            onSearchChange={setSearchQuery}
            onSortChange={setSortBy}
            onLayoutChange={setLayoutMode}
            onToggleFilters={() => setFiltersOpen((v) => !v)}
            onSelectBook={(book) => {
              setSelectedBookId(book.id);
              setBookTab('chapters');
              setView('book');
            }}
            onContinueReading={handleContinueReading}
            onOpenUpload={() => handleOpenUploadModal('new')}
            onViewAllBrowse={() => navigateBrowse('all')}
          />
        )}
      </main>

      {/* Fenrir Realm Footer with Crimson Top Border */}
      <footer className="mt-16 border-t-2 border-[var(--primary)] bg-[var(--surface)]">
        <div className="max-w-[1536px] mx-auto px-5 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-sm">
          <div className="flex items-center gap-2.5">
            <img
              src="/art/emblem.jpg"
              alt=""
              aria-hidden="true"
              className="w-6 h-6 rounded object-cover border border-[var(--border)]"
            />
            <span className="font-brand text-base font-bold text-[var(--fg)]">ReadMe</span>
            <span className="text-xs text-[var(--fg-muted)]">Personal library</span>
          </div>
          <div className="flex items-center gap-5 text-xs text-[var(--fg-muted)]">
            <button
              type="button"
              onClick={navigateHome}
              className="hover:text-[var(--fg)] transition cursor-pointer"
            >
              Library
            </button>
            <button
              type="button"
              onClick={() => navigateBrowse('all')}
              className="hover:text-[var(--fg)] transition cursor-pointer"
            >
              Browse
            </button>
            <button
              type="button"
              onClick={() => handleOpenUploadModal('new')}
              className="hover:text-[var(--fg)] transition cursor-pointer"
            >
              Upload book
            </button>
          </div>
        </div>
      </footer>

      {/* Upload / Append Modal */}
      {uploadModalMode && (
        <UploadModal
          mode={uploadModalMode}
          existingBook={uploadModalMode === 'append' ? selectedBook : null}
          onClose={() => setUploadModalMode(null)}
          onImported={(created) => {
            chaptersCacheRef.current.delete(created.id);
            setBooks((prev) => {
              const exists = prev.some((b) => b.id === created.id);
              return exists
                ? prev.map((b) => (b.id === created.id ? created : b))
                : [created, ...prev];
            });
            setUploadModalMode(null);
            setSelectedBookId(created.id);
            setBookTab('chapters');
            setView('book');
          }}
          onAppended={async () => {
            if (selectedBook) {
              chaptersCacheRef.current.delete(selectedBook.id);
              const freshChapters = await fetchBookChapters(selectedBook.id).catch(() => null);
              if (freshChapters) {
                freshChapters.sort((a, b) => a.chapterNumber - b.chapterNumber);
                chaptersCacheRef.current.set(selectedBook.id, freshChapters);
                setChapters(freshChapters);
              }
            }
            await loadLibraryFromDrive();
          }}
        />
      )}
    </div>
  );
}
