import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import {
  parseUploadedFiles,
  normalizeChapterTitle,
  SUPPORTED_UPLOAD_EXTS,
} from './server/parsers.js';
import {
  DRIVE_ROOT_FOLDER_ID,
  DRIVE_CATEGORY_FOLDERS,
  FOLDER_MIME,
  DriveAuthError,
  categoryForContentType,
  listFolderChildren,
  ensureSubfolder,
  upsertFileByName,
  upsertJsonFile,
  dedupeFolderFiles,
  downloadFileBuffer,
  downloadFileJson,
  moveFileToFolder,
  mapWithConcurrency,
} from './server/drive.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_EMAIL = 'sharamsha2002@gmail.com';
const VALID_CONTENT_TYPES = ['webnovel', 'ebook', 'manga', 'webtoon'];

// Bundle up to 100 text chapters per Drive chunk file so a 400-chapter EPUB uploads in ~4 seconds instead of timing out
const TEXT_CHAPTERS_PER_CHUNK = 100;

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'));

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAuth(adminApp);
const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const app = express();
app.use(express.json({ limit: '5mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 80 * 1024 * 1024, // 80 MB per file
    files: 50,
  },
});

// Small in-memory LRU cache for Drive chapter chunks (5 min TTL, max 20 chunks)
const chunkCache = new Map();
const CHUNK_CACHE_TTL_MS = 5 * 60 * 1000;
const CHUNK_CACHE_MAX = 20;

function getCachedDriveJson(fileId) {
  const entry = chunkCache.get(fileId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    chunkCache.delete(fileId);
    return null;
  }
  return entry.data;
}

function setCachedDriveJson(fileId, data) {
  if (chunkCache.size >= CHUNK_CACHE_MAX) {
    const oldestKey = chunkCache.keys().next().value;
    if (oldestKey) chunkCache.delete(oldestKey);
  }
  chunkCache.set(fileId, { data, expiresAt: Date.now() + CHUNK_CACHE_TTL_MS });
}

async function requireOwner(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const idToken = authHeader.slice(7).trim();
    const decoded = await adminAuth.verifyIdToken(idToken);

    if (
      !decoded.email ||
      decoded.email.toLowerCase() !== ALLOWED_EMAIL ||
      decoded.email_verified !== true
    ) {
      return res.status(403).json({
        error: 'Access denied. This personal reading realm is restricted to its owner.',
      });
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email,
    };
    return next();
  } catch (err) {
    console.error('Auth verification error:', err);
    return res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

function getDriveToken(req) {
  const token = String(req.headers['x-drive-token'] || '').trim();
  if (!token) {
    throw new DriveAuthError('Google Drive authorization required. Please connect Google Drive.');
  }
  return token;
}

function handleApiError(res, err, fallbackMsg) {
  if (err instanceof DriveAuthError || err?.status === 401) {
    return res.status(401).json({ error: err.message, code: 'DRIVE_AUTH_REQUIRED' });
  }
  console.error(fallbackMsg, err);
  return res.status(400).json({ error: err?.message || fallbackMsg });
}

function padNum(n) {
  return String(n).padStart(4, '0');
}

function isSupportedDriveFile(file) {
  if (!file || file.mimeType === FOLDER_MIME) return false;
  const ext = path.extname(file.name || '').toLowerCase();
  return SUPPORTED_UPLOAD_EXTS.has(ext);
}

/**
 * Uploads prepared chapters to Drive efficiently:
 * - Text chapters are grouped into chunk files (100 chapters per chunk-XXXX-YYYY.json) -> 400 chapters = 4 uploads!
 * - Image chapters (manga/webtoon) are stored 1 chapter per file (ch-XXXX.json).
 * Returns a Map<chapterNumber, driveFileId>.
 */
async function uploadChaptersToDrive(driveToken, chaptersFolderId, preparedChapters, now) {
  const textChapters = preparedChapters.filter((c) => c.chapterType !== 'images');
  const imageChapters = preparedChapters.filter((c) => c.chapterType === 'images');
  const driveFileByChapterNum = new Map();

  // Group text chapters into chunks of TEXT_CHAPTERS_PER_CHUNK
  const textChunks = [];
  for (let i = 0; i < textChapters.length; i += TEXT_CHAPTERS_PER_CHUNK) {
    textChunks.push(textChapters.slice(i, i + TEXT_CHAPTERS_PER_CHUNK));
  }

  await mapWithConcurrency(textChunks, 4, async (slice) => {
    const firstNum = slice[0].chapterNumber;
    const lastNum = slice[slice.length - 1].chapterNumber;
    const filename = `chunk-${padNum(firstNum)}-${padNum(lastNum)}.json`;
    const chaptersMap = {};
    for (const ch of slice) {
      chaptersMap[String(ch.chapterNumber)] = {
        chapterNumber: ch.chapterNumber,
        title: ch.title,
        chapterType: ch.chapterType,
        content: ch.content || '',
        pages: [],
        wordCount: ch.wordCount || 0,
        readTimeMinutes: ch.readTimeMinutes || 1,
        contentHash: ch.contentHash,
        addedAt: now,
      };
    }
    const uploaded = await upsertJsonFile(driveToken, chaptersFolderId, filename, {
      format: 'chunk-v1',
      firstChapter: firstNum,
      lastChapter: lastNum,
      chapters: chaptersMap,
    });
    for (const ch of slice) {
      driveFileByChapterNum.set(ch.chapterNumber, uploaded.id);
    }
  });

  // Upload image chapters individually (1 per file to stay well under memory/size bounds)
  await mapWithConcurrency(imageChapters, 4, async (ch) => {
    const filename = `ch-${padNum(ch.chapterNumber)}.json`;
    const uploaded = await upsertJsonFile(driveToken, chaptersFolderId, filename, {
      chapterNumber: ch.chapterNumber,
      title: ch.title,
      chapterType: 'images',
      content: '',
      pages: ch.pages || [],
      wordCount: 0,
      readTimeMinutes: ch.readTimeMinutes || 1,
      contentHash: ch.contentHash,
      addedAt: now,
    });
    driveFileByChapterNum.set(ch.chapterNumber, uploaded.id);
  });

  return driveFileByChapterNum;
}

/**
 * Stores a newly parsed book into Google Drive (Option A: source/, chapters/, cover, metadata.json, search-index.json)
 * using upsert + deduplication, and writes lightweight index docs to Firestore.
 */
async function persistNewBookToDriveAndFirestore({
  driveToken,
  ownerId,
  parsed,
  sourceFiles,
  existingDriveSourceIds = [],
  existingSeriesFolderId = null,
  overrides = {},
}) {
  const now = new Date().toISOString();
  const title = String(overrides.title || parsed.title || 'Untitled Book').trim().slice(0, 280);
  const author = String(overrides.author || parsed.author || 'Unknown Author').trim().slice(0, 180);
  const synopsis = String(overrides.synopsis ?? parsed.synopsis ?? '').trim().slice(0, 4800);
  const contentType = VALID_CONTENT_TYPES.includes(overrides.contentType)
    ? overrides.contentType
    : parsed.contentType;
  const status = ['reading', 'plan_to_read', 'completed', 'on_hold', 'dropped'].includes(
    overrides.status
  )
    ? overrides.status
    : 'plan_to_read';
  const tags = Array.isArray(overrides.tags) ? overrides.tags.slice(0, 20) : parsed.tags || [];
  const coverDataUrl =
    typeof overrides.coverDataUrl === 'string' && overrides.coverDataUrl.length <= 450000
      ? overrides.coverDataUrl
      : parsed.coverDataUrl || '';

  const driveCategory = categoryForContentType(contentType);
  const categoryFolderId = DRIVE_CATEGORY_FOLDERS[driveCategory];

  const seriesFolder = existingSeriesFolderId
    ? { id: existingSeriesFolderId }
    : await ensureSubfolder(driveToken, categoryFolderId, title);
  const sourceFolder = await ensureSubfolder(driveToken, seriesFolder.id, 'source');
  const chaptersFolder = await ensureSubfolder(driveToken, seriesFolder.id, 'chapters');

  // Upsert original source files to source/ (replaces same-name file & removes duplicates!)
  const processedSourceIds = [...existingDriveSourceIds];
  for (const sf of sourceFiles || []) {
    const uploaded = await upsertFileByName(driveToken, {
      parentId: sourceFolder.id,
      name: sf.originalname,
      mimeType: sf.mimetype || 'application/octet-stream',
      body: sf.buffer,
    });
    if (uploaded?.id) processedSourceIds.push(uploaded.id);
  }

  // Upsert cover image to Drive (no duplicates!)
  if (parsed.coverBuffer && parsed.coverBuffer.length > 0) {
    const ext = parsed.coverMime?.includes('png')
      ? 'png'
      : parsed.coverMime?.includes('webp')
        ? 'webp'
        : 'jpg';
    await upsertFileByName(driveToken, {
      parentId: seriesFolder.id,
      name: `cover.${ext}`,
      mimeType: parsed.coverMime || 'image/jpeg',
      body: parsed.coverBuffer,
    });
  }

  // Allocate Firestore doc IDs up front so search-index.json includes exact chapterIds
  const bookRef = db.collection('books').doc();
  const preparedChapters = parsed.chapters.map((ch, idx) => ({
    chRef: db.collection('chapters').doc(),
    chapterNumber: idx + 1,
    ...ch,
  }));

  // Upload chapters in compact chunks (fast!)
  const driveFileByChapterNum = await uploadChaptersToDrive(
    driveToken,
    chaptersFolder.id,
    preparedChapters,
    now
  );

  // Build and upsert lightweight search-index.json
  const searchIndex = preparedChapters
    .filter((ch) => ch.chapterType === 'text')
    .map((ch) => ({
      chapterId: ch.chRef.id,
      chapterNumber: ch.chapterNumber,
      title: ch.title,
      text: ch.content || '',
    }));

  const searchIndexFile = await upsertJsonFile(
    driveToken,
    seriesFolder.id,
    'search-index.json',
    searchIndex
  );

  const totalWords = preparedChapters.reduce((sum, c) => sum + (c.wordCount || 0), 0);

  const metadataFile = await upsertJsonFile(driveToken, seriesFolder.id, 'metadata.json', {
    title,
    author,
    synopsis,
    contentType,
    driveCategory,
    tags,
    chapterCount: preparedChapters.length,
    totalWords,
    updatedAt: now,
  });

  // Dedupe any leftover duplicate files in source/ or series folder
  await dedupeFolderFiles(driveToken, sourceFolder.id);

  // Write lightweight book & chapter index documents to Firestore
  const bookData = {
    ownerId,
    title,
    author,
    synopsis,
    contentType,
    status,
    tags,
    coverDataUrl,
    chapterCount: preparedChapters.length,
    currentChapterNumber: 0,
    currentChapterId: '',
    totalWords,
    driveFolderId: seriesFolder.id,
    driveCategory,
    driveSearchIndexFileId: searchIndexFile.id,
    driveMetadataFileId: metadataFile.id,
    processedSourceIds: Array.from(new Set(processedSourceIds)),
    createdAt: now,
    updatedAt: now,
    lastReadAt: '',
  };

  await bookRef.set(bookData);

  const CHUNK_SIZE = 350;
  for (let i = 0; i < preparedChapters.length; i += CHUNK_SIZE) {
    const batch = db.batch();
    const slice = preparedChapters.slice(i, i + CHUNK_SIZE);
    slice.forEach((ch) => {
      const driveFileId = driveFileByChapterNum.get(ch.chapterNumber) || '';
      batch.set(ch.chRef, {
        ownerId,
        bookId: bookRef.id,
        chapterNumber: ch.chapterNumber,
        title: ch.title,
        chapterType: ch.chapterType,
        driveFileId,
        content: '',
        pages: [],
        pageCount: ch.pages?.length || 0,
        wordCount: ch.wordCount || 0,
        readTimeMinutes: ch.readTimeMinutes || 1,
        contentHash: ch.contentHash,
        addedAt: now,
      });
    });
    await batch.commit();
  }

  return { id: bookRef.id, ...bookData };
}

/**
 * Appends ONLY new chapters to an existing book in Google Drive + Firestore,
 * deduplicates source files in Drive, and preserves reading progress, status, and bookmarks.
 */
async function appendChaptersToBook({
  driveToken,
  ownerId,
  bookRef,
  bookData,
  parsed,
  sourceFiles = [],
  additionalSourceIds = [],
}) {
  const existingSnap = await db
    .collection('chapters')
    .where('ownerId', '==', ownerId)
    .where('bookId', '==', bookRef.id)
    .select('chapterNumber', 'title', 'contentHash')
    .get();

  const existingHashes = new Set();
  const existingTitles = new Set();
  let maxChapterNumber = 0;

  existingSnap.forEach((doc) => {
    const d = doc.data();
    if (d.contentHash) existingHashes.add(d.contentHash);
    if (d.title) existingTitles.add(normalizeChapterTitle(d.title));
    if (typeof d.chapterNumber === 'number' && d.chapterNumber > maxChapterNumber) {
      maxChapterNumber = d.chapterNumber;
    }
  });

  const newChapters = [];
  let skippedCount = 0;

  for (const ch of parsed.chapters) {
    const normTitle = normalizeChapterTitle(ch.title);
    if (existingHashes.has(ch.contentHash) || (normTitle && existingTitles.has(normTitle))) {
      skippedCount++;
      continue;
    }
    existingHashes.add(ch.contentHash);
    if (normTitle) existingTitles.add(normTitle);
    newChapters.push(ch);
  }

  const now = new Date().toISOString();
  const driveCategory = bookData.driveCategory || categoryForContentType(bookData.contentType);
  const categoryFolderId = DRIVE_CATEGORY_FOLDERS[driveCategory] || DRIVE_CATEGORY_FOLDERS.Novels;
  const seriesFolderId =
    bookData.driveFolderId || (await ensureSubfolder(driveToken, categoryFolderId, bookData.title)).id;
  const sourceFolder = await ensureSubfolder(driveToken, seriesFolderId, 'source');
  const chaptersFolder = await ensureSubfolder(driveToken, seriesFolderId, 'chapters');

  const processedSourceIds = new Set([
    ...(bookData.processedSourceIds || []),
    ...additionalSourceIds,
  ]);
  for (const sf of sourceFiles) {
    const uploaded = await upsertFileByName(driveToken, {
      parentId: sourceFolder.id,
      name: sf.originalname,
      mimeType: sf.mimetype || 'application/octet-stream',
      body: sf.buffer,
    });
    if (uploaded?.id) processedSourceIds.add(uploaded.id);
  }

  // Deduplicate source folder in case identical files were uploaded with different names
  await dedupeFolderFiles(driveToken, sourceFolder.id);

  const preparedNew = newChapters.map((ch, idx) => ({
    chRef: db.collection('chapters').doc(),
    chapterNumber: maxChapterNumber + idx + 1,
    ...ch,
  }));

  let driveFileByChapterNum = new Map();
  if (preparedNew.length > 0) {
    driveFileByChapterNum = await uploadChaptersToDrive(
      driveToken,
      chaptersFolder.id,
      preparedNew,
      now
    );
  }

  let searchIndexFileId = bookData.driveSearchIndexFileId || '';
  const newTextEntries = preparedNew
    .filter((ch) => ch.chapterType === 'text')
    .map((ch) => ({
      chapterId: ch.chRef.id,
      chapterNumber: ch.chapterNumber,
      title: ch.title,
      text: ch.content || '',
    }));

  if (newTextEntries.length > 0) {
    let existingIndex = [];
    if (searchIndexFileId) {
      try {
        existingIndex = await downloadFileJson(driveToken, searchIndexFileId);
        if (!Array.isArray(existingIndex)) existingIndex = [];
      } catch {
        existingIndex = [];
      }
    }
    const mergedIndex = [...existingIndex, ...newTextEntries];
    const updatedIdx = await upsertJsonFile(
      driveToken,
      seriesFolderId,
      'search-index.json',
      mergedIndex,
      searchIndexFileId || null
    );
    searchIndexFileId = updatedIdx.id;
  }

  const CHUNK_SIZE = 350;
  for (let i = 0; i < preparedNew.length; i += CHUNK_SIZE) {
    const batch = db.batch();
    const slice = preparedNew.slice(i, i + CHUNK_SIZE);
    slice.forEach((ch) => {
      batch.set(ch.chRef, {
        ownerId,
        bookId: bookRef.id,
        chapterNumber: ch.chapterNumber,
        title: ch.title,
        chapterType: ch.chapterType,
        driveFileId: driveFileByChapterNum.get(ch.chapterNumber) || '',
        content: '',
        pages: [],
        pageCount: ch.pages?.length || 0,
        wordCount: ch.wordCount || 0,
        readTimeMinutes: ch.readTimeMinutes || 1,
        contentHash: ch.contentHash,
        addedAt: now,
      });
    });
    await batch.commit();
  }

  const totalChapters = maxChapterNumber + preparedNew.length;
  const addedWords = preparedNew.reduce((sum, c) => sum + (c.wordCount || 0), 0);

  let metadataFileId = bookData.driveMetadataFileId || '';
  if (preparedNew.length > 0) {
    const metaFile = await upsertJsonFile(
      driveToken,
      seriesFolderId,
      'metadata.json',
      {
        title: bookData.title,
        author: bookData.author,
        synopsis: bookData.synopsis,
        contentType: bookData.contentType,
        driveCategory,
        tags: bookData.tags || [],
        chapterCount: totalChapters,
        totalWords: (bookData.totalWords || 0) + addedWords,
        updatedAt: now,
      },
      metadataFileId || null
    );
    metadataFileId = metaFile.id;
  }

  await bookRef.update({
    chapterCount: totalChapters,
    totalWords: (bookData.totalWords || 0) + addedWords,
    driveFolderId: seriesFolderId,
    driveCategory,
    driveSearchIndexFileId: searchIndexFileId,
    driveMetadataFileId: metadataFileId,
    processedSourceIds: Array.from(processedSourceIds),
    updatedAt: preparedNew.length > 0 ? now : bookData.updatedAt,
  });

  return {
    addedCount: preparedNew.length,
    skippedCount,
    totalChapters,
  };
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Preview parsed book metadata & chapter list before importing
app.post('/api/books/preview', requireOwner, upload.array('files', 50), async (req, res) => {
  try {
    const parsed = await parseUploadedFiles(req.files);
    res.json({
      title: parsed.title,
      author: parsed.author,
      synopsis: parsed.synopsis,
      contentType: parsed.contentType,
      tags: parsed.tags,
      coverDataUrl: parsed.coverDataUrl,
      chapterCount: parsed.chapters.length,
      totalWords: parsed.chapters.reduce((sum, c) => sum + (c.wordCount || 0), 0),
      sampleChapters: parsed.chapters.slice(0, 15).map((c, idx) => ({
        chapterNumber: idx + 1,
        title: c.title,
        wordCount: c.wordCount,
        readTimeMinutes: c.readTimeMinutes,
        chapterType: c.chapterType,
      })),
    });
  } catch (err) {
    handleApiError(res, err, 'Failed to parse uploaded file(s).');
  }
});

// Import a book -> saves to Google Drive (Novels / Manga / Webtoon) + indexes in Firestore.
// Automatically deduplicates if the same book already exists (merges only new chapters & removes duplicate Drive files).
app.post('/api/books/import', requireOwner, upload.array('files', 50), async (req, res) => {
  try {
    const driveToken = getDriveToken(req);
    const parsed = await parseUploadedFiles(req.files);

    const targetTitle = String(req.body.title || parsed.title || 'Untitled Book').trim();
    const normTargetTitle = normalizeChapterTitle(targetTitle);

    // Check if this book already exists in Firestore for this owner
    const existingBooksSnap = await db
      .collection('books')
      .where('ownerId', '==', req.user.uid)
      .get();

    let matchingBookDoc = null;
    existingBooksSnap.forEach((doc) => {
      const d = doc.data();
      if (normalizeChapterTitle(d.title) === normTargetTitle) {
        matchingBookDoc = doc;
      }
    });

    if (matchingBookDoc) {
      const bookData = matchingBookDoc.data();
      const appendRes = await appendChaptersToBook({
        driveToken,
        ownerId: req.user.uid,
        bookRef: matchingBookDoc.ref,
        bookData,
        parsed,
        sourceFiles: req.files,
      });
      const refreshed = await matchingBookDoc.ref.get();
      return res.status(200).json({
        id: matchingBookDoc.id,
        ...refreshed.data(),
        alreadyExisted: true,
        ...appendRes,
      });
    }

    let tags = parsed.tags || [];
    if (typeof req.body.tags === 'string') {
      tags = req.body.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 20);
    }

    const created = await persistNewBookToDriveAndFirestore({
      driveToken,
      ownerId: req.user.uid,
      parsed,
      sourceFiles: req.files,
      overrides: {
        title: req.body.title,
        author: req.body.author,
        synopsis: req.body.synopsis,
        contentType: req.body.contentType,
        status: req.body.status,
        tags,
        coverDataUrl: req.body.coverDataUrl,
      },
    });

    res.status(201).json(created);
  } catch (err) {
    handleApiError(res, err, 'Failed to import book.');
  }
});

// Append only NEW chapters to an existing ongoing book (Drive + Firestore)
app.post('/api/books/:bookId/append', requireOwner, upload.array('files', 50), async (req, res) => {
  try {
    const driveToken = getDriveToken(req);
    const { bookId } = req.params;
    const bookRef = db.collection('books').doc(bookId);
    const bookSnap = await bookRef.get();

    if (!bookSnap.exists) {
      return res.status(404).json({ error: 'Book not found.' });
    }
    const bookData = bookSnap.data();
    if (bookData.ownerId !== req.user.uid) {
      return res.status(403).json({ error: 'Forbidden.' });
    }

    const parsed = await parseUploadedFiles(req.files);
    const result = await appendChaptersToBook({
      driveToken,
      ownerId: req.user.uid,
      bookRef,
      bookData,
      parsed,
      sourceFiles: req.files,
    });

    res.json(result);
  } catch (err) {
    handleApiError(res, err, 'Failed to append new chapters.');
  }
});

// Fetch chapter content (supports chunk-v1 Drive bundles with in-memory LRU cache, single-chapter Drive JSON, and legacy inline content)
app.get('/api/chapters/:chapterId/content', requireOwner, async (req, res) => {
  try {
    const { chapterId } = req.params;
    const chSnap = await db.collection('chapters').doc(chapterId).get();
    if (!chSnap.exists) {
      return res.status(404).json({ error: 'Chapter not found.' });
    }
    const ch = chSnap.data();
    if (ch.ownerId !== req.user.uid) {
      return res.status(403).json({ error: 'Forbidden.' });
    }

    if (ch.driveFileId) {
      let data = getCachedDriveJson(ch.driveFileId);
      if (!data) {
        const driveToken = getDriveToken(req);
        data = await downloadFileJson(driveToken, ch.driveFileId);
        setCachedDriveJson(ch.driveFileId, data);
      }

      if (data?.format === 'chunk-v1' && data.chapters) {
        const entry = data.chapters[String(ch.chapterNumber)];
        return res.json({
          content: entry?.content || '',
          pages: entry?.pages || [],
        });
      }

      return res.json({
        content: data?.content || '',
        pages: data?.pages || [],
      });
    }

    return res.json({
      content: ch.content || '',
      pages: ch.pages || [],
    });
  } catch (err) {
    handleApiError(res, err, 'Failed to load chapter content.');
  }
});

// Fast in-book full-text search using per-book search-index.json in Google Drive
app.get('/api/books/:bookId/search', requireOwner, async (req, res) => {
  try {
    const { bookId } = req.params;
    const queryStr = String(req.query.q || '').trim();
    if (queryStr.length < 2) {
      return res.json({ matches: [] });
    }

    const bookSnap = await db.collection('books').doc(bookId).get();
    if (!bookSnap.exists || bookSnap.data().ownerId !== req.user.uid) {
      return res.status(404).json({ error: 'Book not found.' });
    }
    const bookData = bookSnap.data();
    const needle = queryStr.toLowerCase();
    const matches = [];

    if (bookData.driveSearchIndexFileId) {
      const driveToken = getDriveToken(req);
      const indexEntries = await downloadFileJson(driveToken, bookData.driveSearchIndexFileId);
      if (Array.isArray(indexEntries)) {
        for (const entry of indexEntries) {
          const text = entry.text || '';
          const idx = text.toLowerCase().indexOf(needle);
          if (idx !== -1) {
            const start = Math.max(0, idx - 80);
            const end = Math.min(text.length, idx + needle.length + 100);
            const snippet =
              (start > 0 ? '…' : '') +
              text.slice(start, end).replace(/\s+/g, ' ').trim() +
              (end < text.length ? '…' : '');
            matches.push({
              chapterId: entry.chapterId,
              chapterNumber: entry.chapterNumber,
              title: entry.title,
              snippet,
            });
          }
        }
      }
    } else {
      const chapSnap = await db
        .collection('chapters')
        .where('ownerId', '==', req.user.uid)
        .where('bookId', '==', bookId)
        .select('chapterNumber', 'title', 'content', 'chapterType')
        .get();

      chapSnap.forEach((doc) => {
        const d = doc.data();
        if (d.chapterType === 'images') return;
        const content = d.content || '';
        const idx = content.toLowerCase().indexOf(needle);
        if (idx !== -1) {
          const start = Math.max(0, idx - 80);
          const end = Math.min(content.length, idx + needle.length + 100);
          const snippet =
            (start > 0 ? '…' : '') +
            content.slice(start, end).replace(/\s+/g, ' ').trim() +
            (end < text.length ? '…' : '');
          matches.push({
            chapterId: doc.id,
            chapterNumber: d.chapterNumber,
            title: d.title,
            snippet,
          });
        }
      });
    }

    matches.sort((a, b) => a.chapterNumber - b.chapterNumber);
    res.json({ matches: matches.slice(0, 50) });
  } catch (err) {
    handleApiError(res, err, 'Failed to search chapters.');
  }
});

// Two-way Google Drive Sync + automatic duplicate file cleanup
app.post('/api/drive/sync', requireOwner, async (req, res) => {
  try {
    const driveToken = getDriveToken(req);

    const booksSnap = await db
      .collection('books')
      .where('ownerId', '==', req.user.uid)
      .get();

    const booksByDriveFolder = new Map();
    const booksByNormTitle = new Map();
    const allProcessedSourceIds = new Set();

    booksSnap.forEach((doc) => {
      const d = doc.data();
      const entry = { ref: doc.ref, id: doc.id, data: d };
      if (d.driveFolderId) booksByDriveFolder.set(d.driveFolderId, entry);
      if (d.title) booksByNormTitle.set(normalizeChapterTitle(d.title), entry);
      (d.processedSourceIds || []).forEach((id) => allProcessedSourceIds.add(id));
    });

    let importedBooks = 0;
    let updatedBooks = 0;
    let newChapters = 0;
    let movedFiles = 0;
    let duplicatesRemoved = 0;

    // Dedupe root ReadMe folder first
    duplicatesRemoved += await dedupeFolderFiles(driveToken, DRIVE_ROOT_FOLDER_ID);

    // 1. Scan root ReadMe folder for loose files -> auto-classify & move to Novels/Manga/Webtoon
    const rootChildren = await listFolderChildren(driveToken, DRIVE_ROOT_FOLDER_ID);
    for (const file of rootChildren) {
      if (!isSupportedDriveFile(file) || allProcessedSourceIds.has(file.id)) continue;

      const buf = await downloadFileBuffer(driveToken, file.id);
      const parsed = await parseUploadedFiles([{ originalname: file.name, buffer: buf }]);
      const category = categoryForContentType(parsed.contentType);
      const catFolderId = DRIVE_CATEGORY_FOLDERS[category];

      const existing = booksByNormTitle.get(normalizeChapterTitle(parsed.title));
      if (existing) {
        const seriesFolderId =
          existing.data.driveFolderId ||
          (await ensureSubfolder(driveToken, catFolderId, existing.data.title)).id;
        const sourceFolder = await ensureSubfolder(driveToken, seriesFolderId, 'source');
        await moveFileToFolder(driveToken, file.id, DRIVE_ROOT_FOLDER_ID, sourceFolder.id);
        movedFiles++;
        duplicatesRemoved += await dedupeFolderFiles(driveToken, sourceFolder.id);

        const resAppend = await appendChaptersToBook({
          driveToken,
          ownerId: req.user.uid,
          bookRef: existing.ref,
          bookData: existing.data,
          parsed,
          additionalSourceIds: [file.id],
        });
        updatedBooks++;
        newChapters += resAppend.addedCount;
      } else {
        const seriesFolder = await ensureSubfolder(driveToken, catFolderId, parsed.title);
        const sourceFolder = await ensureSubfolder(driveToken, seriesFolder.id, 'source');
        await moveFileToFolder(driveToken, file.id, DRIVE_ROOT_FOLDER_ID, sourceFolder.id);
        movedFiles++;

        const created = await persistNewBookToDriveAndFirestore({
          driveToken,
          ownerId: req.user.uid,
          parsed,
          sourceFiles: [],
          existingDriveSourceIds: [file.id],
          existingSeriesFolderId: seriesFolder.id,
        });
        const entry = {
          ref: db.collection('books').doc(created.id),
          id: created.id,
          data: created,
        };
        booksByDriveFolder.set(seriesFolder.id, entry);
        booksByNormTitle.set(normalizeChapterTitle(created.title), entry);
        importedBooks++;
        newChapters += created.chapterCount;
      }
      allProcessedSourceIds.add(file.id);
    }

    // 2. Scan each category folder: Novels, Manga, Webtoon
    for (const [categoryName, catFolderId] of Object.entries(DRIVE_CATEGORY_FOLDERS)) {
      duplicatesRemoved += await dedupeFolderFiles(driveToken, catFolderId);

      const defaultTypeForCategory =
        categoryName === 'Manga' ? 'manga' : categoryName === 'Webtoon' ? 'webtoon' : null;

      const children = await listFolderChildren(driveToken, catFolderId);

      // 2a. Loose files directly inside Novels/, Manga/, or Webtoon/
      for (const file of children) {
        if (!isSupportedDriveFile(file) || allProcessedSourceIds.has(file.id)) continue;

        const buf = await downloadFileBuffer(driveToken, file.id);
        const parsed = await parseUploadedFiles([{ originalname: file.name, buffer: buf }]);
        const contentType = defaultTypeForCategory || parsed.contentType;

        const existing = booksByNormTitle.get(normalizeChapterTitle(parsed.title));
        if (existing) {
          const seriesFolderId =
            existing.data.driveFolderId ||
            (await ensureSubfolder(driveToken, catFolderId, existing.data.title)).id;
          const sourceFolder = await ensureSubfolder(driveToken, seriesFolderId, 'source');
          await moveFileToFolder(driveToken, file.id, catFolderId, sourceFolder.id);
          movedFiles++;
          duplicatesRemoved += await dedupeFolderFiles(driveToken, sourceFolder.id);

          const resAppend = await appendChaptersToBook({
            driveToken,
            ownerId: req.user.uid,
            bookRef: existing.ref,
            bookData: existing.data,
            parsed,
            additionalSourceIds: [file.id],
          });
          updatedBooks++;
          newChapters += resAppend.addedCount;
        } else {
          const seriesFolder = await ensureSubfolder(driveToken, catFolderId, parsed.title);
          const sourceFolder = await ensureSubfolder(driveToken, seriesFolder.id, 'source');
          await moveFileToFolder(driveToken, file.id, catFolderId, sourceFolder.id);
          movedFiles++;

          const created = await persistNewBookToDriveAndFirestore({
            driveToken,
            ownerId: req.user.uid,
            parsed,
            sourceFiles: [],
            existingDriveSourceIds: [file.id],
            existingSeriesFolderId: seriesFolder.id,
            overrides: { contentType },
          });
          const entry = {
            ref: db.collection('books').doc(created.id),
            id: created.id,
            data: created,
          };
          booksByDriveFolder.set(seriesFolder.id, entry);
          booksByNormTitle.set(normalizeChapterTitle(created.title), entry);
          importedBooks++;
          newChapters += created.chapterCount;
        }
        allProcessedSourceIds.add(file.id);
      }

      // 2b. Existing series subfolders
      const subfolders = children.filter((c) => c.mimeType === FOLDER_MIME);
      for (const folder of subfolders) {
        duplicatesRemoved += await dedupeFolderFiles(driveToken, folder.id);
        const folderChildren = await listFolderChildren(driveToken, folder.id);
        const sourceSubfolder = folderChildren.find(
          (c) => c.mimeType === FOLDER_MIME && c.name === 'source'
        );
        const chaptersSubfolder = folderChildren.find(
          (c) => c.mimeType === FOLDER_MIME && c.name === 'chapters'
        );

        if (sourceSubfolder) {
          duplicatesRemoved += await dedupeFolderFiles(driveToken, sourceSubfolder.id);
        }
        if (chaptersSubfolder) {
          duplicatesRemoved += await dedupeFolderFiles(driveToken, chaptersSubfolder.id);
        }

        const candidateFiles = folderChildren.filter((c) => isSupportedDriveFile(c));
        if (sourceSubfolder) {
          const sourceChildren = await listFolderChildren(driveToken, sourceSubfolder.id);
          candidateFiles.push(...sourceChildren.filter((c) => isSupportedDriveFile(c)));
        }

        const existing =
          booksByDriveFolder.get(folder.id) ||
          booksByNormTitle.get(normalizeChapterTitle(folder.name));

        const unprocessed = candidateFiles.filter((f) => {
          if (existing) {
            return !(existing.data.processedSourceIds || []).includes(f.id);
          }
          return !allProcessedSourceIds.has(f.id);
        });

        if (unprocessed.length === 0) continue;

        for (const file of unprocessed) {
          const buf = await downloadFileBuffer(driveToken, file.id);
          const parsed = await parseUploadedFiles([{ originalname: file.name, buffer: buf }]);
          const contentType = defaultTypeForCategory || parsed.contentType;

          const isInRootOfSeries = folderChildren.some((c) => c.id === file.id);
          if (isInRootOfSeries) {
            const targetSource =
              sourceSubfolder || (await ensureSubfolder(driveToken, folder.id, 'source'));
            await moveFileToFolder(driveToken, file.id, folder.id, targetSource.id);
            movedFiles++;
            duplicatesRemoved += await dedupeFolderFiles(driveToken, targetSource.id);
          }

          const currentBook =
            booksByDriveFolder.get(folder.id) ||
            booksByNormTitle.get(normalizeChapterTitle(folder.name));

          if (currentBook) {
            const resAppend = await appendChaptersToBook({
              driveToken,
              ownerId: req.user.uid,
              bookRef: currentBook.ref,
              bookData: currentBook.data,
              parsed,
              additionalSourceIds: [file.id],
            });
            currentBook.data.processedSourceIds = [
              ...(currentBook.data.processedSourceIds || []),
              file.id,
            ];
            updatedBooks++;
            newChapters += resAppend.addedCount;
          } else {
            const created = await persistNewBookToDriveAndFirestore({
              driveToken,
              ownerId: req.user.uid,
              parsed,
              sourceFiles: [],
              existingDriveSourceIds: [file.id],
              existingSeriesFolderId: folder.id,
              overrides: { title: folder.name || parsed.title, contentType },
            });
            const entry = {
              ref: db.collection('books').doc(created.id),
              id: created.id,
              data: created,
            };
            booksByDriveFolder.set(folder.id, entry);
            booksByNormTitle.set(normalizeChapterTitle(created.title), entry);
            importedBooks++;
            newChapters += created.chapterCount;
          }
          allProcessedSourceIds.add(file.id);
        }
      }
    }

    res.json({
      importedBooks,
      updatedBooks,
      newChapters,
      movedFiles,
      duplicatesRemoved,
    });
  } catch (err) {
    handleApiError(res, err, 'Failed to sync from Google Drive.');
  }
});

// Delete a book ONLY from the website (Firestore) — leaves Google Drive folder untouched
app.delete('/api/books/:bookId', requireOwner, async (req, res) => {
  try {
    const { bookId } = req.params;
    const bookRef = db.collection('books').doc(bookId);
    const bookSnap = await bookRef.get();

    if (!bookSnap.exists) {
      return res.status(404).json({ error: 'Book not found.' });
    }
    if (bookSnap.data().ownerId !== req.user.uid) {
      return res.status(403).json({ error: 'Forbidden.' });
    }

    const deleteQueryInBatches = async (colName) => {
      const snap = await db
        .collection(colName)
        .where('ownerId', '==', req.user.uid)
        .where('bookId', '==', bookId)
        .select()
        .get();
      const docs = snap.docs;
      for (let i = 0; i < docs.length; i += 400) {
        const batch = db.batch();
        docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    };

    await deleteQueryInBatches('chapters');
    await deleteQueryInBatches('bookmarks');
    await bookRef.delete();

    res.json({ deleted: true });
  } catch (err) {
    console.error('Delete book error:', err);
    res.status(500).json({ error: 'Failed to delete book.' });
  }
});

// Serve Vite production bundle
const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API route not found.' });
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`ReadMe server listening at http://localhost:${port}`);
});
