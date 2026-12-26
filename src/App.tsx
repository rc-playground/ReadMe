import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  CheckCircle2,
  Compass,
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
import { auth, isAuthorizedEmail, signOutUser } from './firebase';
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
import { registerExtensionBridge } from './services/extensionBridge';
import type { Book, Bookmark, Chapter, ContentType, ReaderPreferences, ReadingStatus } from './types';
import { DEFAULT_PREFERENCES } from './types';
import { AuthGate } from './components/AuthGate';
import {
  LibraryView,
  type BrowseCategory,
  type LibraryLayoutMode,
  type SortKey,
} from './components/LibraryView';
import { BookDetailView, type BookDetailTab } from './components/BookDetailView';
import { ChapterReader } from './components/ChapterReader';
import { UploadModal } from './components/UploadModal';

type ViewMode = 'library' | 'browse' | 'book' | 'reader';

interface LocalReaderState {
  progressByBook?: Record<
    string,
    {
      currentChapterNumber: number;
      currentChapterId: string;
      status: ReadingStatus;
      lastReadAt: string;
    }
  >;
  bookmarks?: Bookmark[];
  preferences?: Partial<ReaderPreferences>;
}

function readLocalUserState(uid: string): LocalReaderState | null {
  try {
    const raw = window.localStorage.getItem(`readme_reader_state_${uid}`);
    if (!raw) return null;
    return JSON.parse(raw) as LocalReaderState;
  } catch {
    return null;
  }
}

function writeLocalUserState(uid: string, patch: LocalReaderState): void {
  try {
    const existing = readLocalUserState(uid) || {};
    const next: LocalReaderState = {
      ...existing,
      ...patch,
      progressByBook: {
        ...(existing.progressByBook || {}),
        ...(patch.progressByBook || {}),
      },
    };
    window.localStorage.setItem(`readme_reader_state_${uid}`, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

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
  const catParam = params.get('cat');
  const category: BrowseCategory =
    catParam === 'novels' || catParam === 'manga' ? catParam : 'all';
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
    category,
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

  const [browseCategory, setBrowseCategory] = useState<BrowseCategory>(initial.category);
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

  // Chapters for currently selected book (loaded once per book, no Drive OAuth needed!)
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chaptersLoading, setChaptersLoading] = useState(false);
  const chaptersCacheRef = useRef<Map<string, Chapter[]>>(new Map());

  // Upload modal state (owner only)
  const [uploadModalMode, setUploadModalMode] = useState<'new' | 'append' | null>(null);

  const isOwner = Boolean(user && isAuthorizedEmail(user.email, user.emailVerified));

  useEffect(() => {
    initGoogleAuth();
  }, []);

  const loadLibrary = useCallback(async (uid: string, ownerFlag: boolean) => {
    setBooksLoading(true);
    try {
      const data = await fetchLibrary();
      const local = readLocalUserState(uid);
      const localProgress = local?.progressByBook || {};

      const mergedBooks = (data.books || []).map((b) => {
        const lp = localProgress[b.id];
        if (!ownerFlag) {
          return {
            ...b,
            currentChapterNumber: lp?.currentChapterNumber ?? 0,
            currentChapterId: lp?.currentChapterId ?? '',
            status: lp?.status ?? 'plan_to_read',
            lastReadAt: lp?.lastReadAt ?? '',
          };
        }
        if (lp && (!b.lastReadAt || (lp.lastReadAt && lp.lastReadAt > b.lastReadAt))) {
          return { ...b, ...lp };
        }
        return b;
      });

      setBooks(mergedBooks);
      setBookmarks(
        ownerFlag && data.bookmarks?.length > 0 ? data.bookmarks : local?.bookmarks || []
      );
      setPreferences({
        ...DEFAULT_PREFERENCES,
        updatedAt: '',
        ...(ownerFlag ? data.preferences : {}),
        ...(local?.preferences || {}),
        ownerId: uid,
      });
    } catch (err: unknown) {
      setSyncBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load library.',
      });
    } finally {
      setBooksLoading(false);
    }
  }, []);

  const handleConnectDrive = useCallback(async (): Promise<boolean> => {
    if (!isOwner) return false;
    try {
      const ok = await connectGoogleDriveInteractive();
      const valid = ok || hasValidAccessToken();
      setDriveConnected(valid);
      if (valid) {
        setSyncBanner({ kind: 'success', text: 'Google Drive connected for uploads & sync.' });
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
  }, [isOwner]);

  const runDriveSync = useCallback(
    async (silentIfEmpty = false) => {
      if (!isOwner) return;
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
    [isOwner, handleConnectDrive]
  );

  const handleOpenUploadModal = async (mode: 'new' | 'append') => {
    if (!isOwner) return;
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
      if (browseCategory !== 'all') params.set('cat', browseCategory);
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
    browseCategory,
    statusFilter,
    typeFilter,
    selectedTag,
    searchQuery,
    sortBy,
    layoutMode,
  ]);

  // Auth listener: ANY signed-in Google user can read immediately with NO Drive connection!
  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser) {
        clearAccessToken();
        setDriveConnected(false);
        chaptersCacheRef.current.clear();
        setBooks([]);
        setBookmarks([]);
        setChapters([]);
        setBooksLoading(false);
        return;
      }

      const ownerFlag = isAuthorizedEmail(currentUser.email, currentUser.emailVerified);
      setDriveConnected(ownerFlag && hasValidAccessToken());
      loadLibrary(currentUser.uid, ownerFlag);
    });

    return () => unsubAuth();
  }, [loadLibrary]);

  const booksRef = useRef<Book[]>(books);
  booksRef.current = books;

  useEffect(() => {
    return registerExtensionBridge({
      getBooks: () => booksRef.current,
      onLibraryChanged: async () => {
        const currentUser = auth.currentUser;
        if (!currentUser) return;
        const ownerFlag = isAuthorizedEmail(currentUser.email, currentUser.emailVerified);
        setDriveConnected(ownerFlag && hasValidAccessToken());
        chaptersCacheRef.current.clear();
        await loadLibrary(currentUser.uid, ownerFlag);
      },
    });
  }, [loadLibrary]);

  // Load TOC for the currently selected book (no Drive OAuth needed!)
  useEffect(() => {
    if (!user || !selectedBookId) {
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
      .catch(() => {
        if (cancelled) return;
        setChaptersLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [user, selectedBookId]);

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

  // Persist exact chapter progress per user locally (and to Drive if owner has Drive connected)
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

    setBooks((prev) => prev.map((b) => (b.id === book.id ? { ...b, ...bookUpdates } : b)));
    writeLocalUserState(user.uid, {
      progressByBook: {
        [book.id]: {
          currentChapterNumber: chapter.chapterNumber,
          currentChapterId: chapter.id,
          status: nextStatus,
          lastReadAt: now,
        },
      },
    });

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
    let nextPrefs: ReaderPreferences | null = null;
    if (isDifferentChapter || isNewDay) {
      nextPrefs = {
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
      writeLocalUserState(user.uid, { preferences: nextPrefs });
    }

    if (isOwner && hasValidAccessToken()) {
      updateBookMeta(book.id, bookUpdates).catch(() => {});
      if (nextPrefs) savePreferencesApi(nextPrefs).catch(() => {});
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
    if (!user) return;
    const now = new Date().toISOString();
    const isStatusOnly = Object.keys(updates).length === 1 && 'status' in updates;

    setBooks((prev) => prev.map((b) => (b.id === bookId ? { ...b, ...updates, updatedAt: now } : b)));

    if (isStatusOnly && updates.status) {
      const target = books.find((b) => b.id === bookId);
      writeLocalUserState(user.uid, {
        progressByBook: {
          [bookId]: {
            currentChapterNumber: target?.currentChapterNumber || 0,
            currentChapterId: target?.currentChapterId || '',
            status: updates.status,
            lastReadAt: target?.lastReadAt || now,
          },
        },
      });
      if (isOwner && hasValidAccessToken()) {
        updateBookMeta(bookId, updates).catch(() => {});
      }
      return;
    }

    if (!isOwner) return;
    if (!hasValidAccessToken()) {
      const ok = await handleConnectDrive();
      if (!ok) return;
    }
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
    writeLocalUserState(user.uid, { preferences: next });
    if (isOwner && hasValidAccessToken()) {
      savePreferencesApi(next).catch(() => {});
    }
  };

  const handleSaveBookmark = async (data: { excerpt: string; note: string }) => {
    if (!user || !selectedBook || !selectedChapter) return;
    const now = new Date().toISOString();
    const bmId = activeChapterBookmark?.id || `${selectedBook.id}_${selectedChapter.id}`;
    const localSaved: Bookmark = {
      id: bmId,
      ownerId: user.uid,
      bookId: selectedBook.id,
      chapterId: selectedChapter.id,
      chapterNumber: selectedChapter.chapterNumber,
      chapterTitle: selectedChapter.title,
      excerpt: data.excerpt.slice(0, 1000),
      note: data.note.slice(0, 4000),
      createdAt: activeChapterBookmark?.createdAt || now,
      updatedAt: now,
    };

    setBookmarks((prev) => {
      const nextList = [localSaved, ...prev.filter((b) => b.id !== bmId)];
      writeLocalUserState(user.uid, { bookmarks: nextList });
      return nextList;
    });

    if (isOwner && hasValidAccessToken()) {
      saveBookmarkApi(bmId, {
        bookId: selectedBook.id,
        chapterId: selectedChapter.id,
        chapterNumber: selectedChapter.chapterNumber,
        chapterTitle: selectedChapter.title,
        excerpt: localSaved.excerpt,
        note: localSaved.note,
      }).catch(() => {});
    }
  };

  const handleDeleteBookmark = async (bookmarkId: string) => {
    if (!user) return;
    setBookmarks((prev) => {
      const nextList = prev.filter((b) => b.id !== bookmarkId);
      writeLocalUserState(user.uid, { bookmarks: nextList });
      return nextList;
    });
    if (isOwner && hasValidAccessToken()) {
      deleteBookmarkApi(bookmarkId).catch(() => {});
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
              <span className="w-9 h-9 rounded-lg overflow-hidden border border-[var(--border)] bg-zinc-950 shrink-0 transition-transform duration-200 group-hover:scale-105">
                <img
                  src="/art/emblem.jpg"
                  alt=""
                  aria-hidden="true"
                  className="w-full h-full object-cover"
                />
              </span>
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

          {/* Right: Compound Search + Theme Toggle + (Owner-only Sync & Upload) + Account */}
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

            {isOwner && (
              <button
                type="button"
                onClick={() => runDriveSync(false)}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 h-9 rounded-md border border-[var(--input-border)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] px-3 text-sm font-medium text-[var(--fg)] transition cursor-pointer disabled:opacity-60"
                title={
                  driveConnected
                    ? 'Sync your ReadMe Google Drive folder'
                    : 'Connect Google Drive & Sync'
                }
              >
                <RefreshCw
                  className={`w-4 h-4 text-[var(--primary)] ${syncing ? 'animate-spin' : ''}`}
                />
                <span className="hidden xl:inline">{syncing ? 'Syncing…' : 'Sync Drive'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSiteTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="w-9 h-9 rounded-md border border-[var(--input-border)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] inline-flex items-center justify-center text-[var(--fg-secondary)] hover:text-[var(--fg)] transition cursor-pointer"
              title={siteTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-label={siteTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {siteTheme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {isOwner && (
              <button
                type="button"
                onClick={() => handleOpenUploadModal('new')}
                className="inline-flex items-center gap-1.5 h-9 rounded-md border border-[var(--input-border)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] px-3.5 text-sm font-medium text-[var(--fg)] transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span className="hidden sm:inline">Upload book</span>
              </button>
            )}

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

      {/* Sync / Status Banner */}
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
            canManage={isOwner}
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
            browseCategory={browseCategory}
            statusFilter={statusFilter}
            typeFilter={typeFilter}
            selectedTag={selectedTag}
            searchQuery={searchQuery}
            sortBy={sortBy}
            layoutMode={layoutMode}
            filtersOpen={filtersOpen}
            onCategoryChange={(cat) => {
              setBrowseCategory(cat);
              if (
                (cat === 'novels' && (typeFilter === 'manga' || typeFilter === 'webtoon')) ||
                (cat === 'manga' && (typeFilter === 'webnovel' || typeFilter === 'ebook'))
              ) {
                setTypeFilter('all');
              }
            }}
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
            canManage={isOwner}
          />
        )}
      </main>

      {/* Fenrir Realm Footer with Crimson Top Border */}
      <footer className="mt-16 border-t-2 border-[var(--primary)] bg-[var(--surface)]">
        <div className="max-w-[1536px] mx-auto px-5 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-sm">
          <div className="flex items-center gap-2.5">
            <span className="font-brand text-base font-bold text-[var(--fg)]">ReadMe</span>
            <span className="text-xs text-[var(--fg-muted)]">Reading library</span>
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
            {isOwner && (
              <button
                type="button"
                onClick={() => handleOpenUploadModal('new')}
                className="hover:text-[var(--fg)] transition cursor-pointer"
              >
                Upload book
              </button>
            )}
          </div>
        </div>
      </footer>

      {/* Upload / Append Modal (owner only) */}
      {isOwner && uploadModalMode && (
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
            if (user) await loadLibrary(user.uid, isOwner);
          }}
        />
      )}
    </div>
  );
}
