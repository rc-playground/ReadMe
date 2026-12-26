import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { parseUploadedFiles, normalizeChapterTitle } from './server/parsers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_EMAIL = 'sharamsha2002@gmail.com';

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
    fileSize: 60 * 1024 * 1024, // 60 MB per file
    files: 50,
  },
});

async function requireOwner(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const idToken = authHeader.slice(7).trim();
    const decoded = await adminAuth.verifyIdToken(idToken);

    if (!decoded.email || decoded.email.toLowerCase() !== ALLOWED_EMAIL || decoded.email_verified !== true) {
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
    console.error('Preview error:', err);
    res.status(400).json({ error: err.message || 'Failed to parse uploaded file(s).' });
  }
});

// Import a brand-new book and all its chapters
app.post('/api/books/import', requireOwner, upload.array('files', 50), async (req, res) => {
  try {
    const parsed = await parseUploadedFiles(req.files);
    const now = new Date().toISOString();

    const title = String(req.body.title || parsed.title || 'Untitled Book').trim().slice(0, 280);
    const author = String(req.body.author || parsed.author || 'Unknown Author').trim().slice(0, 180);
    const synopsis = String(req.body.synopsis ?? parsed.synopsis ?? '').trim().slice(0, 4800);
    const contentType = ['webnovel', 'ebook', 'manga'].includes(req.body.contentType)
      ? req.body.contentType
      : parsed.contentType;
    const status = ['reading', 'plan_to_read', 'completed', 'on_hold', 'dropped'].includes(req.body.status)
      ? req.body.status
      : 'plan_to_read';

    let tags = parsed.tags || [];
    if (typeof req.body.tags === 'string') {
      tags = req.body.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 20);
    }

    const coverDataUrl =
      typeof req.body.coverDataUrl === 'string' && req.body.coverDataUrl.length <= 450000
        ? req.body.coverDataUrl
        : parsed.coverDataUrl || '';

    const totalWords = parsed.chapters.reduce((sum, c) => sum + (c.wordCount || 0), 0);

    const bookRef = db.collection('books').doc();
    const bookData = {
      ownerId: req.user.uid,
      title,
      author,
      synopsis,
      contentType,
      status,
      tags,
      coverDataUrl,
      chapterCount: parsed.chapters.length,
      currentChapterNumber: 0,
      currentChapterId: '',
      totalWords,
      createdAt: now,
      updatedAt: now,
      lastReadAt: '',
    };

    await bookRef.set(bookData);

    // Batch write chapters in chunks of 350
    const CHUNK_SIZE = 350;
    for (let i = 0; i < parsed.chapters.length; i += CHUNK_SIZE) {
      const batch = db.batch();
      const slice = parsed.chapters.slice(i, i + CHUNK_SIZE);
      slice.forEach((ch, offset) => {
        const chapterNumber = i + offset + 1;
        const chRef = db.collection('chapters').doc();
        batch.set(chRef, {
          ownerId: req.user.uid,
          bookId: bookRef.id,
          chapterNumber,
          title: ch.title,
          chapterType: ch.chapterType,
          content: ch.content || '',
          pages: ch.pages || [],
          wordCount: ch.wordCount || 0,
          readTimeMinutes: ch.readTimeMinutes || 1,
          contentHash: ch.contentHash,
          addedAt: now,
        });
      });
      await batch.commit();
    }

    res.status(201).json({ id: bookRef.id, ...bookData });
  } catch (err) {
    console.error('Import error:', err);
    res.status(400).json({ error: err.message || 'Failed to import book.' });
  }
});

// Append only NEW chapters to an existing ongoing book (preserving progress & bookmarks)
app.post('/api/books/:bookId/append', requireOwner, upload.array('files', 50), async (req, res) => {
  try {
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

    // Fetch existing chapter hashes & normalized titles
    const existingSnap = await db
      .collection('chapters')
      .where('ownerId', '==', req.user.uid)
      .where('bookId', '==', bookId)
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
    const addedWords = newChapters.reduce((sum, c) => sum + (c.wordCount || 0), 0);

    const CHUNK_SIZE = 350;
    for (let i = 0; i < newChapters.length; i += CHUNK_SIZE) {
      const batch = db.batch();
      const slice = newChapters.slice(i, i + CHUNK_SIZE);
      slice.forEach((ch, offset) => {
        const chapterNumber = maxChapterNumber + i + offset + 1;
        const chRef = db.collection('chapters').doc();
        batch.set(chRef, {
          ownerId: req.user.uid,
          bookId,
          chapterNumber,
          title: ch.title,
          chapterType: ch.chapterType,
          content: ch.content || '',
          pages: ch.pages || [],
          wordCount: ch.wordCount || 0,
          readTimeMinutes: ch.readTimeMinutes || 1,
          contentHash: ch.contentHash,
          addedAt: now,
        });
      });
      await batch.commit();
    }

    const totalChapters = maxChapterNumber + newChapters.length;
    if (newChapters.length > 0) {
      await bookRef.update({
        chapterCount: totalChapters,
        totalWords: (bookData.totalWords || 0) + addedWords,
        updatedAt: now,
      });
    }

    res.json({
      addedCount: newChapters.length,
      skippedCount,
      totalChapters,
    });
  } catch (err) {
    console.error('Append error:', err);
    res.status(400).json({ error: err.message || 'Failed to append new chapters.' });
  }
});

// Full-text search across all chapters of a book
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

    const chapSnap = await db
      .collection('chapters')
      .where('ownerId', '==', req.user.uid)
      .where('bookId', '==', bookId)
      .select('chapterNumber', 'title', 'content', 'chapterType')
      .get();

    const needle = queryStr.toLowerCase();
    const matches = [];

    chapSnap.forEach((doc) => {
      const d = doc.data();
      if (d.chapterType === 'images') return;
      const content = d.content || '';
      const lower = content.toLowerCase();
      const idx = lower.indexOf(needle);
      if (idx !== -1) {
        const start = Math.max(0, idx - 80);
        const end = Math.min(content.length, idx + needle.length + 100);
        const snippet =
          (start > 0 ? '…' : '') +
          content.slice(start, end).replace(/\s+/g, ' ').trim() +
          (end < content.length ? '…' : '');
        matches.push({
          chapterId: doc.id,
          chapterNumber: d.chapterNumber,
          title: d.title,
          snippet,
        });
      }
    });

    matches.sort((a, b) => a.chapterNumber - b.chapterNumber);
    res.json({ matches: matches.slice(0, 50) });
  } catch (err) {
    console.error('Search error:', err);
    res.status(500).json({ error: 'Failed to search chapters.' });
  }
});

// Delete a book and all its chapters and bookmarks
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
