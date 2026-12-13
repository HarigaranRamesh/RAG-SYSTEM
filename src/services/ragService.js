const crypto = require("crypto");
const { loadStoredDocuments, saveStoredDocuments } = require("./storageService");
const { cosineSimilarity, generateQueryEmbedding } = require("./embeddingService");
const { expandQueryVariants, rerankWithLlm } = require("./llmService");

// In-memory store backed by disk persistence
const documents = new Map();

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from",
  "has", "he", "in", "is", "it", "its", "of", "on", "that", "the",
  "to", "was", "were", "will", "with", "what", "when", "where", "who",
  "why", "how", "can", "could", "would", "should", "do", "does", "did",
  "this", "these", "those", "i", "you", "we", "they", "me", "my", "your",
  "about", "into", "or", "if", "then", "than", "so", "but", "not", "no",
  "tell", "explain", "please", "give", "show"
]);

const GREETING_PATTERN =
  /^(hi+|hey+|hello+|hola|yo|sup|good\s+(morning|afternoon|evening)|how\s+are\s+you(\s+doing)?|what'?s\s+up|thanks|thank\s+you|thx|ok|okay|cool|nice|bye|goodbye)[\s!?.]*$/i;

const OVERVIEW_QUERY_PATTERN =
  /\b(summar(y|ize|ise)|overview|key\s+(takeaways|points|topics|concepts)|main\s+(topics|ideas|points)|what\s+is\s+(this|the)\s+(doc|document|file|pdf)\s+about|conclusions?|recommendations?|highlights?)\b/i;

const RRF_K = 60;
const MIN_SEMANTIC_THRESHOLD = 0.25;
const MAX_COMPRESSED_CONTEXT_CHARS = 4500;

function isSmallTalk(query) {
  return GREETING_PATTERN.test((query || "").trim());
}

function isOverviewQuery(query) {
  return OVERVIEW_QUERY_PATTERN.test((query || "").trim());
}

function tokenize(text) {
  return (text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));
}

function hydrateFromDisk() {
  documents.clear();
  const stored = loadStoredDocuments();
  for (const doc of stored) {
    if (!doc || !doc.id || !Array.isArray(doc.chunks)) continue;
    documents.set(doc.id, {
      ...doc,
      chunks: doc.chunks.map((chunk, index) => ({
        index: typeof chunk.index === "number" ? chunk.index : index,
        content: chunk.content || "",
        parentId: chunk.parentId || `p-${index}`,
        parentContent: chunk.parentContent || chunk.content || "",
        page: typeof chunk.page === "number" ? chunk.page : null,
        metadata: chunk.metadata || { section: null, keywords: [], wordCount: 0 },
        tokens: Array.isArray(chunk.tokens) ? chunk.tokens : tokenize(chunk.content || ""),
        embedding: Array.isArray(chunk.embedding) ? chunk.embedding : null
      }))
    });
  }
}

function persistToDisk() {
  saveStoredDocuments(Array.from(documents.values()));
}

hydrateFromDisk();

function buildSmallTalkReply(query) {
  const lower = (query || "").trim().toLowerCase();
  const docs = listDocuments();

  if (/^(thanks|thank\s+you|thx)/.test(lower)) {
    return "You're welcome! Let me know if you have any other questions about your documents.";
  }

  if (/^(bye|goodbye)/.test(lower)) {
    return "Goodbye! Your uploaded documents are saved and will be ready when you return.";
  }

  if (docs.length === 0) {
    return "Hi! I'm **DocuMind**, your AI document assistant. Upload a PDF, TXT, or Markdown file in the sidebar (or click the paperclip button below), and ask me anything about it.";
  }

  const docBullets = docs.map((d) => `- **${d.name}** (${d.totalChunks} chunks)`).join("\n");
  return [
    `Hi! I have **${docs.length}** ${docs.length === 1 ? "document" : "documents"} ready in your knowledge base:`,
    "",
    docBullets,
    "",
    "What would you like to know about them?"
  ].join("\n");
}

function addDocument({ name, size, text, chunks, embeddings = [] }) {
  const id = crypto.randomUUID();
  const normalizedChunks = chunks.map((item, index) => {
    const isObj = typeof item === "object" && item !== null;
    const content = isObj ? item.content : String(item || "");
    const page = isObj && typeof item.page === "number" ? item.page : null;
    const parentId = isObj && item.parentId ? item.parentId : `p-${index}`;
    const parentContent = isObj && item.parentContent ? item.parentContent : content;
    const metadata =
      isObj && item.metadata
        ? item.metadata
        : { section: null, keywords: [], wordCount: content.split(/\s+/).filter(Boolean).length };
    const embedding = Array.isArray(embeddings[index]) ? embeddings[index] : null;

    return {
      index,
      content,
      parentId,
      parentContent,
      page,
      metadata,
      tokens: tokenize(content),
      embedding
    };
  });

  const embeddedChunks = normalizedChunks.filter((c) => Array.isArray(c.embedding)).length;

  const doc = {
    id,
    name,
    size,
    totalCharacters: text.length,
    totalChunks: normalizedChunks.length,
    embeddedChunks,
    uploadedAt: new Date().toISOString(),
    chunks: normalizedChunks
  };

  documents.set(id, doc);
  persistToDisk();
  return summarizeDocument(doc);
}

function summarizeDocument(doc) {
  return {
    id: doc.id,
    name: doc.name,
    size: doc.size,
    totalCharacters: doc.totalCharacters,
    totalChunks: doc.totalChunks,
    embeddedChunks: doc.embeddedChunks || 0,
    uploadedAt: doc.uploadedAt
  };
}

function listDocuments() {
  return Array.from(documents.values())
    .map(summarizeDocument)
    .sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
}

function deleteDocument(id) {
  const removed = documents.delete(id);
  if (removed) {
    persistToDisk();
  }
  return removed;
}

function clearDocuments() {
  documents.clear();
  persistToDisk();
}

/**
 * Self-Querying: extract explicit metadata filters from natural-language queries
 * e.g. "on page 3", "pages 2-4", "in resume.pdf", "section pricing"
 */
function extractQueryFilters(query, targetDocs) {
  const q = (query || "").trim();
  const filters = {
    pages: null,
    docName: null,
    sectionHint: null
  };

  // Page range: "pages 2-4" or "pages 2 to 4"
  const rangeMatch = q.match(/\bpages?\s+(\d+)\s*(?:-|to)\s*(\d+)\b/i);
  if (rangeMatch) {
    const start = Number(rangeMatch[1]);
    const end = Number(rangeMatch[2]);
    if (start > 0 && end >= start && end - start <= 20) {
      filters.pages = [];
      for (let p = start; p <= end; p++) filters.pages.push(p);
    }
  } else {
    // Single page: "page 3" or "p. 3"
    const pageMatch = q.match(/\b(?:page|pg\.?|p\.)\s*(\d+)\b/i);
    if (pageMatch) {
      const p = Number(pageMatch[1]);
      if (p > 0) filters.pages = [p];
    }
  }

  // Document filename mention
  const qLower = q.toLowerCase();
  for (const doc of targetDocs) {
    const base = doc.name.toLowerCase();
    const stem = base.replace(/\.[^.]+$/, "");
    if (qLower.includes(base) || (stem.length >= 4 && qLower.includes(stem))) {
      filters.docName = doc.name;
      break;
    }
  }

  // Section mention: "section <name>" or "under <name> section"
  const sectionMatch =
    q.match(/\bsection\s+["']?([a-z0-9\s&-]{2,30})["']?/i) ||
    q.match(/\bunder\s+(?:the\s+)?["']?([a-z0-9\s&-]{2,25})["']?\s+section\b/i);
  if (sectionMatch) {
    filters.sectionHint = sectionMatch[1].trim().toLowerCase();
  }

  return filters;
}

function applyMetadataFilters(allChunks, filters) {
  if (!filters) return allChunks;
  return allChunks.filter(({ doc, chunk }) => {
    if (filters.docName && doc.name !== filters.docName) {
      return false;
    }
    if (Array.isArray(filters.pages) && filters.pages.length > 0) {
      if (typeof chunk.page !== "number" || !filters.pages.includes(chunk.page)) {
        return false;
      }
    }
    return true;
  });
}

function buildLocalSubQueries(query) {
  const variants = [query];
  // Split compound queries joined by "and" / "?" into sub-queries
  const parts = query
    .split(/\s+(?:and|versus|vs\.?)\s+|(?<=\?)\s+/i)
    .map((p) => p.trim())
    .filter((p) => p.length >= 8 && p !== query);

  for (const p of parts.slice(0, 2)) {
    variants.push(p);
  }
  return Array.from(new Set(variants));
}

function scoreLexicalChunks(query, allChunks) {
  const queryTokens = tokenize(query);
  const queryLower = (query || "").toLowerCase().trim();
  const totalChunks = allChunks.length || 1;

  const docFreq = new Map();
  let totalTokenCount = 0;

  for (const { chunk } of allChunks) {
    totalTokenCount += chunk.tokens.length;
    const uniqueTokens = new Set(chunk.tokens);
    for (const token of uniqueTokens) {
      docFreq.set(token, (docFreq.get(token) || 0) + 1);
    }
  }

  const avgDocLen = totalTokenCount / totalChunks || 1;
  const k1 = 1.2;
  const b = 0.75;

  return allChunks.map(({ doc, chunk, key }) => {
    let lexicalScore = 0;

    if (queryTokens.length > 0) {
      const freq = new Map();
      for (const t of chunk.tokens) {
        freq.set(t, (freq.get(t) || 0) + 1);
      }

      const docLen = chunk.tokens.length || 1;

      for (const qt of queryTokens) {
        const tf = freq.get(qt) || 0;
        if (tf > 0) {
          const df = docFreq.get(qt) || 0;
          const idf = Math.log(1 + (totalChunks - df + 0.5) / (df + 0.5));
          const bm25 = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (docLen / avgDocLen)));
          lexicalScore += bm25 * idf;
        } else if (qt.length >= 4) {
          for (const [token, count] of freq.entries()) {
            if (token.length >= 4 && (token.startsWith(qt) || qt.startsWith(token))) {
              lexicalScore += 0.35 * Math.min(count, 2);
              break;
            }
          }
        }
      }
    }

    if (queryLower.length >= 4 && chunk.content.toLowerCase().includes(queryLower)) {
      lexicalScore += 4;
    }

    return { key, doc, chunk, lexicalScore };
  });
}

/**
 * Reciprocal Rank Fusion (RRF) across multiple queries and lexical + semantic rankers
 */
async function runRrfRetrieval(queries, allChunks, { queryEmbedding = undefined } = {}) {
  const hasAnyEmbeddings = allChunks.some(
    ({ chunk }) => Array.isArray(chunk.embedding) && chunk.embedding.length > 0
  );

  const rrfMap = new Map();

  for (let qi = 0; qi < queries.length; qi++) {
    const q = queries[qi];

    // 1. Sparse BM25 ranking
    const lexResults = scoreLexicalChunks(q, allChunks)
      .filter((r) => r.lexicalScore > 0)
      .sort((a, b) => b.lexicalScore - a.lexicalScore);

    lexResults.forEach((item, rank) => {
      const entry = rrfMap.get(item.key) || {
        key: item.key,
        doc: item.doc,
        chunk: item.chunk,
        rrfScore: 0,
        bestLexical: 0,
        bestSemantic: 0
      };
      entry.rrfScore += 1 / (RRF_K + rank + 1);
      entry.bestLexical = Math.max(entry.bestLexical, item.lexicalScore);
      rrfMap.set(item.key, entry);
    });

    // 2. Dense semantic ranking
    if (hasAnyEmbeddings) {
      let activeEmbedding = null;
      if (qi === 0 && queryEmbedding !== undefined) {
        activeEmbedding = queryEmbedding;
      } else if (queryEmbedding === undefined) {
        activeEmbedding = await generateQueryEmbedding(q);
      }

      if (Array.isArray(activeEmbedding) && activeEmbedding.length > 0) {
        const semResults = allChunks
          .map(({ key, doc, chunk }) => {
            const sim =
              Array.isArray(chunk.embedding) && chunk.embedding.length === activeEmbedding.length
                ? Math.max(0, cosineSimilarity(activeEmbedding, chunk.embedding))
                : 0;
            return { key, doc, chunk, semanticScore: sim };
          })
          .filter((r) => r.semanticScore >= MIN_SEMANTIC_THRESHOLD)
          .sort((a, b) => b.semanticScore - a.semanticScore);

        semResults.forEach((item, rank) => {
          const entry = rrfMap.get(item.key) || {
            key: item.key,
            doc: item.doc,
            chunk: item.chunk,
            rrfScore: 0,
            bestLexical: 0,
            bestSemantic: 0
          };
          entry.rrfScore += 1.25 / (RRF_K + rank + 1);
          entry.bestSemantic = Math.max(entry.bestSemantic, item.semanticScore);
          rrfMap.set(item.key, entry);
        });
      }
    }
  }

  return Array.from(rrfMap.values()).sort((a, b) => b.rrfScore - a.rrfScore);
}

function jaccardSimilarity(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * Post-Retrieval: Deterministic Cross-Feature Reranker + MMR-style Diversity
 */
function rerankAndDiversify(query, candidates, { topK = 5, sectionHint = null } = {}) {
  const queryTokens = tokenize(query);
  const queryLower = (query || "").toLowerCase().trim();

  const rescored = candidates.map((item) => {
    const chunkTokens = new Set(item.chunk.tokens);
    let matchedCount = 0;
    for (const qt of queryTokens) {
      if (chunkTokens.has(qt)) matchedCount++;
    }
    const coverage = queryTokens.length > 0 ? matchedCount / queryTokens.length : 0;
    const exactPhraseBonus =
      queryLower.length >= 4 && item.chunk.content.toLowerCase().includes(queryLower) ? 0.25 : 0;

    const sectionText = (item.chunk.metadata?.section || "").toLowerCase();
    const sectionBonus =
      sectionHint && sectionText && sectionText.includes(sectionHint)
        ? 0.3
        : queryTokens.some((qt) => sectionText.includes(qt))
          ? 0.1
          : 0;

    const matchType =
      item.bestSemantic >= MIN_SEMANTIC_THRESHOLD && item.bestLexical > 0
        ? "hybrid"
        : item.bestSemantic >= MIN_SEMANTIC_THRESHOLD
          ? "semantic"
          : "lexical";

    const combinedScore =
      item.rrfScore * 20 +
      coverage * 0.45 +
      item.bestSemantic * 0.6 +
      exactPhraseBonus +
      sectionBonus;

    return {
      ...item,
      matchType,
      combinedScore
    };
  });

  rescored.sort((a, b) => b.combinedScore - a.combinedScore);

  // MMR-style diversity selection: avoid near-duplicate overlapping chunks
  const selected = [];
  for (const cand of rescored) {
    if (selected.length >= topK) break;
    const isTooSimilar = selected.some(
      (chosen) =>
        chosen.doc.id === cand.doc.id &&
        jaccardSimilarity(chosen.chunk.tokens, cand.chunk.tokens) > 0.72
    );
    if (!isTooSimilar) {
      selected.push(cand);
    }
  }

  return selected;
}

/**
 * Post-Retrieval: Small-to-Big Parent Expansion + Context Compression
 */
function compressAndExpandContext(selectedCandidates) {
  const usedParents = new Set();
  let totalChars = 0;
  const results = [];

  for (const item of selectedCandidates) {
    const parentKey = `${item.doc.id}:${item.chunk.parentId || item.chunk.index}`;
    let expanded = item.chunk.content;

    // Expand to parent context once per parent block while staying within budget
    if (
      item.chunk.parentContent &&
      item.chunk.parentContent.length > item.chunk.content.length &&
      !usedParents.has(parentKey)
    ) {
      const cleanedParent = item.chunk.parentContent.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
      if (totalChars + cleanedParent.length <= MAX_COMPRESSED_CONTEXT_CHARS) {
        expanded = cleanedParent;
        usedParents.add(parentKey);
      }
    }

    // Compress excessive whitespace/boilerplate
    expanded = expanded.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    totalChars += expanded.length;

    results.push({
      documentId: item.doc.id,
      documentName: item.doc.name,
      chunkIndex: item.chunk.index,
      page: item.chunk.page,
      metadata: item.chunk.metadata || { section: null, keywords: [] },
      content: item.chunk.content,
      expandedContent: expanded,
      score: Number(item.combinedScore.toFixed(3)),
      rerankScore: typeof item.rerankScore === "number" ? item.rerankScore : undefined,
      matchType: item.matchType
    });
  }

  return results;
}

function gradeRetrievalConfidence(sources) {
  if (!sources || sources.length === 0) return "low";
  const topScore = sources[0].score || 0;
  if (topScore >= 0.75) return "high";
  if (topScore >= 0.35) return "medium";
  return "low";
}

/**
 * Full Advanced RAG Retrieval Pipeline:
 * Pre-Retrieval (Self-Query + Multi-Query) -> Retrieval (Hybrid RRF) -> Post-Retrieval (Rerank + Compression + Corrective Retry)
 */
async function retrieveAdvancedContext(
  query,
  { documentIds = null, topK = 5, queryEmbedding = undefined, enableLlmEnhancements = true } = {}
) {
  const pipeline = {
    expandedQueries: [query],
    filtersApplied: null,
    candidatesRetrieved: 0,
    reranked: false,
    correctiveRetry: false,
    confidence: "low"
  };

  if (isSmallTalk(query)) {
    return { sources: [], pipeline };
  }

  const targetDocs = Array.from(documents.values()).filter((doc) => {
    if (!documentIds || documentIds.length === 0) return true;
    return documentIds.includes(doc.id);
  });

  if (targetDocs.length === 0) {
    return { sources: [], pipeline };
  }

  const allChunksUnfiltered = [];
  for (const doc of targetDocs) {
    for (const chunk of doc.chunks) {
      allChunksUnfiltered.push({
        key: `${doc.id}:${chunk.index}`,
        doc,
        chunk
      });
    }
  }

  if (allChunksUnfiltered.length === 0) {
    return { sources: [], pipeline };
  }

  // 1. Pre-Retrieval: Self-Querying metadata filter extraction
  const filters = extractQueryFilters(query, targetDocs);
  const hasActiveFilter = Boolean(filters.docName || filters.pages || filters.sectionHint);
  if (hasActiveFilter) {
    pipeline.filtersApplied = filters;
  }

  const filteredChunks = applyMetadataFilters(allChunksUnfiltered, filters);
  let activePool = filteredChunks.length > 0 ? filteredChunks : allChunksUnfiltered;

  // 2. Pre-Retrieval: Multi-Query Expansion
  let expandedQueries = buildLocalSubQueries(query);
  if (enableLlmEnhancements && queryEmbedding === undefined) {
    const llmVariants = await expandQueryVariants(query);
    expandedQueries = Array.from(new Set([...llmVariants, ...expandedQueries])).slice(0, 3);
  }
  pipeline.expandedQueries = expandedQueries;

  // 3. Retrieval: Hybrid BM25 + Semantic with Reciprocal Rank Fusion (RRF)
  let rrfCandidates = await runRrfRetrieval(expandedQueries, activePool, { queryEmbedding });
  pipeline.candidatesRetrieved = rrfCandidates.length;

  // 4. Corrective RAG (CRAG): if strict metadata filter produced 0 results, retry unfiltered
  if (rrfCandidates.length === 0 && activePool !== allChunksUnfiltered) {
    pipeline.correctiveRetry = true;
    rrfCandidates = await runRrfRetrieval(expandedQueries, allChunksUnfiltered, { queryEmbedding });
    pipeline.candidatesRetrieved = rrfCandidates.length;
  }

  if (rrfCandidates.length === 0) {
    if (isOverviewQuery(query)) {
      const step = Math.max(1, Math.floor(activePool.length / topK));
      const sampled = [];
      for (let i = 0; i < activePool.length && sampled.length < topK; i += step) {
        const { doc, chunk } = activePool[i];
        sampled.push({
          documentId: doc.id,
          documentName: doc.name,
          chunkIndex: chunk.index,
          page: chunk.page,
          metadata: chunk.metadata || { section: null, keywords: [] },
          content: chunk.content,
          expandedContent: chunk.parentContent || chunk.content,
          score: 0.1,
          matchType: "overview"
        });
      }
      pipeline.confidence = "medium";
      return { sources: sampled, pipeline };
    }
    return { sources: [], pipeline };
  }

  // 5. Post-Retrieval: Cross-Feature Reranking + Diversity
  const candidatePool = rerankAndDiversify(query, rrfCandidates, {
    topK: Math.min(rrfCandidates.length, topK * 2),
    sectionHint: filters.sectionHint
  });

  let finalSelected = candidatePool.slice(0, topK);

  // Optional LLM Precision Reranker when LLM is configured
  if (enableLlmEnhancements && queryEmbedding === undefined && candidatePool.length > 2) {
    const llmReranked = await rerankWithLlm(
      query,
      candidatePool.map((c) => ({
        ...c,
        content: c.chunk.content,
        score: c.combinedScore
      })),
      topK
    );
    if (llmReranked && llmReranked.length > 0) {
      finalSelected = llmReranked;
      pipeline.reranked = true;
    }
  }

  // 6. Post-Retrieval: Small-to-Big Parent Expansion + Context Compression
  const sources = compressAndExpandContext(finalSelected);
  pipeline.confidence = gradeRetrievalConfidence(sources);

  return { sources, pipeline };
}

async function retrieveRelevantChunks(query, options = {}) {
  const { sources } = await retrieveAdvancedContext(query, options);
  return sources;
}

function generateFallbackAnswer(query, sources) {
  if (isSmallTalk(query)) {
    return buildSmallTalkReply(query);
  }

  if (documents.size === 0) {
    return (
      "No documents are uploaded yet. Upload a PDF, TXT, or Markdown file using the **sidebar** or the **paperclip button** below to get started."
    );
  }

  if (sources.length === 0) {
    return (
      "I couldn't find matching sections in your selected documents. Try rephrasing your question or selecting more documents in the sidebar."
    );
  }

  const excerpts = sources
    .slice(0, 3)
    .map((src, i) => {
      const cleaned = src.content.replace(/\s+/g, " ").trim();
      const snippet = cleaned.length > 260 ? `${cleaned.slice(0, 260)}…` : cleaned;
      const parts = [];
      if (src.page) parts.push(`Page ${src.page}`);
      if (src.metadata?.section) parts.push(src.metadata.section);
      parts.push(`Chunk #${src.chunkIndex + 1}`);
      return `> **[${i + 1}] ${src.documentName} (${parts.join(" · ")})**\n> ${snippet}`;
    })
    .join("\n\n");

  return [
    `Here are the top matching excerpts for *"${query.trim()}"* (running in **Retrieval-Only mode** — click **Connect LLM** in the top bar to enable full ChatGPT-style AI answers):`,
    "",
    excerpts
  ].join("\n");
}

module.exports = {
  addDocument,
  listDocuments,
  deleteDocument,
  clearDocuments,
  hydrateFromDisk,
  isSmallTalk,
  isOverviewQuery,
  extractQueryFilters,
  buildSmallTalkReply,
  retrieveAdvancedContext,
  retrieveRelevantChunks,
  generateFallbackAnswer
};
