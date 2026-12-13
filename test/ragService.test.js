const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-test-"));
process.env.RAG_STORAGE_PATH = path.join(tmpDir, "kb.json");

const {
  addDocument,
  listDocuments,
  deleteDocument,
  clearDocuments,
  hydrateFromDisk,
  retrieveRelevantChunks
} = require("../src/services/ragService");
const { cosineSimilarity } = require("../src/services/embeddingService");

test.beforeEach(() => {
  clearDocuments();
});

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("cosineSimilarity computes accurate similarity", () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.ok(cosineSimilarity([1, 1], [1, 0.9]) > 0.99);
});

test("documents persist to disk and reload on hydrateFromDisk", () => {
  const doc = addDocument({
    name: "guide.md",
    size: 120,
    text: "Express middleware handles errors cleanly.",
    chunks: [{ content: "Express middleware handles errors cleanly.", page: null }]
  });

  assert.equal(listDocuments().length, 1);
  assert.equal(listDocuments()[0].id, doc.id);

  // Re-hydrate from disk
  hydrateFromDisk();
  const reloaded = listDocuments();
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].name, "guide.md");

  assert.equal(deleteDocument(doc.id), true);
  hydrateFromDisk();
  assert.equal(listDocuments().length, 0);
});

test("hybrid retrieval uses embeddings to find synonym matches", async () => {
  addDocument({
    name: "pricing.txt",
    size: 200,
    text: "Our annual subscription fee is $99 per user.\n\nSupport hours are 9am to 5pm EST.",
    chunks: [
      { content: "Our annual subscription fee is $99 per user.", page: 1 },
      { content: "Support hours are 9am to 5pm EST.", page: 2 }
    ],
    embeddings: [
      [0.95, 0.05, 0.0],
      [0.05, 0.95, 0.0]
    ]
  });

  // Query "cost" has no lexical overlap with "subscription fee", only semantic similarity
  const results = await retrieveRelevantChunks("how much does it cost", {
    queryEmbedding: [0.98, 0.02, 0.0]
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].page, 1);
  assert.equal(results[0].matchType, "semantic");
  assert.match(results[0].content, /\$99/);
});

test("zero-match queries return empty array instead of unrelated chunks, while summary queries return overview", async () => {
  addDocument({
    name: "notes.txt",
    size: 100,
    text: "Node.js uses an event-driven non-blocking I/O model.",
    chunks: [{ content: "Node.js uses an event-driven non-blocking I/O model.", page: null }]
  });

  const noMatch = await retrieveRelevantChunks("quantum entanglement supernova", {
    queryEmbedding: null
  });
  assert.equal(noMatch.length, 0);

  const summary = await retrieveRelevantChunks("Summarize this document", {
    queryEmbedding: null
  });
  assert.equal(summary.length, 1);
  assert.equal(summary[0].matchType, "overview");
});

test("Self-Query metadata filtering and Corrective RAG retry work end-to-end", async () => {
  const { extractQueryFilters, retrieveAdvancedContext } = require("../src/services/ragService");

  addDocument({
    name: "handbook.pdf",
    size: 300,
    text: "Page 1 onboarding checklist.\n\nPage 2 remote work stipend is $500.",
    chunks: [
      {
        content: "Onboarding checklist for new engineers.",
        parentId: "p-0",
        parentContent: "Onboarding checklist for new engineers including laptop setup and VPN.",
        page: 1,
        metadata: { section: "Onboarding", keywords: ["onboarding", "engineers"], wordCount: 5 }
      },
      {
        content: "Remote work stipend is $500 annually.",
        parentId: "p-1",
        parentContent: "Remote work stipend is $500 annually for home office equipment.",
        page: 2,
        metadata: { section: "Benefits", keywords: ["remote", "stipend"], wordCount: 6 }
      }
    ]
  });

  const filters = extractQueryFilters("What is the stipend on page 2 in handbook.pdf?", [
    { name: "handbook.pdf" }
  ]);
  assert.deepEqual(filters.pages, [2]);
  assert.equal(filters.docName, "handbook.pdf");

  // Strict page filter hits page 2 and expands to parentContent
  const direct = await retrieveAdvancedContext("What is the stipend on page 2?", {
    queryEmbedding: null,
    enableLlmEnhancements: false
  });
  assert.equal(direct.sources.length, 1);
  assert.equal(direct.sources[0].page, 2);
  assert.match(direct.sources[0].expandedContent, /home office equipment/);
  assert.equal(direct.pipeline.correctiveRetry, false);

  // Wrong page filter triggers Corrective RAG retry and still finds the right chunk on page 2
  const corrected = await retrieveAdvancedContext("What is the stipend on page 1?", {
    queryEmbedding: null,
    enableLlmEnhancements: false
  });
  assert.equal(corrected.sources.length, 1);
  assert.equal(corrected.sources[0].page, 2);
  assert.equal(corrected.pipeline.correctiveRetry, true);
});
