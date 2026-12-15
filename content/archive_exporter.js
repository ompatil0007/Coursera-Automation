(function () {
  'use strict';

  window.CQS = window.CQS || {};

  if (window.CQS.archiveExporter && typeof window.CQS.archiveExporter.cleanup === 'function') {
    try {
      window.CQS.archiveExporter.cleanup();
    } catch {
      // Ignore cleanup errors from prior injection
    }
  }

  const pendingObjectUrls = new Set();
  const activeTimers = new Set();

  const TRACKING_EXACT_PARAMS = new Set([
    'fbclid',
    'gclid',
    'mc_cid',
    'mc_eid',
    'ref',
    'source'
  ]);

  const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function computeCrc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function toDosTimeDate(inputDate) {
    const d = inputDate instanceof Date && !Number.isNaN(inputDate.getTime())
      ? inputDate
      : new Date();
    const year = Math.max(1980, d.getFullYear());
    const dosTime =
      ((d.getHours() & 0x1F) << 11) |
      ((d.getMinutes() & 0x3F) << 5) |
      ((Math.floor(d.getSeconds() / 2)) & 0x1F);
    const dosDate =
      (((year - 1980) & 0x7F) << 9) |
      (((d.getMonth() + 1) & 0x0F) << 5) |
      (d.getDate() & 0x1F);
    return { dosTime, dosDate };
  }

  function encodeEntryBytes(content, encoder) {
    if (content instanceof Uint8Array) return content;
    if (content instanceof ArrayBuffer) return new Uint8Array(content);
    if (ArrayBuffer.isView(content)) {
      return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
    }
    return encoder.encode(typeof content === 'string' ? content : JSON.stringify(content || '', null, 2));
  }

  function buildZipBlob(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const encoder = new TextEncoder();

    const localChunks = [];
    const centralChunks = [];
    let localOffset = 0;
    let entryCount = 0;

    for (const rawEntry of list) {
      if (!rawEntry || !rawEntry.name) continue;
      const safeName = String(rawEntry.name).replace(/^\/+/, '');
      if (!safeName) continue;

      const nameBytes = encoder.encode(safeName);
      const dataBytes = encodeEntryBytes(rawEntry.content === undefined ? '' : rawEntry.content, encoder);
      const crc = computeCrc32(dataBytes);
      const { dosTime, dosDate } = toDosTimeDate(rawEntry.mtime);

      // Local File Header (30 bytes + filename)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true); // Local file header signature
      lv.setUint16(4, 20, true);         // Version needed to extract (2.0)
      lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
      lv.setUint16(8, 0, true);          // Compression method: 0 (STORE)
      lv.setUint16(10, dosTime, true);   // Last mod file time
      lv.setUint16(12, dosDate, true);   // Last mod file date
      lv.setUint32(14, crc, true);       // CRC-32
      lv.setUint32(18, dataBytes.length, true); // Compressed size
      lv.setUint32(22, dataBytes.length, true); // Uncompressed size
      lv.setUint16(26, nameBytes.length, true); // File name length
      lv.setUint16(28, 0, true);         // Extra field length
      localHeader.set(nameBytes, 30);

      localChunks.push(localHeader, dataBytes);

      // Central Directory Header (46 bytes + filename)
      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(centralHeader.buffer);
      cv.setUint32(0, 0x02014b50, true); // Central file header signature
      cv.setUint16(4, 20, true);         // Version made by
      cv.setUint16(6, 20, true);         // Version needed to extract
      cv.setUint16(8, 0x0800, true);     // UTF-8 filename flag
      cv.setUint16(10, 0, true);         // Compression method: 0 (STORE)
      cv.setUint16(12, dosTime, true);   // Last mod file time
      cv.setUint16(14, dosDate, true);   // Last mod file date
      cv.setUint32(16, crc, true);       // CRC-32
      cv.setUint32(20, dataBytes.length, true); // Compressed size
      cv.setUint32(24, dataBytes.length, true); // Uncompressed size
      cv.setUint16(28, nameBytes.length, true); // File name length
      cv.setUint16(30, 0, true);         // Extra field length
      cv.setUint16(32, 0, true);         // File comment length
      cv.setUint16(34, 0, true);         // Disk number start
      cv.setUint16(36, 0, true);         // Internal file attributes
      cv.setUint32(38, 0, true);         // External file attributes
      cv.setUint32(42, localOffset, true); // Relative offset of local header
      centralHeader.set(nameBytes, 46);

      centralChunks.push(centralHeader);
      localOffset += localHeader.length + dataBytes.length;
      entryCount++;
    }

    const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);

    // End of Central Directory Record (22 bytes)
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);   // EOCD signature
    ev.setUint16(4, 0, true);            // Number of this disk
    ev.setUint16(6, 0, true);            // Disk where central directory starts
    ev.setUint16(8, entryCount, true);   // Number of central directory records on this disk
    ev.setUint16(10, entryCount, true);  // Total number of central directory records
    ev.setUint32(12, centralSize, true); // Size of central directory
    ev.setUint32(16, localOffset, true); // Offset of start of central directory
    ev.setUint16(20, 0, true);           // Comment length

    const allParts = [...localChunks, ...centralChunks, eocd];
    if (typeof Blob === 'function') {
      return new Blob(allParts, { type: 'application/zip' });
    }
    const totalLength = allParts.reduce((sum, part) => sum + part.length, 0);
    const merged = new Uint8Array(totalLength);
    let pos = 0;
    for (const part of allParts) {
      merged.set(part, pos);
      pos += part.length;
    }
    return {
      size: merged.byteLength,
      type: 'application/zip',
      bytes: merged
    };
  }

  function normalizeText(str) {
    if (window.CQS.dom && typeof window.CQS.dom.normalizeWhitespace === 'function') {
      return window.CQS.dom.normalizeWhitespace(str);
    }
    return typeof str === 'string' ? str.replace(/\s+/g, ' ').trim() : '';
  }

  function cleanElText(el) {
    if (!el) return '';
    if (window.CQS.dom && typeof window.CQS.dom.cleanText === 'function') {
      return window.CQS.dom.cleanText(el);
    }
    return normalizeText(el.innerText || el.textContent || '');
  }

  function cleanShareUrl(rawUrl) {
    if (window.CQS.peerAgent && typeof window.CQS.peerAgent.getCleanUrl === 'function') {
      return window.CQS.peerAgent.getCleanUrl(rawUrl);
    }
    const source = rawUrl || (typeof location !== 'undefined' ? location.href : '');
    if (!source || typeof source !== 'string') return '';
    try {
      const parsed = new URL(source);
      if (parsed.protocol === 'http:') parsed.protocol = 'https:';
      const toDelete = [];
      for (const key of parsed.searchParams.keys()) {
        const lower = key.toLowerCase();
        if (lower.startsWith('utm_') || lower.startsWith('trk') || TRACKING_EXACT_PARAMS.has(lower)) {
          toDelete.push(key);
        }
      }
      for (const key of toDelete) parsed.searchParams.delete(key);
      return parsed.toString();
    } catch {
      return '';
    }
  }

  function detectSimpleItemType(url) {
    if (/\/lecture\//i.test(url)) return 'lecture';
    if (/\/supplement\//i.test(url)) return 'reading';
    if (/\/dialogue\//i.test(url)) return 'coach_dialogue';
    if (/\/discussionPrompt\//i.test(url)) return 'discussion';
    if (/\/peer\//i.test(url)) return 'peer_assignment';
    if (/\/programming\//i.test(url)) return 'programming';
    if (/\/(exam|quiz|assignment|practice)\//i.test(url)) return 'quiz_or_assignment';
    if (/\/ungradedWidget\//i.test(url)) return 'ungraded_plugin';
    return 'course_item';
  }

  function collectOutlineMarkdown(doc) {
    if (!doc) return '# Course Outline\n\nNo outline rendered on the current page.\n';
    const outlineRoots = Array.from(
      doc.querySelectorAll(
        'nav[aria-label*="outline" i], nav[aria-label*="syllabus" i], [data-testid*="outline" i], [data-testid*="syllabus" i], aside nav, [role="navigation"]'
      )
    );

    const lines = [];
    const seen = new Set();

    for (const root of outlineRoots) {
      const items = Array.from(root.querySelectorAll('h2, h3, h4, a, button, li'));
      for (const item of items) {
        const txt = cleanElText(item);
        if (!txt || txt.length < 2 || seen.has(txt)) continue;
        seen.add(txt);
        const tag = (item.tagName || '').toUpperCase();
        if (tag === 'H2' || tag === 'H3' || tag === 'H4') {
          lines.push(`\n## ${txt}`);
        } else {
          lines.push(`- ${txt}`);
        }
      }
    }

    if (lines.length === 0) {
      return '# Course Outline\n\nNo visible course outline navigation found on this view.\n';
    }
    return `# Course Outline\n${lines.join('\n')}\n`;
  }

  function collectCurrentItemMarkdown(doc) {
    if (!doc) return '# Current Item Notes\n\nNo document available.\n';
    const main = doc.querySelector('main') || doc.querySelector('[role="main"]') || doc.body;
    if (!main) return '# Current Item Notes\n\nNo main content found.\n';

    const lines = [];
    const seen = new Set();

    const contentNodes = Array.from(
      main.querySelectorAll('h1, h2, h3, p, li, pre, code')
    ).filter((el) => !el.closest('nav, aside, [role="navigation"]'));

    for (const node of contentNodes) {
      const txt = cleanElText(node);
      if (!txt || seen.has(txt)) continue;
      seen.add(txt);
      const tag = (node.tagName || '').toUpperCase();
      if (tag === 'H1') {
        lines.push(`# ${txt}\n`);
      } else if (tag === 'H2') {
        lines.push(`\n## ${txt}`);
      } else if (tag === 'H3') {
        lines.push(`\n### ${txt}`);
      } else if (tag === 'LI') {
        lines.push(`- ${txt}`);
      } else if (tag === 'PRE') {
        lines.push(`\n\`\`\`\n${txt}\n\`\`\`\n`);
      } else {
        lines.push(`\n${txt}`);
      }
    }

    // Collect rendered transcript cues if available
    const transcriptNodes = Array.from(
      main.querySelectorAll(
        '[data-testid*="transcript" i] p, [data-testid*="transcript" i] span, .rc-Transcript p, .rc-Transcript .rc-Phrase, [class*="transcript" i] [role="button"]'
      )
    );
    const transcriptLines = [];
    const seenTranscript = new Set();
    for (const node of transcriptNodes) {
      const txt = cleanElText(node);
      if (txt && !seenTranscript.has(txt)) {
        seenTranscript.add(txt);
        transcriptLines.push(txt);
      }
    }
    if (transcriptLines.length > 0) {
      lines.push('\n## Transcript');
      lines.push(transcriptLines.join('\n'));
    }

    if (lines.length === 0) {
      return '# Current Item Notes\n\nNo readable text content found on this page.\n';
    }
    return `${lines.join('\n')}\n`;
  }

  function collectResourceLinksMarkdown(doc) {
    if (!doc) return '# Resources & Links\n\nNo links found.\n';
    const main = doc.querySelector('main') || doc.querySelector('[role="main"]') || doc.body;
    if (!main) return '# Resources & Links\n\nNo links found.\n';

    const anchors = Array.from(main.querySelectorAll('a[href]')).filter(
      (a) => !a.closest('nav, aside, [role="navigation"]')
    );
    const seenUrls = new Set();
    const lines = [];

    for (const a of anchors) {
      const rawHref = a.getAttribute('href') || a.href || '';
      if (!rawHref || rawHref.startsWith('#') || /^javascript:/i.test(rawHref)) continue;
      let resolvedHref = rawHref;
      if (rawHref.startsWith('/') && typeof location !== 'undefined' && location.origin) {
        resolvedHref = `${location.origin}${rawHref}`;
      }
      const cleanHref = cleanShareUrl(resolvedHref) || resolvedHref;
      if (seenUrls.has(cleanHref)) continue;
      seenUrls.add(cleanHref);
      const label = cleanElText(a) || cleanHref;
      lines.push(`- [${label}](${cleanHref})`);
    }

    if (lines.length === 0) {
      return '# Resources & Links\n\nNo study resource links found in main content.\n';
    }
    return `# Resources & Links\n\n${lines.join('\n')}\n`;
  }

  function collectCourseArtifacts() {
    const doc = typeof document !== 'undefined' ? document : null;
    const rawUrl = typeof location !== 'undefined' ? location.href || '' : '';
    const cleanUrl = cleanShareUrl(rawUrl);
    const title = doc && doc.title ? normalizeText(doc.title) : 'Coursera Course Item';
    const itemType = detectSimpleItemType(cleanUrl || rawUrl);

    const metadata = {
      url: cleanUrl,
      title,
      itemType,
      exportedAt: new Date().toISOString()
    };

    return [
      { name: '00_metadata.json', content: JSON.stringify(metadata, null, 2) },
      { name: '01_course_outline.md', content: collectOutlineMarkdown(doc) },
      { name: '02_current_item_notes.md', content: collectCurrentItemMarkdown(doc) },
      { name: '03_resources_links.md', content: collectResourceLinksMarkdown(doc) }
    ];
  }

  function buildArchiveFilename(metadata) {
    const url = (metadata && metadata.url) || '';
    const match = url.match(/\/learn\/([^/?#]+)/i);
    const rawSlug = (match && match[1]) || (metadata && metadata.title) || 'course';
    const slug = rawSlug
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'course';
    const datePart = new Date().toISOString().slice(0, 10);
    return `coursera-archive-${slug}-${datePart}.zip`;
  }

  function exportArchiveVault(options = {}) {
    const entries = Array.isArray(options.entries) && options.entries.length > 0
      ? options.entries
      : collectCourseArtifacts();

    let metadata = null;
    const metaEntry = entries.find((e) => e && e.name === '00_metadata.json');
    if (metaEntry && typeof metaEntry.content === 'string') {
      try {
        metadata = JSON.parse(metaEntry.content);
      } catch {
        metadata = null;
      }
    }

    const filename = options.filename || buildArchiveFilename(metadata);
    const blob = buildZipBlob(entries);
    const byteLength = blob && typeof blob.size === 'number' ? blob.size : 0;

    if (
      options.dryRun ||
      typeof document === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      return {
        ok: true,
        filename,
        fileCount: entries.length,
        byteLength
      };
    }

    const objectUrl = URL.createObjectURL(blob);
    pendingObjectUrls.add(objectUrl);

    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.style.display = 'none';
    const parent = document.body || document.documentElement;
    if (parent && typeof parent.appendChild === 'function') {
      parent.appendChild(anchor);
    }
    if (typeof anchor.click === 'function') {
      anchor.click();
    }
    if (anchor.parentNode && typeof anchor.parentNode.removeChild === 'function') {
      anchor.parentNode.removeChild(anchor);
    }

    const timerId = setTimeout(() => {
      activeTimers.delete(timerId);
      if (pendingObjectUrls.has(objectUrl)) {
        pendingObjectUrls.delete(objectUrl);
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Ignore revoke errors
        }
      }
    }, 10000);
    activeTimers.add(timerId);

    return {
      ok: true,
      filename,
      fileCount: entries.length,
      byteLength
    };
  }

  function cleanup() {
    for (const id of activeTimers) {
      clearTimeout(id);
    }
    activeTimers.clear();
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      for (const url of pendingObjectUrls) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke errors
        }
      }
    }
    pendingObjectUrls.clear();
  }

  window.CQS.archiveExporter = {
    buildZipBlob,
    collectCourseArtifacts,
    exportArchiveVault,
    cleanup
  };
})();
