// Site parsers for ReadMe Manga Scraper:
// 1. WeebCentralParser (dedicated, HTMX-aware for full-chapter-list & long_strip images)
// 2. GenericMangaParser (heuristic fallback for other manga/manhwa sites)

(() => {
  function parseHtml(html, baseUrl) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    if (baseUrl) {
      let base = doc.querySelector('base');
      if (!base) {
        base = doc.createElement('base');
        base.href = baseUrl;
        doc.head.prepend(base);
      }
    }
    return doc;
  }

  function resolveUrl(href, baseUrl) {
    if (!href) return '';
    try {
      return new URL(href.trim(), baseUrl).href;
    } catch {
      return '';
    }
  }

  async function fetchHtml(url, signal) {
    const res = await fetch(url, {
      credentials: 'include',
      signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return res.text();
  }

  function cleanText(str) {
    return String(str || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function sanitizeFilename(name) {
    return String(name || 'manga')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
      .replace(/\s+/g, '_')
      .slice(0, 80) || 'manga';
  }

  function isLikelyPageImage(url, imgEl) {
    if (!url || url.startsWith('data:')) return false;
    const lower = url.toLowerCase();
    if (
      lower.includes('logo') ||
      lower.includes('avatar') ||
      lower.includes('icon') ||
      lower.includes('favicon') ||
      lower.includes('banner') ||
      lower.includes('discord') ||
      lower.includes('patreon') ||
      lower.includes('ko-fi') ||
      lower.includes('gravatar') ||
      lower.endsWith('.svg') ||
      lower.includes('/ads/')
    ) {
      return false;
    }
    if (imgEl) {
      const alt = (imgEl.getAttribute('alt') || '').toLowerCase();
      if (alt.includes('avatar') || alt.includes('logo') || alt.includes('icon')) {
        return false;
      }
      const w = Number(imgEl.getAttribute('width') || 0);
      const h = Number(imgEl.getAttribute('height') || 0);
      if ((w > 0 && w < 120) || (h > 0 && h < 120)) {
        return false;
      }
    }
    return true;
  }

  function extractImgSrc(img, baseUrl) {
    const candidates = [
      img.getAttribute('data-src'),
      img.getAttribute('data-original'),
      img.getAttribute('data-lazy-src'),
      img.getAttribute('data-url'),
      img.getAttribute('data-cfsrc'),
      img.getAttribute('src'),
    ];
    for (const raw of candidates) {
      if (!raw) continue;
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith('data:') || trimmed.includes('loading.gif') || trimmed.includes('blank.')) {
        continue;
      }
      const resolved = resolveUrl(trimmed, baseUrl);
      if (resolved) return resolved;
    }
    return '';
  }

  // =========================================================================
  // 1. WeebCentral Parser (weebcentral.com)
  // =========================================================================
  const WeebCentralParser = {
    name: 'WeebCentralParser',

    matches(url) {
      try {
        const host = new URL(url).hostname.toLowerCase();
        return host === 'weebcentral.com' || host.endsWith('.weebcentral.com');
      } catch {
        return false;
      }
    },

    async parseSeries(inputUrl, signal) {
      let seriesUrl = inputUrl;
      let html = await fetchHtml(seriesUrl, signal);
      let doc = parseHtml(html, seriesUrl);

      // If user is currently on a chapter page (/chapters/<ID>), follow link back to /series/<ID>
      const parsedInput = new URL(seriesUrl);
      if (parsedInput.pathname.includes('/chapters/')) {
        const seriesLink = doc.querySelector('a[href*="/series/"]');
        if (seriesLink) {
          seriesUrl = resolveUrl(seriesLink.getAttribute('href'), seriesUrl);
          html = await fetchHtml(seriesUrl, signal);
          doc = parseHtml(html, seriesUrl);
        }
      }

      const seriesMatch = new URL(seriesUrl).pathname.match(/\/series\/([^/]+)/);
      const seriesId = seriesMatch ? seriesMatch[1] : '';

      // Metadata extraction
      const title =
        cleanText(doc.querySelector('main h1, section h1, h1')?.textContent) ||
        cleanText(doc.querySelector('meta[property="og:title"]')?.getAttribute('content'))
          .replace(/\s*\|\s*Weeb Central.*$/i, '') ||
        'Untitled Series';

      const authorLinks = Array.from(doc.querySelectorAll('a[href*="author="], a[href*="/authors/"]'))
        .map((a) => cleanText(a.textContent))
        .filter(Boolean);
      const author = authorLinks.length > 0 ? Array.from(new Set(authorLinks)).join(', ') : 'Unknown Author';

      const coverEl =
        doc.querySelector('section picture img, main picture img, img[alt*="cover" i]') ||
        doc.querySelector('meta[property="og:image"]');
      const coverUrl = coverEl
        ? resolveUrl(coverEl.getAttribute('src') || coverEl.getAttribute('content'), seriesUrl)
        : '';

      const synopsis =
        cleanText(doc.querySelector('meta[property="og:description"], meta[name="description"]')?.getAttribute('content')) ||
        '';

      const tagEls = Array.from(
        doc.querySelectorAll('a[href*="included_tag="], a[href*="included_type="]')
      );
      const tags = Array.from(
        new Set(tagEls.map((a) => cleanText(a.textContent)).filter((t) => t && t.length < 40))
      );

      // Detect Manhwa / Manhua / Webtoon vs Manga from page type badges
      const typeLinks = Array.from(doc.querySelectorAll('a[href*="included_type="]'))
        .map((a) => cleanText(a.textContent).toLowerCase());
      const contentType = typeLinks.some((t) =>
        t.includes('manhwa') || t.includes('manhua') || t.includes('webtoon') || t.includes('oel')
      )
        ? 'webtoon'
        : 'manga';

      // Fetch full chapter list via WeebCentral's HTMX endpoint so all 100+ chapters are included
      let chapterDoc = doc;
      if (seriesId) {
        const hxBtn = doc.querySelector('[hx-get*="full-chapter-list"]');
        const fullListUrl = hxBtn
          ? resolveUrl(hxBtn.getAttribute('hx-get'), seriesUrl)
          : `${new URL(seriesUrl).origin}/series/${seriesId}/full-chapter-list`;
        try {
          const listHtml = await fetchHtml(fullListUrl, signal);
          if (listHtml && listHtml.includes('/chapters/')) {
            chapterDoc = parseHtml(listHtml, seriesUrl);
          }
        } catch (err) {
          console.warn('WeebCentral full-chapter-list fetch failed, falling back to page DOM:', err);
        }
      }

      const rawLinks = Array.from(chapterDoc.querySelectorAll('a[href*="/chapters/"]'));
      const seen = new Set();
      const chapters = [];

      for (const a of rawLinks) {
        const href = resolveUrl(a.getAttribute('href'), seriesUrl);
        if (!href || seen.has(href)) continue;
        // Skip non-chapter helper links
        if (!/\/chapters\/[A-Za-z0-9_-]+/.test(new URL(href).pathname)) continue;
        seen.add(href);

        // WeebCentral puts chapter name in a nested <span> inside the <a>, alongside date/time tags.
        const clone = a.cloneNode(true);
        clone.querySelectorAll('time, svg, .hidden').forEach((el) => el.remove());

        // Prefer the first meaningful span (e.g. "Chapter 1", "Episode 12", "S2 Chapter 4")
        let chTitle = '';
        const spans = Array.from(clone.querySelectorAll('span'))
          .map((s) => cleanText(s.textContent))
          .filter((t) => t && !/^(last read|new|\d{4}-\d{2}-\d{2})$/i.test(t));

        if (spans.length > 0) {
          // Pick the span containing "Chapter" / "Episode" / "Ch." if present, else first span
          chTitle =
            spans.find((s) => /\b(chapter|episode|ch\.|ep\.|vol\.|prologue|extra|side)\b/i.test(s)) ||
            spans[0];
        } else {
          chTitle = cleanText(clone.textContent);
        }

        if (!chTitle) chTitle = `Chapter ${chapters.length + 1}`;
        chapters.push({
          title: chTitle,
          url: href,
          included: true,
          status: 'idle',
        });
      }

      // WeebCentral lists chapters newest-first; reverse to chronological (Chapter 1 -> latest)
      chapters.reverse();

      return {
        parserName: this.name,
        seriesUrl,
        title,
        author,
        synopsis,
        coverUrl,
        contentType,
        tags,
        filename: sanitizeFilename(title),
        chapters,
      };
    },

    async fetchChapterImages(chapterUrl, signal) {
      const parsed = new URL(chapterUrl);
      const match = parsed.pathname.match(/\/chapters\/([^/]+)/);
      const chapterId = match ? match[1] : '';

      const urlsToTry = [];
      if (chapterId) {
        urlsToTry.push(
          `${parsed.origin}/chapters/${chapterId}/images?is_prev=False&current_page=1&reading_style=long_strip`
        );
      }
      urlsToTry.push(chapterUrl);

      for (const targetUrl of urlsToTry) {
        const html = await fetchHtml(targetUrl, signal);
        const doc = parseHtml(html, targetUrl);

        // If we fetched the main chapter page and it has an HTMX /images endpoint we haven't tried yet
        const hxImagesEl = doc.querySelector('[hx-get*="/images"]');
        if (hxImagesEl && targetUrl === chapterUrl) {
          const hxUrl = resolveUrl(hxImagesEl.getAttribute('hx-get'), chapterUrl);
          if (hxUrl && !urlsToTry.includes(hxUrl)) {
            const hxHtml = await fetchHtml(hxUrl, signal);
            const hxDoc = parseHtml(hxHtml, hxUrl);
            const hxImgs = extractWeebCentralImgs(hxDoc, hxUrl);
            if (hxImgs.length > 0) return hxImgs;
          }
        }

        const imgs = extractWeebCentralImgs(doc, targetUrl);
        if (imgs.length > 0) return imgs;
      }

      throw new Error(`No page images found on ${chapterUrl}`);
    },
  };

  function extractWeebCentralImgs(doc, baseUrl) {
    const sections = doc.querySelectorAll('section img, main img, img');
    const seen = new Set();
    const result = [];
    for (const img of sections) {
      const src = extractImgSrc(img, baseUrl);
      if (!src || seen.has(src)) continue;
      if (!isLikelyPageImage(src, img)) continue;
      seen.add(src);
      result.push(src);
    }
    return result;
  }

  // =========================================================================
  // 2. Generic Manga / Manhwa Fallback Parser
  // =========================================================================
  const GenericMangaParser = {
    name: 'GenericMangaParser',

    matches() {
      return true;
    },

    async parseSeries(inputUrl, signal) {
      const html = await fetchHtml(inputUrl, signal);
      const doc = parseHtml(html, inputUrl);

      const title =
        cleanText(doc.querySelector('h1')?.textContent) ||
        cleanText(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')) ||
        cleanText(doc.title) ||
        'Untitled Series';

      const author =
        cleanText(
          doc.querySelector('.author-content a, a[href*="author"], [itemprop="author"]')?.textContent
        ) || 'Unknown Author';

      const coverEl =
        doc.querySelector('.summary_image img, .thumb img, meta[property="og:image"]');
      const coverUrl = coverEl
        ? resolveUrl(
            coverEl.getAttribute('data-src') ||
              coverEl.getAttribute('src') ||
              coverEl.getAttribute('content'),
            inputUrl
          )
        : '';

      const synopsis =
        cleanText(
          doc.querySelector('meta[property="og:description"], meta[name="description"]')?.getAttribute('content')
        ) || '';

      // Try common manga CMS chapter list selectors first (Madara, MangaThemesia, etc.)
      const containerSelectors = [
        '#chapter-list a[href]',
        '.listing-chapters_wrap a[href]',
        '.wp-manga-chapter a[href]',
        '#chapterlist a[href]',
        '.chapters-list a[href]',
        '.chapter-list a[href]',
        'ul.main.version-chap a[href]',
        'a[href]',
      ];

      let links = [];
      for (const sel of containerSelectors) {
        const found = Array.from(doc.querySelectorAll(sel)).filter((a) => {
          const href = a.getAttribute('href') || '';
          const text = cleanText(a.textContent);
          if (!href || href.startsWith('#') || href.startsWith('javascript:')) return false;
          if (sel === 'a[href]') {
            return (
              /\/(chapter|ch|episode|ep|read)[-_/\d]/i.test(href) ||
              /\b(chapter|ch\.|episode|ep\.)\s*\d+/i.test(text)
            );
          }
          return true;
        });
        if (found.length >= 2) {
          links = found;
          break;
        }
      }

      const seen = new Set();
      const chapters = [];
      for (const a of links) {
        const href = resolveUrl(a.getAttribute('href'), inputUrl);
        if (!href || seen.has(href)) continue;
        seen.add(href);
        const text = cleanText(a.textContent) || `Chapter ${chapters.length + 1}`;
        chapters.push({
          title: text.slice(0, 200),
          url: href,
          included: true,
          status: 'idle',
        });
      }

      // If chapter numbers appear descending (e.g. Ch 100 before Ch 1), reverse them
      if (chapters.length >= 2) {
        const firstNum = extractFirstNumber(chapters[0].title);
        const lastNum = extractFirstNumber(chapters[chapters.length - 1].title);
        if (firstNum !== null && lastNum !== null && firstNum > lastNum) {
          chapters.reverse();
        }
      }

      return {
        parserName: this.name,
        seriesUrl: inputUrl,
        title,
        author,
        synopsis,
        coverUrl,
        contentType: 'auto',
        tags: [],
        filename: sanitizeFilename(title),
        chapters,
      };
    },

    async fetchChapterImages(chapterUrl, signal) {
      const html = await fetchHtml(chapterUrl, signal);
      const doc = parseHtml(html, chapterUrl);

      const readerSelectors = [
        '.reading-content img',
        '#readerarea img',
        '.container-chapter-reader img',
        '.page-break img',
        '#chapter-reader img',
        '.chapter-content img',
        'main img',
        'article img',
        'img',
      ];

      for (const sel of readerSelectors) {
        const imgs = Array.from(doc.querySelectorAll(sel));
        const seen = new Set();
        const urls = [];
        for (const img of imgs) {
          const src = extractImgSrc(img, chapterUrl);
          if (!src || seen.has(src)) continue;
          if (!isLikelyPageImage(src, img)) continue;
          seen.add(src);
          urls.push(src);
        }
        if (urls.length >= 2) return urls;
      }

      throw new Error(`No chapter images found on ${chapterUrl}`);
    },
  };

  function extractFirstNumber(str) {
    const m = String(str || '').match(/(\d+(?:\.\d+)?)/);
    return m ? Number(m[1]) : null;
  }

  function getParserForUrl(url) {
    if (WeebCentralParser.matches(url)) return WeebCentralParser;
    return GenericMangaParser;
  }

  window.ReadMeParsers = {
    WeebCentralParser,
    GenericMangaParser,
    getParserForUrl,
    sanitizeFilename,
  };
})();
