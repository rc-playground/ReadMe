import { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  Compass,
  Library,
  LogOut,
  Moon,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import {
  auth,
  db,
  handleFirestoreError,
  isAuthorizedEmail,
  OperationType,
  signOutUser,
} from './firebase';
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
    typeParam === 'webnovel' || typeParam === 'ebook' || typeParam === 'manga' ? typeParam : 'all';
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

  const [siteTheme, setSiteTheme] = useState<'dark' | 'light'>(() => {
    if (typeof window === 'undefined') return 'dark';
    return window.localStorage.getItem('readme-site-theme') === 'light' ? 'light' : 'dark';
  });

  const [books, setBooks] = useState<Book[]>([]);
  const [booksLoading, setBooksLoading] = useState(true);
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

  // Chapters for currently selected book
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chaptersLoading, setChaptersLoading] = useState(false);

  // Upload modal state
  const [uploadModalMode, setUploadModalMode] = useState<'new' | 'append' | null>(null);

  const authorized = Boolean(user && isAuthorizedEmail(user.email, user.emailVerified));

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

  // Auth listener + top-level Firestore subscriptions
  useEffect(() => {
    let unsubBooks: Unsubscribe | null = null;
    let unsubBookmarks: Unsubscribe | null = null;
    let unsubPrefs: Unsubscribe | null = null;

    const cleanupListeners = () => {
      unsubBooks?.();
      unsubBookmarks?.();
      unsubPrefs?.();
      unsubBooks = null;
      unsubBookmarks = null;
      unsubPrefs = null;
    };

    const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
      cleanupListeners();
      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser || !isAuthorizedEmail(currentUser.email, currentUser.emailVerified)) {
        setBooks([]);
        setBookmarks([]);
        setChapters([]);
        setBooksLoading(false);
        return;
      }

      setBooksLoading(true);

      const booksQ = query(collection(db, 'books'), where('ownerId', '==', currentUser.uid));
      unsubBooks = onSnapshot(
        booksQ,
        (snap) => {
          const list: Book[] = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Book, 'id'>),
          }));
          setBooks(list);
          setBooksLoading(false);
        },
        (err) => {
          setBooksLoading(false);
          handleFirestoreError(err, OperationType.LIST, 'books');
        }
      );

      const bookmarksQ = query(
        collection(db, 'bookmarks'),
        where('ownerId', '==', currentUser.uid)
      );
      unsubBookmarks = onSnapshot(
        bookmarksQ,
        (snap) => {
          const list: Bookmark[] = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Bookmark, 'id'>),
          }));
          list.sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
          setBookmarks(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'bookmarks')
      );

      const prefRef = doc(db, 'preferences', currentUser.uid);
      unsubPrefs = onSnapshot(
        prefRef,
        (snap) => {
          if (snap.exists()) {
            setPreferences({
              ...DEFAULT_PREFERENCES,
              ...(snap.data() as ReaderPreferences),
            });
          } else {
            setPreferences({
              ...DEFAULT_PREFERENCES,
              ownerId: currentUser.uid,
              updatedAt: new Date().toISOString(),
            });
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `preferences/${currentUser.uid}`)
      );
    });

    return () => {
      cleanupListeners();
      unsubAuth();
    };
  }, []);

  // Subscribe to chapters of the currently selected book
  useEffect(() => {
    if (!user || !authorized || !selectedBookId) {
      setChapters([]);
      return;
    }

    setChaptersLoading(true);
    const chapQ = query(
      collection(db, 'chapters'),
      where('ownerId', '==', user.uid),
      where('bookId', '==', selectedBookId)
    );

    const unsub = onSnapshot(
      chapQ,
      (snap) => {
        const list: Chapter[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<Chapter, 'id'>),
        }));
        list.sort((a, b) => a.chapterNumber - b.chapterNumber);
        setChapters(list);
        setChaptersLoading(false);
      },
      (err) => {
        setChaptersLoading(false);
        handleFirestoreError(err, OperationType.LIST, 'chapters');
      }
    );

    return () => unsub();
  }, [user, authorized, selectedBookId]);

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

  // Persist exact chapter progress & update reading stats
  const openChapter = async (book: Book, chapter: Chapter) => {
    setSelectedBookId(book.id);
    setSelectedChapterId(chapter.id);
    setView('reader');

    if (!user) return;
    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    try {
      const nextStatus =
        book.status === 'plan_to_read'
          ? 'reading'
          : chapter.chapterNumber >= book.chapterCount && book.chapterCount > 0
            ? 'completed'
            : book.status;

      await updateDoc(doc(db, 'books', book.id), {
        currentChapterNumber: chapter.chapterNumber,
        currentChapterId: chapter.id,
        lastReadAt: now,
        status: nextStatus,
        updatedAt: now,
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
      if (isDifferentChapter || isNewDay) {
        await setDoc(
          doc(db, 'preferences', user.uid),
          {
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
          },
          { merge: true }
        );
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `books/${book.id}`);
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
    try {
      await updateDoc(doc(db, 'books', bookId), {
        ...updates,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `books/${bookId}`);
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
      await setDoc(doc(db, 'preferences', user.uid), next, { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `preferences/${user.uid}`);
    }
  };

  const handleSaveBookmark = async (data: { excerpt: string; note: string }) => {
    if (!user || !selectedBook || !selectedChapter) return;
    const now = new Date().toISOString();
    const bmId = activeChapterBookmark?.id || `${selectedBook.id}_${selectedChapter.id}`;
    try {
      await setDoc(
        doc(db, 'bookmarks', bmId),
        {
          ownerId: user.uid,
          bookId: selectedBook.id,
          chapterId: selectedChapter.id,
          chapterNumber: selectedChapter.chapterNumber,
          chapterTitle: selectedChapter.title,
          excerpt: data.excerpt.slice(0, 1000),
          note: data.note.slice(0, 4000),
          createdAt: activeChapterBookmark?.createdAt || now,
          updatedAt: now,
        },
        { merge: true }
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `bookmarks/${bmId}`);
    }
  };

  const handleDeleteBookmark = async (bookmarkId: string) => {
    try {
      await deleteDoc(doc(db, 'bookmarks', bookmarkId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `bookmarks/${bookmarkId}`);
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

          {/* Right: Fenrir Compound Search + Theme Toggle + Upload + Account */}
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
                className="w-36 lg:w-52 bg-transparent px-2.5 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:outline-none"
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
              onClick={() => setSiteTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="w-9 h-9 rounded-md border border-[var(--input-border)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)] inline-flex items-center justify-center text-[var(--fg-secondary)] hover:text-[var(--fg)] transition cursor-pointer"
              title={siteTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-label={siteTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {siteTheme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => setUploadModalMode('new')}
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
            onOpenAppend={() => setUploadModalMode('append')}
            onUpdateBook={handleUpdateBook}
            onDeleteBookmark={handleDeleteBookmark}
            onDeletedBook={() => {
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
            onOpenUpload={() => setUploadModalMode('new')}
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
              onClick={() => setUploadModalMode('new')}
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
            setUploadModalMode(null);
            setSelectedBookId(created.id);
            setBookTab('chapters');
            setView('book');
          }}
        />
      )}
    </div>
  );
}
