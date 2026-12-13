const DEFAULT_CHILD_SIZE = 380;
const DEFAULT_CHILD_OVERLAP = 80;
const DEFAULT_PARENT_SIZE = 1100;
const DEFAULT_PARENT_OVERLAP = 150;

const HEADING_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "your", "about",
  "are", "was", "were", "have", "has", "will", "can", "not", "but", "all", "any"
]);

function normalizeOptions(chunkSizeOrOpts, overlapArg) {
  let chunkSize = DEFAULT_CHILD_SIZE;
  let overlap = DEFAULT_CHILD_OVERLAP;

  if (chunkSizeOrOpts && typeof chunkSizeOrOpts === "object") {
    if (typeof chunkSizeOrOpts.chunkSize === "number") {
      chunkSize = chunkSizeOrOpts.chunkSize;
    }
    if (typeof chunkSizeOrOpts.overlap === "number") {
      overlap = chunkSizeOrOpts.overlap;
    }
  } else {
    if (typeof chunkSizeOrOpts === "number") {
      chunkSize = chunkSizeOrOpts;
    }
    if (typeof overlapArg === "number") {
      overlap = overlapArg;
    }
  }

  chunkSize = Math.max(50, Math.floor(chunkSize));
  overlap = Math.max(0, Math.floor(overlap));

  // Guard against overlap >= chunkSize which would cause an infinite loop
  if (overlap >= chunkSize) {
    overlap = Math.floor(chunkSize / 4);
  }

  return { chunkSize, overlap };
}

function splitLongSegment(segment, chunkSize, overlap) {
  const results = [];
  let start = 0;

  while (start < segment.length) {
    let end = Math.min(start + chunkSize, segment.length);

    if (end < segment.length) {
      const lastSpace = segment.lastIndexOf(" ", end);
      if (lastSpace > start + Math.floor(chunkSize * 0.5)) {
        end = lastSpace;
      }
    }

    const piece = segment.slice(start, end).trim();
    if (piece.length > 0) {
      results.push(piece);
    }

    if (end >= segment.length) {
      break;
    }

    const nextStart = Math.max(start + 1, end - overlap);
    if (nextStart > start + 1 && segment[nextStart - 1] !== " ") {
      const nextSpace = segment.indexOf(" ", nextStart);
      if (nextSpace !== -1 && nextSpace < end) {
        start = nextSpace + 1;
        continue;
      }
    }
    start = nextStart;
  }

  return results;
}

function detectHeading(paragraph) {
  const firstLine = (paragraph || "").split("\n")[0].trim();
  if (!firstLine || firstLine.length > 90) return null;

  // Markdown heading (# Title)
  const mdMatch = firstLine.match(/^#{1,4}\s+(.+)$/);
  if (mdMatch) return mdMatch[1].trim();

  // Numbered or ALL-CAPS short section heading (e.g., "1. Architecture" or "EXPERIENCE")
  if (
    /^(\d+(\.\d+)*\.?\s+)?[A-Z][A-Za-z0-9\s,&/-]{2,60}$/.test(firstLine) &&
    !firstLine.endsWith(".") &&
    paragraph.split("\n").length === 1
  ) {
    return firstLine;
  }

  return null;
}

function extractTopKeywords(text, limit = 6) {
  const words = (text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !HEADING_STOP_WORDS.has(w));

  const counts = new Map();
  for (const w of words) {
    counts.set(w, (counts.get(w) || 0) + 1);
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([word]) => word);
}

function splitIntoAtomicUnits(text, chunkSize, overlap) {
  const normalized = (text || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const units = [];

  for (const para of paragraphs) {
    if (para.length <= chunkSize) {
      units.push(para);
      continue;
    }

    const sentences = para
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const sentence of sentences) {
      if (sentence.length <= chunkSize) {
        units.push(sentence);
      } else {
        units.push(...splitLongSegment(sentence, chunkSize, overlap));
      }
    }
  }

  return units;
}

function getOverlapSuffix(text, overlap) {
  if (overlap <= 0 || !text) return "";
  if (text.length <= overlap) return text;

  const sliceStart = text.length - overlap;
  const nextSpace = text.indexOf(" ", sliceStart);
  if (nextSpace !== -1 && nextSpace < text.length - 1) {
    return text.slice(nextSpace + 1).trim();
  }
  return text.slice(sliceStart).trim();
}

function splitIntoChunks(text, chunkSizeOrOpts = DEFAULT_CHILD_SIZE, overlapArg = DEFAULT_CHILD_OVERLAP) {
  const { chunkSize, overlap } = normalizeOptions(chunkSizeOrOpts, overlapArg);
  const units = splitIntoAtomicUnits(text, chunkSize, overlap);

  if (units.length === 0) return [];

  const chunks = [];
  let current = "";

  for (const unit of units) {
    const separator = current ? "\n\n" : "";
    if (!current) {
      current = unit;
    } else if (current.length + separator.length + unit.length <= chunkSize) {
      current = `${current}${separator}${unit}`;
    } else {
      chunks.push(current.trim());
      const overlapText = getOverlapSuffix(current, overlap);
      if (overlapText && overlapText.length + 1 + unit.length <= chunkSize) {
        current = `${overlapText} ${unit}`;
      } else {
        current = unit;
      }
    }
  }

  if (current.trim().length > 0) {
    chunks.push(current.trim());
  }

  return chunks;
}

/**
 * Advanced RAG: Small-to-Big (Parent-Child) Chunking + Metadata Enrichment
 * Indexes precise child chunks for high-accuracy retrieval while attaching
 * larger parent context + detected section heading + keywords for generation.
 */
function buildHierarchicalChunks(pages, options = {}) {
  const childSize = options.childSize || options.chunkSize || DEFAULT_CHILD_SIZE;
  const childOverlap = options.childOverlap || options.overlap || DEFAULT_CHILD_OVERLAP;
  const parentSize = Math.max(childSize * 2, options.parentSize || DEFAULT_PARENT_SIZE);
  const parentOverlap = options.parentOverlap || DEFAULT_PARENT_OVERLAP;

  const results = [];
  let activeSection = null;
  let parentCounter = 0;

  for (const entry of pages) {
    const pageNum = typeof entry.page === "number" ? entry.page : null;
    const rawText = (entry.text || "").replace(/\r\n/g, "\n").trim();
    if (!rawText) continue;

    // Split page into larger parent blocks first
    const parentBlocks = splitIntoChunks(rawText, {
      chunkSize: parentSize,
      overlap: parentOverlap
    });

    for (const parentText of parentBlocks) {
      const parentId = `p-${parentCounter++}`;
      const paragraphs = parentText.split(/\n{2,}/);
      for (const p of paragraphs) {
        const heading = detectHeading(p);
        if (heading) {
          activeSection = heading;
          break;
        }
      }

      // Split each parent block into smaller, precise child chunks
      const childTexts = splitIntoChunks(parentText, {
        chunkSize: childSize,
        overlap: childOverlap
      });

      for (const content of childTexts) {
        const childHeading = detectHeading(content);
        if (childHeading) {
          activeSection = childHeading;
        }

        results.push({
          content,
          parentId,
          parentContent: parentText,
          page: pageNum,
          metadata: {
            section: activeSection,
            keywords: extractTopKeywords(content),
            wordCount: content.split(/\s+/).filter(Boolean).length
          }
        });
      }
    }
  }

  return results;
}

function splitPagesIntoChunks(pages, options = {}) {
  return buildHierarchicalChunks(pages, options);
}

module.exports = {
  splitIntoChunks,
  splitPagesIntoChunks,
  buildHierarchicalChunks,
  detectHeading,
  extractTopKeywords
};
