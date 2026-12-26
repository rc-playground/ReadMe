# ReadMe Manga Scraper (Chrome Extension — Manifest V3)

A WebToEpub-inspired Chrome Side Panel extension that scrapes manga and manhwa chapters from **weebcentral.com** (plus a generic fallback parser for other manga/manhwa sites), packs them into chapter-sorted `.cbz` archives or loose PNG folders, and uploads batches directly into your signed-in **ReadMe** app (`https://readme-hub-681349806412.us-east1.run.app/`).

## Installing in Chrome (Load Unpacked)

1. Open Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked**.
4. Select the `extension/` folder inside this repository.
5. Pin **ReadMe Manga Scraper** to your toolbar and click its icon to open the Side Panel.

## How to Use

1. **Direct Upload to ReadMe**:
   - Open your ReadMe app tab (`https://readme-hub-681349806412.us-east1.run.app/`), sign in with your owner Google account, and connect Google Drive.
   - Navigate to any manga/manhwa series page on `weebcentral.com` (or another manga site).
   - Click the extension icon to open the Side Panel, then click **Scan Current Tab**.
   - Use **First Chapter / Last Chapter**, **Filter**, **Select All / Unselect All**, or individual checkboxes to pick which chapters to scrape.
   - Click **Upload to ReadMe** — chapters are automatically batched (≤ 14 MB per batch by default) and uploaded directly through your open ReadMe tab. Existing books are automatically appended with deduplication.
2. **Local Downloads**:
   - **Download CBZ**: Saves chapter-sorted `.cbz` archive(s) ready for offline reading or dragging into ReadMe later.
   - **Download PNGs**: Converts every page to `.png` and saves them organized into `<Series>/<Chapter>/001.png`, `002.png`, etc.
   - Toggle **Convert pages to PNG** if you also want PNG conversion inside `.cbz` archives and ReadMe uploads (off by default to keep chapter sizes smaller and faster to upload).
