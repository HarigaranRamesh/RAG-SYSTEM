const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rag-api-test-"));
process.env.RAG_STORAGE_PATH = path.join(tmpDir, "kb.json");
process.env.LLM_PROVIDER = "none";
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.OLLAMA_MODEL;

const app = require("../src/server");
const { clearDocuments } = require("../src/services/ragService");

let server;
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.beforeEach(() => {
  clearDocuments();
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("GET /api/health returns ok and llm status", async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.match(data.message, /running/i);
  assert.equal(data.llm.configured, false);
});

test("POST /api/documents/upload indexes text file, trims full chunks by default, and supports chat + SSE stream", async () => {
  const form = new FormData();
  const content = "Antigravity RAG system supports hybrid search and Server-Sent Events streaming.";
  form.append("document", new Blob([content], { type: "text/plain" }), "sample.txt");

  const uploadRes = await fetch(`${baseUrl}/api/documents/upload`, {
    method: "POST",
    body: form
  });
  assert.equal(uploadRes.status, 200);
  const uploadData = await uploadRes.json();
  assert.equal(uploadData.totalChunks, 1);
  assert.equal(uploadData.chunks, undefined, "Full chunks array should be omitted by default");
  assert.equal(uploadData.preview.length, 1);

  const docId = uploadData.document.id;

  // Regular chat
  const chatRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "Does it support streaming?",
      documentIds: [docId]
    })
  });
  assert.equal(chatRes.status, 200);
  const chatData = await chatRes.json();
  assert.equal(chatData.mode, "retrieval-only");
  assert.equal(chatData.sources.length, 1);
  assert.match(chatData.answer, /Server-Sent Events/i);

  // SSE stream chat
  const streamRes = await fetch(`${baseUrl}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "What search does it support?",
      documentIds: [docId]
    })
  });
  assert.equal(streamRes.status, 200);
  assert.match(streamRes.headers.get("content-type"), /text\/event-stream/);
  const sseText = await streamRes.text();
  assert.match(sseText, /event: sources/);
  assert.match(sseText, /event: token/);
  assert.match(sseText, /event: done/);

  // Delete document
  const delRes = await fetch(`${baseUrl}/api/documents/${docId}`, { method: "DELETE" });
  assert.equal(delRes.status, 200);
});

test("malformed JSON returns clean 400 JSON error", async () => {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{invalid-json"
  });
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.message, "Invalid JSON payload");
});

test("oversized upload returns clean 413 JSON error from multer middleware", async () => {
  const form = new FormData();
  const oversized = Buffer.alloc(10 * 1024 * 1024 + 1024, "a");
  form.append("document", new Blob([oversized], { type: "text/plain" }), "big.txt");

  const res = await fetch(`${baseUrl}/api/documents/upload`, {
    method: "POST",
    body: form
  });
  assert.equal(res.status, 413);
  const data = await res.json();
  assert.match(data.message, /too large/i);
});

test("strict RAG blocks questions when no documents are uploaded or no chunks match", async () => {
  // No documents uploaded
  const noDocsRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "What is Docker?" })
  });
  assert.equal(noDocsRes.status, 200);
  const noDocsData = await noDocsRes.json();
  assert.equal(noDocsData.mode, "strict-no-docs");
  assert.match(noDocsData.answer, /upload a document first/i);

  // Upload an unrelated document, then ask an off-topic question
  const form = new FormData();
  form.append(
    "document",
    new Blob(["Company vacation policy allows 20 paid days off per year."], { type: "text/plain" }),
    "policy.txt"
  );
  const uploadRes = await fetch(`${baseUrl}/api/documents/upload`, { method: "POST", body: form });
  assert.equal(uploadRes.status, 200);

  const noMatchRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Who won the 1998 World Cup?" })
  });
  assert.equal(noMatchRes.status, 200);
  const noMatchData = await noMatchRes.json();
  assert.equal(noMatchData.mode, "strict-no-match");
  assert.equal(noMatchData.sources.length, 0);
  assert.match(noMatchData.answer, /couldn't find that in your uploaded documents/i);
});
