// Site parsers for ReadMe Web Scraper:
// 1. WeebCentralParser (dedicated HTMX-aware manga/manhwa image parser)
// 2. GenericWebNovelParser (text/web-novel parser for Fenrir Realm, Royal Road, NovelBin, etc. -> EPUB)
// 3. GenericMangaParser (heuristic fallback for other manga/manhwa image sites -> CBZ/PNGs)

(() => {
  const KNOWN_NOVEL_DOMAINS = [
    'fenrirealm.com',
    'royalroad.com',
    'novelbin.',
    'novelfull.',
    'readnovelfull.',
    'freewebnovel.',
    'lightnovelworld.',
    'lightnovelpub.',
    'lightnovelcave.',
    'wuxiaworld.',
    'scribblehub.com',
    'webnovel.com',
    'novelfire.',
    'ranobes.',
    'novelupdates.',
    'archiveofourown.org',
    'fanfiction.net',
    'wattpad.com',
    'chrysanthemumgarden.com',
    'novelhi.com',
    'boxnovel.com',
    'allnovelbook.com',
  ];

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
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function sanitizeFilename(name) {
    return (
      String(name || 'series')
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
        .replace(/\s+/g, '_')
        .slice(0, 80) || 'series'
    );
  }

  function extractFirstNumber(str) {
    const m = String(str || '').match(/(\d+(?:\.\d+)?)/);
    return m ? Number(m[1]) : null;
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
      if (
        !trimmed ||
        trimmed.startsWith('data:') ||
        trimmed.includes('loading.gif') ||
        trimmed.includes('blank.')
      ) {
        continue;
      }
      const resolved = resolveUrl(trimmed, baseUrl);
      if (resolved) return resolved;
    }
    return '';
  }

  function isKnownNovelDomain(url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      return KNOWN_NOVEL_DOMAINS.some((d) => host.includes(d));
    } catch {
      return false;
    }
  }

  // =========================================================================
  // 1. WeebCentral Parser (weebcentral.com — Images)
  // =========================================================================
  const WeebCentralParser = {
    name: 'WeebCentralParser',
    mediaType: 'images',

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

      const title =
        cleanText(doc.querySelector('main h1, section h1, h1')?.textContent) ||
        cleanText(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')).replace(
          /\s*\|\s*Weeb Central.*$/i,
          ''
        ) ||
        'Untitled Series';

      const authorLinks = Array.from(doc.querySelectorAll('a[href*="author="], a[href*="/authors/"]'))
        .map((a) => cleanText(a.textContent))
        .filter(Boolean);
      const author =
        authorLinks.length > 0 ? Array.from(new Set(authorLinks)).join(', ') : 'Unknown Author';

      const coverEl =
        doc.querySelector('section picture img, main picture img, img[alt*="cover" i]') ||
        doc.querySelector('meta[property="og:image"]');
      const coverUrl = coverEl
        ? resolveUrl(coverEl.getAttribute('src') || coverEl.getAttribute('content'), seriesUrl)
        : '';

      const synopsis =
        cleanText(
          doc
            .querySelector('meta[property="og:description"], meta[name="description"]')
            ?.getAttribute('content')
        ) || '';

      const tagEls = Array.from(
        doc.querySelectorAll('a[href*="included_tag="], a[href*="included_type="]')
      );
      const tags = Array.from(
        new Set(tagEls.map((a) => cleanText(a.textContent)).filter((t) => t && t.length < 40))
      );

      const typeLinks = Array.from(doc.querySelectorAll('a[href*="included_type="]')).map((a) =>
        cleanText(a.textContent).toLowerCase()
      );
      const contentType = typeLinks.some(
        (t) =>
          t.includes('manhwa') ||
          t.includes('manhua') ||
          t.includes('webtoon') ||
          t.includes('oel')
      )
        ? 'webtoon'
        : 'manga';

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
        if (!/\/chapters\/[A-Za-z0-9_-]+/.test(new URL(href).pathname)) continue;
        seen.add(href);

        const clone = a.cloneNode(true);
        clone.querySelectorAll('time, svg, .hidden').forEach((el) => el.remove());

        let chTitle = '';
        const spans = Array.from(clone.querySelectorAll('span'))
          .map((s) => cleanText(s.textContent))
          .filter((t) => t && !/^(last read|new|\d{4}-\d{2}-\d{2})$/i.test(t));

        if (spans.length > 0) {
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

      chapters.reverse();

      return {
        parserName: this.name,
        mediaType: 'images',
        seriesUrl,
        title,
        author,
        language: 'en',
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
  // 2. Generic Web Novel / Text Parser (Text -> EPUB)
  // =========================================================================
  const GenericWebNovelParser = {
    name: 'GenericWebNovelParser',
    mediaType: 'text',

    matches(url) {
      return isKnownNovelDomain(url);
    },

    async parseSeries(inputUrl, signal) {
      let seriesUrl = inputUrl;
      let html = await fetchHtml(seriesUrl, signal);
      let doc = parseHtml(html, seriesUrl);

      // Extract chapters from the current page first
      let chapters = extractNovelChapters(doc, seriesUrl);

      // If few/no chapters found on the current page, it may be a single chapter page (e.g. /series/slug/896)
      // Try navigating up to the parent series/novel page to get the full TOC
      if (chapters.length < 2) {
        const parentCandidate = findParentSeriesUrl(doc, seriesUrl);
        if (parentCandidate && parentCandidate !== seriesUrl) {
          try {
            const parentHtml = await fetchHtml(parentCandidate, signal);
            const parentDoc = parseHtml(parentHtml, parentCandidate);
            const parentChapters = extractNovelChapters(parentDoc, parentCandidate);
            if (parentChapters.length >= chapters.length && parentChapters.length > 0) {
              seriesUrl = parentCandidate;
              doc = parentDoc;
              chapters = parentChapters;
            }
          } catch {
            // Keep original page if parent fetch fails
          }
        }
      }

      // If still 0 chapters, treat the current page itself as a single chapter so user can pack any article/chapter
      if (chapters.length === 0) {
        const singleTitle =
          cleanText(doc.querySelector('h1')?.textContent) ||
          cleanText(doc.title) ||
          'Chapter 1';
        chapters = [
          {
            title: singleTitle,
            url: inputUrl,
            included: true,
            status: 'idle',
          },
        ];
      }

      const rawTitle =
        cleanText(doc.querySelector('.fic-title h1, .novel-title, .post-title h1, h1')?.textContent) ||
        cleanText(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')) ||
        cleanText(doc.title) ||
        'Untitled Web Novel';
      const title = rawTitle.replace(/\s*[-|–—]\s*(Fenrir Realm|Royal Road|NovelBin|NovelFull|WuxiaWorld|Scribble Hub).*$/i, '').trim() || rawTitle;

      const author =
        cleanText(
          doc.querySelector(
            '.fic-title h4 a, .author a, .author-content a, a[href*="author"], [itemprop="author"]'
          )?.textContent
        ) || 'Unknown Author';

      const coverEl =
        doc.querySelector(
          '.cover-art-container img, .summary_image img, .book img, .novel-cover img, img[alt*="cover" i], meta[property="og:image"]'
        );
      const coverUrl = coverEl
        ? resolveUrl(
            coverEl.getAttribute('data-src') ||
              coverEl.getAttribute('src') ||
              coverEl.getAttribute('content'),
            seriesUrl
          )
        : '';

      const synopsis =
        cleanText(
          doc.querySelector('.description, .summary__content, .synopsis, [itemprop="description"]')
            ?.textContent
        ) ||
        cleanText(
          doc
            .querySelector('meta[property="og:description"], meta[name="description"]')
            ?.getAttribute('content')
        ) ||
        '';

      const tagEls = Array.from(
        doc.querySelectorAll('.tags a, .genres-content a, a[href*="/genre"], a[href*="/tag"]')
      );
      const tags = Array.from(
        new Set(tagEls.map((a) => cleanText(a.textContent)).filter((t) => t && t.length < 36))
      ).slice(0, 12);

      const language =
        (doc.documentElement.getAttribute('lang') || 'en').split('-')[0].toLowerCase() || 'en';

      return {
        parserName: this.name,
        mediaType: 'text',
        seriesUrl,
        title,
        author,
        language,
        synopsis: synopsis.slice(0, 4000),
        coverUrl,
        contentType: 'webnovel',
        tags,
        filename: sanitizeFilename(title),
        chapters,
      };
    },

    async fetchChapterText(chapterUrl, signal) {
      const html = await fetchHtml(chapterUrl, signal);
      const doc = parseHtml(html, chapterUrl);

      // Remove obvious non-content elements globally before selecting content container
      doc
        .querySelectorAll(
          'script, style, noscript, iframe, svg, form, nav, footer, aside, .ads, .ad, .advertisement, .comments, #comments, .disqus_thread, .chapter-nav, .nav-links, .share-buttons, .social-share, [role="navigation"]'
        )
        .forEach((el) => el.remove());

      const contentSelectors = [
        '#chapter-content',
        '.chapter-content',
        '.chapter-inner',
        '#chr-content',
        '.chr-c',
        '.reading-content',
        '.text-left',
        '.novel-content',
        '.entry-content',
        '.post-content',
        '.chapter-body',
        '.chapter-text',
        '[itemprop="articleBody"]',
        'article',
        'main',
      ];

      let container = null;
      let bestScore = 0;

      for (const sel of contentSelectors) {
        const candidates = Array.from(doc.querySelectorAll(sel));
        for (const el of candidates) {
          const textLen = cleanText(el.textContent).length;
          const pCount = el.querySelectorAll('p').length;
          const score = textLen + pCount * 80;
          if (textLen >= 180 && score > bestScore) {
            bestScore = score;
            container = el;
          }
        }
        // Stop early if a specific chapter container already matched with substantial prose
        if (container && sel !== 'article' && sel !== 'main' && bestScore > 600) {
          break;
        }
      }

      if (!container) {
        container = doc.body;
      }

      // Extract clean paragraphs from container
      const paragraphs = extractParagraphsFromContainer(container);
      if (paragraphs.length === 0) {
        throw new Error(`No readable chapter text found on ${chapterUrl}`);
      }

      const heading = cleanText(
        container.querySelector('h1, h2, h3')?.textContent ||
          doc.querySelector('h1')?.textContent ||
          ''
      );

      return {
        heading,
        paragraphs,
        wordCount: paragraphs.join(' ').split(/\s+/).filter(Boolean).length,
      };
    },
  };

  function findParentSeriesUrl(doc, currentUrl) {
    try {
      const parsed = new URL(currentUrl);
      const segments = parsed.pathname.split('/').filter(Boolean);
      // e.g. /series/absolute-regression/896 -> /series/absolute-regression
      if (segments.length >= 3 && /^(series|novel|fiction|book|story|b|n)$/i.test(segments[0])) {
        return `${parsed.origin}/${segments[0]}/${segments[1]}`;
      }
      // Or look for a breadcrumb / TOC link in the page
      const tocLink = doc.querySelector(
        'a[href*="/series/"], a[href*="/novel/"], a[href*="/fiction/"], a[href*="/book/"], a[title*="Table of Contents" i]'
      );
      if (tocLink) {
        return resolveUrl(tocLink.getAttribute('href'), currentUrl);
      }
    } catch {
      // ignore
    }
    return '';
  }

  function extractNovelChapters(doc, baseUrl) {
    const containerSelectors = [
      'table#chapters tbody a[href]',
      '#chapters a[href]',
      '#chapter-list a[href]',
      '.chapter-list a[href]',
      '.list-chapter a[href]',
      '.wp-manga-chapter a[href]',
      '.listing-chapters_wrap a[href]',
      '.eplister a[href]',
      '.toc a[href]',
      'ul.main.version-chap a[href]',
      'a[href]',
    ];

    let links = [];
    for (const sel of containerSelectors) {
      const found = Array.from(doc.querySelectorAll(sel)).filter((a) => {
        const href = a.getAttribute('href') || '';
        const text = cleanText(a.textContent);
        if (!href || href.startsWith('#') || href.startsWith('javascript:') || !text) return false;
        if (sel === 'a[href]') {
          return (
            /\/(chapter|ch|episode|ep|c)[-_/\d]/i.test(href) ||
            /\/series\/[^/]+\/\d+/i.test(href) ||
            /\b(chapter|ch\.|episode|ep\.|prologue)\s*\d*/i.test(text)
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
      const href = resolveUrl(a.getAttribute('href'), baseUrl);
      if (!href || seen.has(href)) continue;
      seen.add(href);

      const clone = a.cloneNode(true);
      clone.querySelectorAll('time, svg, .date, .chapter-release-date').forEach((el) => el.remove());
      const title = cleanText(clone.textContent) || `Chapter ${chapters.length + 1}`;
      chapters.push({
        title: title.slice(0, 220),
        url: href,
        included: true,
        status: 'idle',
      });
    }

    // Reverse if chapters are listed newest-first
    if (chapters.length >= 2) {
      const firstNum = extractFirstNumber(chapters[0].title);
      const lastNum = extractFirstNumber(chapters[chapters.length - 1].title);
      if (firstNum !== null && lastNum !== null && firstNum > lastNum) {
        chapters.reverse();
      }
    }

    return chapters;
  }

  function extractParagraphsFromContainer(container) {
    const clone = container.cloneNode(true);
    clone
      .querySelectorAll(
        'script, style, noscript, iframe, button, input, select, nav, footer, .ads, .ad, [style*="display:none"], [style*="display: none"]'
      )
      .forEach((el) => el.remove());

    // Replace <br> with newlines inside block elements
    clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));

    const paragraphs = [];
    const blockEls = clone.querySelectorAll('p, blockquote, li, pre');

    if (blockEls.length >= 3) {
      for (const el of blockEls) {
        if (el.querySelector('p, blockquote, li')) continue;
        const text = cleanText(el.textContent);
        if (!text) continue;
        if (/^(previous chapter|next chapter|table of contents|prev|next)$/i.test(text)) continue;
        paragraphs.push(text);
      }
    }

    // Fallback: split innerText/textContent by blank lines if site uses <div> or plain text + <br>
    if (paragraphs.length < 2) {
      const raw = String(clone.textContent || '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n');
      const lines = raw
        .split(/\n+/)
        .map((l) => cleanText(l))
        .filter((l) => l.length > 0 && !/^(previous chapter|next chapter|table of contents)$/i.test(l));
      if (lines.length > paragraphs.length) {
        return lines;
      }
    }

    return paragraphs;
  }

  // =========================================================================
  // 3. Generic Manga / Manhwa Fallback Parser (Images -> CBZ / PNGs)
  // =========================================================================
  const GenericMangaParser = {
    name: 'GenericMangaParser',
    mediaType: 'images',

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

      const coverEl = doc.querySelector(
        '.summary_image img, .thumb img, meta[property="og:image"]'
      );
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
          doc
            .querySelector('meta[property="og:description"], meta[name="description"]')
            ?.getAttribute('content')
        ) || '';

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

      if (chapters.length >= 2) {
        const firstNum = extractFirstNumber(chapters[0].title);
        const lastNum = extractFirstNumber(chapters[chapters.length - 1].title);
        if (firstNum !== null && lastNum !== null && firstNum > lastNum) {
          chapters.reverse();
        }
      }

      return {
        parserName: this.name,
        mediaType: 'images',
        seriesUrl: inputUrl,
        title,
        author,
        language: 'en',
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

  /**
   * Resolves the best parser for a URL, honoring explicit format override when chosen by the user.
   * preferredFormat: 'auto' | 'manga' | 'webtoon' | 'webnovel' | 'ebook'
   */
  function getParserForUrl(url, preferredFormat = 'auto') {
    if (preferredFormat === 'webnovel' || preferredFormat === 'ebook') {
      return GenericWebNovelParser;
    }
    if (WeebCentralParser.matches(url)) {
      return WeebCentralParser;
    }
    if (preferredFormat === 'auto' && GenericWebNovelParser.matches(url)) {
      return GenericWebNovelParser;
    }
    return GenericMangaParser;
  }

  window.ReadMeParsers = {
    WeebCentralParser,
    GenericWebNovelParser,
    GenericMangaParser,
    getParserForUrl,
    sanitizeFilename,
  };
})();
