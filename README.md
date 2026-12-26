# ReadMe

A private, dark-mode personal reading sanctuary for **EPUB ebooks, web novels, and manga** — inspired by Fenrir Realm.

## Features

- **Smart Book Ingestion**: Upload `.epub`, `.txt`, `.md`, `.html`, `.zip`, or `.cbz` archives. Automatically extracts cover art, title, author, synopsis, tags, table of contents, chapter splits, word counts, and estimated read times.
- **Incremental Chapter Updates**: Upload a newer EPUB or additional chapter files to an ongoing series to append only new chapters while keeping reading progress and bookmarks intact.
- **Continue Reading Hero & Shelves**: Resume your last-read chapter in one click, organize books by shelf (*Reading*, *Plan to Read*, *Completed*, *On Hold*, *Dropped*), filter by format (*Web Novel*, *Ebook*, *Manga*) or tag, and sort by last read or recently updated.
- **Distraction-Free Chapter Reader**:
  - Clean centered chapter heading with read-time and date metadata
  - Chapter-by-chapter navigation with keyboard shortcuts (`←` / `→`) and slide-out Table of Contents
  - Full Reader Appearance drawer: 5 theme presets (*Fenrir Dark*, *OLED Black*, *Slate Night*, *Warm Sepia*, *Clean Light*), 4 fonts, font size, line height, paragraph spacing, column width, and text alignment — synced across devices
  - Bookmarks & personal notes per chapter
  - In-book full-text search across all chapters
  - Browser Text-to-Speech (listen aloud) and vertical-strip / single-page Manga reader mode
- **Private Single-Owner Access**: Locked to the owner's verified Google account on frontend, backend API, and Firestore security rules.

## Local Development

```bash
bun install
bun run build
npm start
```
