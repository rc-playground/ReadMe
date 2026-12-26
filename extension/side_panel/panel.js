// Side Panel UI Controller for ReadMe Manga Scraper

(() => {
  const DEFAULT_README_URL = 'https://readme-hub-681349806412.us-east1.run.app/';

  const el = {
    btnScanTab: document.getElementById('btnScanTab'),
    readmeStatusBar: document.getElementById('readmeStatusBar'),
    statusText: document.getElementById('statusText'),
    btnRefreshReadMe: document.getElementById('btnRefreshReadMe'),
    btnOpenReadMe: document.getElementById('btnOpenReadMe'),

    inputUrl: document.getElementById('inputUrl'),
    btnLoadUrl: document.getElementById('btnLoadUrl'),
    inputTitle: document.getElementById('inputTitle'),
    inputAuthor: document.getElementById('inputAuthor'),
    selectType: document.getElementById('selectType'),
    inputFilename: document.getElementById('inputFilename'),
    inputCoverUrl: document.getElementById('inputCoverUrl'),
    btnClearCover: document.getElementById('btnClearCover'),
    coverPreview: document.getElementById('coverPreview'),
    coverPlaceholder: document.getElementById('coverPlaceholder'),

    btnUploadReadMe: document.getElementById('btnUploadReadMe'),
    btnDownloadEpub: document.getElementById('btnDownloadEpub'),
    btnDownloadCbz: document.getElementById('btnDownloadCbz'),
    btnDownloadPngs: document.getElementById('btnDownloadPngs'),
    btnRetryFailed: document.getElementById('btnRetryFailed'),
    btnStop: document.getElementById('btnStop'),
    progressFill: document.getElementById('progressFill'),
    progressLabel: document.getElementById('progressLabel'),

    btnToggleAdvanced: document.getElementById('btnToggleAdvanced'),
    advancedPanel: document.getElementById('advancedPanel'),
    convertPngWrap: document.getElementById('convertPngWrap'),
    chkConvertPng: document.getElementById('chkConvertPng'),
    inputDelayMs: document.getElementById('inputDelayMs'),
    inputBatchMb: document.getElementById('inputBatchMb'),
    inputLanguage: document.getElementById('inputLanguage'),
    selectTargetBook: document.getElementById('selectTargetBook'),
    inputReadMeUrl: document.getElementById('inputReadMeUrl'),
    inputTags: document.getElementById('inputTags'),

    selectFirstChapter: document.getElementById('selectFirstChapter'),
    selectLastChapter: document.getElementById('selectLastChapter'),
    chkShowUrls: document.getElementById('chkShowUrls'),
    inputFilter: document.getElementById('inputFilter'),

    chapterCount: document.getElementById('chapterCount'),
    selectedCount: document.getElementById('selectedCount'),
    parserName: document.getElementById('parserName'),
    delayBadge: document.getElementById('delayBadge'),

    btnSelectAll: document.getElementById('btnSelectAll'),
    btnUnselectAll: document.getElementById('btnUnselectAll'),
    btnSelectFailed: document.getElementById('btnSelectFailed'),
    btnReverseOrder: document.getElementById('btnReverseOrder'),
    btnCopyUrls: document.getElementById('btnCopyUrls'),
    chapterList: document.getElementById('chapterList'),

    logOutput: document.getElementById('logOutput'),
  };

  let currentParser = null;
  let currentMediaType = 'images';
  let currentSynopsis = '';
  let chapters = [];
  let isRunning = false;
  let lastJobMode = 'upload';
  let activeAbortController = null;
  let readMeStatus = { connected: false, driveConnected: false };

  function log(message, level = 'info') {
    const line = document.createElement('div');
    line.className = `log-line log-${level}`;
    const time = new Date().toLocaleTimeString([], { hour12: false });
    line.textContent = `[${time}] ${message}`;
    el.logOutput.appendChild(line);
    el.logOutput.scrollTop = el.logOutput.scrollHeight;
  }

  function setProgress(percent, message) {
    el.progressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    if (message !== undefined) {
      el.progressLabel.textContent = message;
    }
  }

  function updateCoverPreview() {
    const url = el.inputCoverUrl.value.trim();
    if (!url) {
      el.coverPreview.classList.add('hidden');
      el.coverPlaceholder.classList.remove('hidden');
      el.coverPreview.removeAttribute('src');
      return;
    }
    el.coverPreview.src = url;
    el.coverPreview.classList.remove('hidden');
    el.coverPlaceholder.classList.add('hidden');
  }

  el.coverPreview.addEventListener('error', () => {
    el.coverPreview.classList.add('hidden');
    el.coverPlaceholder.classList.remove('hidden');
  });

  // =========================================================================
  // Settings persistence (chrome.storage.local)
  // =========================================================================
  async function loadSettings() {
    const stored = await chrome.storage.local.get([
      'convertToPng',
      'delayMs',
      'maxBatchMb',
      'readMeUrl',
    ]);
    if (typeof stored.convertToPng === 'boolean') {
      el.chkConvertPng.checked = stored.convertToPng;
    }
    if (typeof stored.delayMs === 'number') {
      el.inputDelayMs.value = String(stored.delayMs);
      el.delayBadge.textContent = `${stored.delayMs} ms`;
    }
    if (typeof stored.maxBatchMb === 'number') {
      el.inputBatchMb.value = String(stored.maxBatchMb);
    }
    if (typeof stored.readMeUrl === 'string' && stored.readMeUrl) {
      el.inputReadMeUrl.value = stored.readMeUrl;
    }
  }

  async function saveSettings() {
    const delayMs = Math.max(0, Number(el.inputDelayMs.value) || 0);
    const maxBatchMb = Math.max(4, Math.min(24, Number(el.inputBatchMb.value) || 14));
    el.delayBadge.textContent = `${delayMs} ms`;
    await chrome.storage.local.set({
      convertToPng: el.chkConvertPng.checked,
      delayMs,
      maxBatchMb,
      readMeUrl: el.inputReadMeUrl.value.trim() || DEFAULT_README_URL,
    });
  }

  // =========================================================================
  // ReadMe Tab Connection Status
  // =========================================================================
  async function checkReadMeConnection() {
    const baseUrl = el.inputReadMeUrl.value.trim() || DEFAULT_README_URL;
    el.readmeStatusBar.className = 'status-bar status-unknown';
    el.statusText.textContent = 'Checking ReadMe tab...';

    const res = await chrome.runtime.sendMessage({
      type: 'README_BRIDGE_REQUEST',
      baseUrl,
      action: 'PING',
    });

    if (!res?.ok) {
      readMeStatus = { connected: false, driveConnected: false };
      el.readmeStatusBar.className = 'status-bar status-warn';
      el.statusText.textContent =
        res?.code === 'TAB_NOT_FOUND'
          ? 'ReadMe tab not open — click Open ReadMe'
          : res?.error || 'Could not reach ReadMe tab';
      updateActionButtons();
      return;
    }

    const data = res.data || {};
    if (!data.signedIn || !data.isOwner) {
      readMeStatus = { connected: false, driveConnected: false };
      el.readmeStatusBar.className = 'status-bar status-warn';
      el.statusText.textContent = 'ReadMe open — please sign in as owner';
      updateActionButtons();
      return;
    }

    if (!data.driveConnected) {
      readMeStatus = { connected: true, driveConnected: false };
      el.readmeStatusBar.className = 'status-bar status-warn';
      el.statusText.textContent = `Signed in (${data.email}) — connect Google Drive in ReadMe`;
      updateActionButtons();
      await refreshReadMeBooks(baseUrl);
      return;
    }

    readMeStatus = { connected: true, driveConnected: true };
    el.readmeStatusBar.className = 'status-bar status-ready';
    el.statusText.textContent = `ReadMe ready (${data.email})`;
    updateActionButtons();
    await refreshReadMeBooks(baseUrl);
  }

  async function refreshReadMeBooks(baseUrl) {
    const res = await chrome.runtime.sendMessage({
      type: 'README_BRIDGE_REQUEST',
      baseUrl,
      action: 'LIST_BOOKS',
    });
    if (!res?.ok || !Array.isArray(res.data?.books)) return;

    const prevValue = el.selectTargetBook.value;
    el.selectTargetBook.innerHTML = '';

    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = 'Auto-match by Title (or Create New)';
    el.selectTargetBook.appendChild(autoOpt);

    for (const book of res.data.books) {
      const opt = document.createElement('option');
      opt.value = book.id;
      opt.textContent = `${book.title} (${book.chapterCount || 0} ch)`;
      el.selectTargetBook.appendChild(opt);
    }

    if (prevValue) {
      el.selectTargetBook.value = prevValue;
    }
  }

  // =========================================================================
  // Series Scanning & Chapter List Rendering
  // =========================================================================
  function syncModeUi() {
    const isText = currentMediaType === 'text';
    el.btnDownloadEpub.classList.toggle('hidden', !isText);
    el.btnDownloadCbz.classList.toggle('hidden', isText);
    el.btnDownloadPngs.classList.toggle('hidden', isText);
    el.convertPngWrap.classList.toggle('hidden', isText);
  }

  async function scanUrl(url, preferredFormat = el.selectType.value || 'auto') {
    if (!url || !/^https?:\/\//i.test(url)) {
      setProgress(0, 'Please enter a valid http(s) URL.');
      return;
    }

    el.inputUrl.value = url;
    const parser = window.ReadMeParsers.getParserForUrl(url, preferredFormat);
    currentParser = parser;
    currentMediaType = parser.mediaType || 'images';
    syncModeUi();
    el.parserName.textContent = parser.name;
    setProgress(15, `Scanning chapters using ${parser.name}...`);
    log(`Scanning ${url} with ${parser.name}...`);

    try {
      const parsed = await parser.parseSeries(url);
      currentMediaType = parsed.mediaType || parser.mediaType || 'images';
      el.inputUrl.value = parsed.seriesUrl || url;
      el.inputTitle.value = parsed.title || '';
      el.inputAuthor.value = parsed.author || 'Unknown Author';
      el.selectType.value = parsed.contentType || (currentMediaType === 'text' ? 'webnovel' : 'auto');
      el.inputFilename.value = parsed.filename || window.ReadMeParsers.sanitizeFilename(parsed.title);
      el.inputCoverUrl.value = parsed.coverUrl || '';
      el.inputTags.value = (parsed.tags || []).join(', ');
      el.inputLanguage.value = parsed.language || 'en';
      currentSynopsis = parsed.synopsis || '';
      updateCoverPreview();
      syncModeUi();

      chapters = parsed.chapters || [];
      rebuildRangeDropdowns();
      renderChapterList();
      updateActionButtons();

      if (chapters.length === 0) {
        setProgress(0, 'No chapters found on this page. Navigate to a series page and try again.');
        log('No chapters detected on page.', 'warn');
      } else {
        setProgress(0, `Found ${chapters.length} chapters (${currentMediaType === 'text' ? 'Text → EPUB' : 'Images → CBZ'}).`);
        log(`Found ${chapters.length} chapters for "${parsed.title}" (${currentMediaType}).`, 'success');
      }
    } catch (err) {
      setProgress(0, `Scan failed: ${err?.message || err}`);
      log(`Scan error: ${err?.message || err}`, 'error');
    }
  }

  async function scanCurrentTab() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.url) {
        setProgress(0, 'Could not read active tab URL.');
        return;
      }
      await scanUrl(tab.url);
    } catch (err) {
      setProgress(0, `Tab query error: ${err?.message || err}`);
    }
  }

  function rebuildRangeDropdowns() {
    el.selectFirstChapter.innerHTML = '';
    el.selectLastChapter.innerHTML = '';

    const disabled = chapters.length === 0;
    el.selectFirstChapter.disabled = disabled;
    el.selectLastChapter.disabled = disabled;
    el.btnSelectAll.disabled = disabled;
    el.btnUnselectAll.disabled = disabled;
    el.btnReverseOrder.disabled = disabled;
    el.btnCopyUrls.disabled = disabled;

    if (disabled) return;

    chapters.forEach((ch, idx) => {
      const label = `${idx + 1}. ${ch.title}`;
      const opt1 = document.createElement('option');
      opt1.value = String(idx);
      opt1.textContent = label;
      el.selectFirstChapter.appendChild(opt1);

      const opt2 = document.createElement('option');
      opt2.value = String(idx);
      opt2.textContent = label;
      el.selectLastChapter.appendChild(opt2);
    });

    el.selectFirstChapter.value = '0';
    el.selectLastChapter.value = String(chapters.length - 1);
  }

  function applyRangeSelection() {
    const startIdx = Number(el.selectFirstChapter.value);
    const endIdx = Number(el.selectLastChapter.value);
    const lo = Math.min(startIdx, endIdx);
    const hi = Math.max(startIdx, endIdx);

    chapters.forEach((ch, idx) => {
      ch.included = idx >= lo && idx <= hi;
    });
    renderChapterList();
    updateActionButtons();
  }

  function renderChapterList() {
    const filterTerm = el.inputFilter.value.trim().toLowerCase();
    const showUrls = el.chkShowUrls.checked;

    el.chapterList.innerHTML = '';

    if (chapters.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'No chapters loaded yet.';
      el.chapterList.appendChild(empty);
      updateCounts();
      return;
    }

    const fragment = document.createDocumentFragment();
    chapters.forEach((ch, idx) => {
      if (
        filterTerm &&
        !ch.title.toLowerCase().includes(filterTerm) &&
        !ch.url.toLowerCase().includes(filterTerm)
      ) {
        return;
      }

      const row = document.createElement('div');
      row.className = `chapter-row${ch.status && ch.status !== 'idle' ? ` is-${ch.status}` : ''}`;
      row.dataset.url = ch.url;

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = Boolean(ch.included);
      checkbox.disabled = isRunning;
      checkbox.addEventListener('change', () => {
        chapters[idx].included = checkbox.checked;
        updateCounts();
        updateActionButtons();
      });

      const titleCol = document.createElement('div');
      titleCol.className = 'chapter-title-col';

      const titleInput = document.createElement('input');
      titleInput.type = 'text';
      titleInput.className = 'chapter-title-input';
      titleInput.value = ch.title;
      titleInput.disabled = isRunning;
      titleInput.addEventListener('change', () => {
        chapters[idx].title = titleInput.value.trim() || `Chapter ${idx + 1}`;
      });
      titleCol.appendChild(titleInput);

      if (showUrls) {
        const urlLine = document.createElement('div');
        urlLine.className = 'chapter-url-line';
        urlLine.textContent = ch.url;
        urlLine.title = ch.url;
        titleCol.appendChild(urlLine);
      }

      const stateEl = document.createElement('span');
      stateEl.className = 'chapter-state';
      stateEl.textContent = ch.statusLabel || '';

      row.appendChild(checkbox);
      row.appendChild(titleCol);
      row.appendChild(stateEl);
      fragment.appendChild(row);
    });

    el.chapterList.appendChild(fragment);
    updateCounts();
  }

  function updateChapterRowState(url, status, label) {
    const ch = chapters.find((c) => c.url === url);
    if (ch) {
      ch.status = status;
      ch.statusLabel = label;
    }
    const row = el.chapterList.querySelector(`.chapter-row[data-url="${CSS.escape(url)}"]`);
    if (row) {
      row.className = `chapter-row${status && status !== 'idle' ? ` is-${status}` : ''}`;
      const stateEl = row.querySelector('.chapter-state');
      if (stateEl) stateEl.textContent = label || '';
      if (status === 'scraping') {
        row.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function updateCounts() {
    el.chapterCount.textContent = String(chapters.length);
    const selected = chapters.filter((c) => c.included).length;
    el.selectedCount.textContent = String(selected);
  }

  function getFailedChapters() {
    return chapters.filter((c) => c.status === 'error');
  }

  function selectOnlyFailedChapters() {
    const failed = getFailedChapters();
    if (failed.length === 0) return 0;
    chapters.forEach((c) => {
      c.included = c.status === 'error';
    });
    renderChapterList();
    updateActionButtons();
    const firstFailedRow = el.chapterList.querySelector('.chapter-row.is-error');
    if (firstFailedRow) {
      firstFailedRow.scrollIntoView({ block: 'nearest' });
    }
    return failed.length;
  }

  function updateActionButtons() {
    const selectedCount = chapters.filter((c) => c.included).length;
    const failedCount = getFailedChapters().length;
    const hasSelection = selectedCount > 0 && !isRunning;

    el.btnUploadReadMe.disabled = !hasSelection;
    el.btnDownloadEpub.disabled = !hasSelection;
    el.btnDownloadCbz.disabled = !hasSelection;
    el.btnDownloadPngs.disabled = !hasSelection;
    el.btnScanTab.disabled = isRunning;
    el.btnLoadUrl.disabled = isRunning;

    el.btnSelectFailed.textContent = `Select Failed (${failedCount})`;
    el.btnSelectFailed.disabled = failedCount === 0 || isRunning;

    el.btnRetryFailed.textContent = `Retry Failed (${failedCount})`;
    el.btnRetryFailed.disabled = failedCount === 0 || isRunning;
    el.btnRetryFailed.classList.toggle('hidden', failedCount === 0 || isRunning);

    el.btnStop.classList.toggle('hidden', !isRunning);
  }

  // =========================================================================
  // Scrape & Upload / Download Execution
  // =========================================================================
  async function startJob(mode) {
    if (isRunning) return;
    const selected = chapters.filter((c) => c.included);
    if (selected.length === 0) return;
    lastJobMode = mode;

    if (mode === 'upload') {
      await checkReadMeConnection();
      if (!readMeStatus.connected || !readMeStatus.driveConnected) {
        setProgress(
          0,
          'Open ReadMe, sign in, and connect Google Drive before uploading (or use Pack EPUB / Download CBZ).'
        );
        log('Upload blocked: ReadMe tab is not signed in with Google Drive connected.', 'warn');
        return;
      }
    }

    isRunning = true;
    activeAbortController = new AbortController();
    selected.forEach((c) => updateChapterRowState(c.url, 'idle', 'Queued'));
    updateActionButtons();

    const tags = el.inputTags.value
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const activeParser =
      currentParser ||
      window.ReadMeParsers.getParserForUrl(el.inputUrl.value, el.selectType.value || 'auto');

    try {
      const result = await window.ReadMeScraper.runScrapeJob({
        mode,
        mediaType: currentMediaType,
        parser: activeParser,
        chapters: selected,
        meta: {
          title: el.inputTitle.value.trim() || 'Untitled Series',
          author: el.inputAuthor.value.trim() || 'Unknown Author',
          language: el.inputLanguage.value.trim() || 'en',
          synopsis: currentSynopsis,
          contentType: el.selectType.value || 'auto',
          filename: el.inputFilename.value.trim() || el.inputTitle.value.trim(),
          coverUrl: el.inputCoverUrl.value.trim(),
          tags,
        },
        options: {
          convertToPng: el.chkConvertPng.checked,
          delayMs: Number(el.inputDelayMs.value) || 0,
          maxBatchMb: Number(el.inputBatchMb.value) || 14,
          readMeUrl: el.inputReadMeUrl.value.trim() || DEFAULT_README_URL,
          targetBookId: el.selectTargetBook.value || '',
        },
        signal: activeAbortController.signal,
        onProgress: ({ percent, message }) => setProgress(percent, message),
        onChapterState: (url, status, label) => updateChapterRowState(url, status, label),
        onLog: (msg, level) => log(msg, level),
      });

      if (mode === 'upload') {
        log(
          `Finished uploading ${result.completedChapters} chapters to ReadMe!`,
          'success'
        );
        await refreshReadMeBooks(el.inputReadMeUrl.value.trim() || DEFAULT_README_URL);
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        setProgress(0, 'Stopped by user.');
        log('Scraping job stopped by user.', 'warn');
      } else {
        setProgress(0, `Error: ${err?.message || err}`);
        log(`Job failed: ${err?.message || err}`, 'error');
      }
    } finally {
      isRunning = false;
      activeAbortController = null;
      updateActionButtons();
      renderChapterList();
    }
  }

  // =========================================================================
  // Event Listeners
  // =========================================================================
  el.btnScanTab.addEventListener('click', () => {
    void scanCurrentTab();
  });

  el.btnLoadUrl.addEventListener('click', () => {
    void scanUrl(el.inputUrl.value.trim(), el.selectType.value || 'auto');
  });

  el.selectType.addEventListener('change', () => {
    const val = el.selectType.value;
    if (val === 'webnovel' || val === 'ebook') {
      currentMediaType = 'text';
      currentParser = window.ReadMeParsers.GenericWebNovelParser;
      el.parserName.textContent = currentParser.name;
    } else if (val === 'manga' || val === 'webtoon') {
      currentMediaType = 'images';
      currentParser = window.ReadMeParsers.getParserForUrl(el.inputUrl.value, val);
      el.parserName.textContent = currentParser.name;
    }
    syncModeUi();
    updateActionButtons();
  });

  el.btnRefreshReadMe.addEventListener('click', () => {
    void checkReadMeConnection();
  });

  el.btnOpenReadMe.addEventListener('click', async () => {
    const baseUrl = el.inputReadMeUrl.value.trim() || DEFAULT_README_URL;
    await chrome.runtime.sendMessage({ type: 'OPEN_README_TAB', baseUrl });
  });

  el.inputCoverUrl.addEventListener('change', updateCoverPreview);
  el.btnClearCover.addEventListener('click', () => {
    el.inputCoverUrl.value = '';
    updateCoverPreview();
  });

  el.btnToggleAdvanced.addEventListener('click', () => {
    const hidden = el.advancedPanel.classList.toggle('hidden');
    el.btnToggleAdvanced.textContent = hidden ? 'Advanced Options ▾' : 'Advanced Options ▴';
  });

  el.chkConvertPng.addEventListener('change', () => void saveSettings());
  el.inputDelayMs.addEventListener('change', () => void saveSettings());
  el.inputBatchMb.addEventListener('change', () => void saveSettings());
  el.inputReadMeUrl.addEventListener('change', async () => {
    await saveSettings();
    await checkReadMeConnection();
  });

  el.selectFirstChapter.addEventListener('change', applyRangeSelection);
  el.selectLastChapter.addEventListener('change', applyRangeSelection);
  el.chkShowUrls.addEventListener('change', renderChapterList);
  el.inputFilter.addEventListener('input', renderChapterList);

  el.btnSelectAll.addEventListener('click', () => {
    chapters.forEach((c) => { c.included = true; });
    renderChapterList();
    updateActionButtons();
  });

  el.btnUnselectAll.addEventListener('click', () => {
    chapters.forEach((c) => { c.included = false; });
    renderChapterList();
    updateActionButtons();
  });

  el.btnSelectFailed.addEventListener('click', () => {
    const count = selectOnlyFailedChapters();
    if (count > 0) {
      setProgress(0, `Selected ${count} failed chapter${count === 1 ? '' : 's'} — click Upload/Download or Retry Failed.`);
      log(`Selected ${count} failed chapter(s) only.`, 'warn');
    }
  });

  el.btnReverseOrder.addEventListener('click', () => {
    chapters.reverse();
    rebuildRangeDropdowns();
    renderChapterList();
  });

  el.btnCopyUrls.addEventListener('click', async () => {
    const urls = chapters.filter((c) => c.included).map((c) => c.url).join('\n');
    try {
      await navigator.clipboard.writeText(urls);
      log(`Copied ${chapters.filter((c) => c.included).length} chapter URLs to clipboard.`, 'success');
    } catch {
      log('Could not copy URLs to clipboard.', 'warn');
    }
  });

  el.btnUploadReadMe.addEventListener('click', () => void startJob('upload'));
  el.btnDownloadEpub.addEventListener('click', () => void startJob('epub'));
  el.btnDownloadCbz.addEventListener('click', () => void startJob('cbz'));
  el.btnDownloadPngs.addEventListener('click', () => void startJob('pngs'));
  el.btnRetryFailed.addEventListener('click', () => {
    const count = selectOnlyFailedChapters();
    if (count > 0) {
      log(`Retrying ${count} failed chapter(s) using mode "${lastJobMode}"...`, 'info');
      void startJob(lastJobMode);
    }
  });
  el.btnStop.addEventListener('click', () => {
    activeAbortController?.abort();
  });

  // =========================================================================
  // Initialization
  // =========================================================================
  (async () => {
    await loadSettings();
    syncModeUi();
    await checkReadMeConnection();
    // Auto-scan the active tab if it matches WeebCentral or a known web novel site
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (
        tab?.url &&
        (window.ReadMeParsers.WeebCentralParser.matches(tab.url) ||
          window.ReadMeParsers.GenericWebNovelParser.matches(tab.url))
      ) {
        await scanUrl(tab.url, 'auto');
      }
    } catch {
      // Ignore if tab cannot be read on init
    }
  })();
})();
