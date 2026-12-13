const test = require("node:test");
const assert = require("node:assert/strict");
const { splitIntoChunks, splitPagesIntoChunks } = require("../src/services/chunkService");

test("splitIntoChunks respects paragraph and sentence boundaries", () => {
  const text = [
    "Retrieval-Augmented Generation combines search with language models. It grounds answers in real documents.",
    "Semantic embeddings capture meaning beyond exact keywords. Hybrid search merges BM25 and cosine similarity."
  ].join("\n\n");

  const chunks = splitIntoChunks(text, { chunkSize: 120, overlap: 20 });
  assert.ok(chunks.length >= 2, "Expected multiple chunks");
  for (const chunk of chunks) {
    assert.ok(chunk.length > 0);
    assert.ok(chunk.length <= 125, `Chunk unexpectedly long: ${chunk.length}`);
  }
});

test("splitIntoChunks guards against overlap >= chunkSize without infinite loop", () => {
  const text = "word ".repeat(200);
  const chunks = splitIntoChunks(text, 80, 120);
  assert.ok(chunks.length > 1);
});

test("splitPagesIntoChunks preserves PDF page metadata", () => {
  const pages = [
    { page: 1, text: "Introduction to RAG architecture and document indexing." },
    { page: 2, text: "Evaluation metrics include faithfulness and answer relevance." }
  ];

  const chunks = splitPagesIntoChunks(pages, { chunkSize: 200, overlap: 20 });
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].page, 1);
  assert.equal(chunks[1].page, 2);
  assert.match(chunks[0].content, /RAG architecture/);
  assert.match(chunks[1].content, /Evaluation metrics/);
});

test("buildHierarchicalChunks creates Small-to-Big parent context and extracts section/keywords metadata", () => {
  const { buildHierarchicalChunks } = require("../src/services/chunkService");
  const longSection = [
    "# Architecture Overview",
    "Hybrid search combines sparse BM25 lexical matching with dense vector embeddings using Reciprocal Rank Fusion. ".repeat(4),
    "Post-retrieval reranking improves precision by reordering candidates before context compression. ".repeat(4)
  ].join("\n\n");

  const chunks = buildHierarchicalChunks([{ page: 1, text: longSection }], {
    childSize: 220,
    parentSize: 900
  });

  assert.ok(chunks.length >= 2);
  assert.equal(chunks[0].metadata.section, "Architecture Overview");
  assert.ok(Array.isArray(chunks[0].metadata.keywords) && chunks[0].metadata.keywords.length > 0);
  assert.ok(chunks[0].parentContent.length > chunks[0].content.length);
  assert.ok(chunks[0].parentId);
});
