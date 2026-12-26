import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  BookOpen,
  CheckCircle2,
  Flame,
  HardDrive,
  LogOut,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  auth,
  db,
  handleFirestoreError,
  isAuthorizedEmail,
  OperationType,
  signOutUser,
} from './firebase';
import {
  connectGoogleDriveInteractive,
  DriveAuthNeededError,
  syncFromDrive,
} from './api';
import {
  clearAccessToken,
  hasValidAccessToken,
  initGoogleAuth,
} from './services/googleAuth';
import type { Book, Bookmark, Chapter, ReaderPreferences } from './types';
import { DEFAULT_PREFERENCES } from './types';
import { AuthGate } from './components/AuthGate';
import { LibraryView } from './components/LibraryView';
import { BookDetailView } from './components/BookDetailView';
import { ChapterReader } from './components/ChapterReader';
import { UploadModal } from './components/UploadModal';

type ViewMode = 'library' | 'book' | 'reader';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [driveConnected, setDriveConnected] = useState(() => hasValidAccessToken());

  const [books, setBooks] = useState<Book[]>([]);
  const [booksLoading, setBooksLoading] = useState(true);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [preferences, setPreferences] = useState<ReaderPreferences>({
    ...DEFAULT_PREFERENCES,
    ownerId: '',
    updatedAt: '',
  });

  // Drive sync state
  const [syncing, setSyncing] = useState(false);
  const [syncBanner, setSyncBanner] = useState<{
    kind: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);
  const autoSyncedRef = useRef(false);

  // Navigation state
  const [view, setView] = useState<ViewMode>('library');
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);

  // Chapters for currently selected book
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chaptersLoading, setChaptersLoading] = useState(false);

  // Upload modal state
  const [uploadModalMode, setUploadModalMode] = useState<'new' | 'append' | null>(null);

  const authorized = Boolean(user && isAuthorizedEmail(user.email, user.emailVerified));

  // Initialize GSI client when script loads
  useEffect(() => {
    initGoogleAuth();
  }, []);

  const handleConnectDrive = useCallback(async (): Promise<boolean> => {
    try {
      const ok = await connectGoogleDriveInteractive();
      setDriveConnected(ok || hasValidAccessToken());
      if (ok || hasValidAccessToken()) {
        setSyncBanner({ kind: 'success', text: 'Google Drive connected.' });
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
  }, []);

  const runDriveSync = useCallback(async (silentIfEmpty = false) => {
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
      const totalChanges = res.importedBooks + res.updatedBooks + res.newChapters;
      if (totalChanges > 0) {
        const parts = [];
        if (res.importedBooks > 0)
          parts.push(`${res.importedBooks} new book${res.importedBooks === 1 ? '' : 's'}`);
        if (res.updatedBooks > 0)
          parts.push(`${res.updatedBooks} updated`);
        if (res.newChapters > 0)
          parts.push(`${res.newChapters} new chapter${res.newChapters === 1 ? '' : 's'}`);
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
  }, [handleConnectDrive]);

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
        clearAccessToken();
        setDriveConnected(false);
        autoSyncedRef.current = false;
        setBooks([]);
        setBookmarks([]);
        setChapters([]);
        setBooksLoading(false);
        return;
      }

      setDriveConnected(hasValidAccessToken());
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
          list.sort((a, b) =>
            (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)
          );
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

  // Automatic background sync check on load once Drive is connected
  useEffect(() => {
    if (authorized && driveConnected && !autoSyncedRef.current) {
      autoSyncedRef.current = true;
      runDriveSync(true);
    }
  }, [authorized, driveConnected, runDriveSync]);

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
      Pick<
        Book,
        'title' | 'author' | 'synopsis' | 'contentType' | 'status' | 'tags' | 'coverDataUrl'
      >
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

  const handleOpenUploadModal = async (mode: 'new' | 'append') => {
    if (!hasValidAccessToken()) {
      const ok = await handleConnectDrive();
      if (!ok) return;
    }
    setUploadModalMode(mode);
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#0e0e11] flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-[#7c5cff] border-t-transparent animate-spin" />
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
        onSelectChapter={(ch) => openChapter(selectedBook, ch)}
        onUpdatePreferences={handleUpdatePreferences}
        onSaveBookmark={handleSaveBookmark}
        onDeleteBookmark={handleDeleteBookmark}
        onRequireDriveAuth={handleConnectDrive}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#0e0e11] text-[#ececf1] flex flex-col">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-[#0e0e11]/90 backdrop-blur-md border-b border-[#20202c]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setView('library');
              setSelectedBookId(null);
              setSelectedChapterId(null);
            }}
            className="flex items-center gap-2.5 cursor-pointer group"
          >
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#7c5cff] to-[#5a3de0] flex items-center justify-center shadow-md shadow-[#7c5cff]/25">
              <BookOpen className="w-5 h-5 text-white" />
            </div>
            <span className="text-lg font-bold tracking-tight text-white group-hover:text-[#c4b5fd] transition">
              ReadMe
            </span>
          </button>

          <div className="flex items-center gap-2 sm:gap-3">
            {/* Compact Reading Stats Pill */}
            {(preferences.totalChaptersRead > 0 || preferences.readingStreakDays > 0) && (
              <div className="hidden lg:flex items-center gap-2.5 rounded-full bg-[#171720] border border-[#262635] px-3.5 py-1.5 text-xs text-[#b8b8c8]">
                <span className="inline-flex items-center gap-1 text-amber-400 font-semibold">
                  <Flame className="w-3.5 h-3.5" />
                  {preferences.readingStreakDays || 1}d
                </span>
                <span className="text-[#343448]">·</span>
                <span>{preferences.totalChaptersRead} ch read</span>
              </div>
            )}

            {/* Sync from Google Drive Button */}
            <button
              type="button"
              onClick={() => runDriveSync(false)}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#191924] hover:bg-[#232333] border border-[#2b2b3d] px-3.5 py-2 text-xs sm:text-sm font-medium text-[#d8d8e6] transition cursor-pointer disabled:opacity-60"
              title="Scan your ReadMe Google Drive folder for new or updated books"
            >
              <RefreshCw className={`w-4 h-4 text-[#a78bfa] ${syncing ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">
                {syncing ? 'Syncing…' : 'Sync from Drive'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleOpenUploadModal('new')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#7c5cff] hover:bg-[#6b48ff] px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-semibold text-white shadow-md shadow-[#7c5cff]/20 transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Upload</span>
            </button>

            <div className="flex items-center gap-2 pl-2 border-l border-[#242432]">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'User'}
                  className="w-8 h-8 rounded-full border border-[#343446]"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-[#242433] flex items-center justify-center text-xs font-semibold text-[#c4b5fd]">
                  {(user.email || 'U')[0].toUpperCase()}
                </div>
              )}
              <button
                type="button"
                onClick={() => signOutUser()}
                className="p-2 rounded-lg text-[#8d8d9e] hover:text-white hover:bg-[#1c1c27] transition cursor-pointer"
                title="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Google Drive Connection Banner (shown when Drive token needs refresh/authorization) */}
      {!driveConnected && (
        <div className="bg-[#161622] border-b border-[#27273a]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs text-[#c7c7da]">
              <HardDrive className="w-4 h-4 text-[#a78bfa] shrink-0" />
              <span>
                Connect Google Drive to sync your <strong>ReadMe</strong> folder, upload new books,
                and read Drive-stored chapters.
              </span>
            </div>
            <button
              type="button"
              onClick={handleConnectDrive}
              className="gsi-material-button inline-flex items-center gap-2.5 rounded-lg border border-[#393950] bg-[#1e1e2b] hover:bg-[#282839] px-3.5 py-1.5 text-xs font-medium text-white shadow-sm transition cursor-pointer"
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

      {/* Sync Result Toast Banner */}
      {syncBanner && (
        <div
          role={syncBanner.kind === 'error' ? 'alert' : 'status'}
          className={`border-b ${
            syncBanner.kind === 'error'
              ? 'bg-rose-500/10 border-rose-500/25 text-rose-200'
              : syncBanner.kind === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
                : 'bg-[#1a1a26] border-[#2a2a3d] text-[#d0d0e2]'
          }`}
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3 text-xs">
            <span className="inline-flex items-center gap-2">
              {syncBanner.kind === 'success' && (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              )}
              {syncBanner.text}
            </span>
            <button
              type="button"
              onClick={() => setSyncBanner(null)}
              className="p-1 opacity-75 hover:opacity-100 cursor-pointer"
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
            onBack={() => {
              setView('library');
              setSelectedBookId(null);
            }}
            onOpenChapter={(ch) => openChapter(selectedBook, ch)}
            onOpenAppend={() => handleOpenUploadModal('append')}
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
            onSelectBook={(book) => {
              setSelectedBookId(book.id);
              setView('book');
            }}
            onContinueReading={handleContinueReading}
            onOpenUpload={() => handleOpenUploadModal('new')}
          />
        )}
      </main>

      {/* Upload / Append Modal */}
      {uploadModalMode && (
        <UploadModal
          mode={uploadModalMode}
          existingBook={uploadModalMode === 'append' ? selectedBook : null}
          onClose={() => setUploadModalMode(null)}
          onImported={(created) => {
            setUploadModalMode(null);
            setSelectedBookId(created.id);
            setView('book');
          }}
        />
      )}
    </div>
  );
}
