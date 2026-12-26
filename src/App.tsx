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
import { BookOpen, Flame, LogOut, Plus } from 'lucide-react';
import {
  auth,
  db,
  handleFirestoreError,
  isAuthorizedEmail,
  OperationType,
  signOutUser,
} from './firebase';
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

  const [books, setBooks] = useState<Book[]>([]);
  const [booksLoading, setBooksLoading] = useState(true);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [preferences, setPreferences] = useState<ReaderPreferences>({
    ...DEFAULT_PREFERENCES,
    ownerId: '',
    updatedAt: '',
  });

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

      // Update reading streak & stats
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

  // Continue reading directly from hero button
  const handleContinueReading = (book: Book) => {
    setSelectedBookId(book.id);
    if (book.currentChapterId) {
      setSelectedChapterId(book.currentChapterId);
      setView('reader');
    } else {
      setView('book');
    }
  };

  // If user clicked Continue Reading before chapters loaded, auto-select chapter once loaded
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

  // Reader View takes over full screen cleanly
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
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#0e0e11] text-[#ececf1] flex flex-col">
      {/* Fenrir Realm–inspired Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-[#0e0e11]/90 backdrop-blur-md border-b border-[#20202c]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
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

          <div className="flex items-center gap-3">
            {/* Compact Reading Stats Pill */}
            {(preferences.totalChaptersRead > 0 || preferences.readingStreakDays > 0) && (
              <div className="hidden md:flex items-center gap-2.5 rounded-full bg-[#171720] border border-[#262635] px-3.5 py-1.5 text-xs text-[#b8b8c8]">
                <span className="inline-flex items-center gap-1 text-amber-400 font-semibold">
                  <Flame className="w-3.5 h-3.5" />
                  {preferences.readingStreakDays || 1}d
                </span>
                <span className="text-[#343448]">·</span>
                <span>{preferences.totalChaptersRead} ch read</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setUploadModalMode('new')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#7c5cff] hover:bg-[#6b48ff] px-4 py-2 text-xs sm:text-sm font-semibold text-white shadow-md shadow-[#7c5cff]/20 transition cursor-pointer"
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
            onSelectBook={(book) => {
              setSelectedBookId(book.id);
              setView('book');
            }}
            onContinueReading={handleContinueReading}
            onOpenUpload={() => setUploadModalMode('new')}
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
