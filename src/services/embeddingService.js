const { getRuntimeCredentials } = require("./llmService");

const EMBEDDING_TIMEOUT_MS = 20000;

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

async function embedWithGemini(texts, apiKey) {
  const model = process.env.GEMINI_EMBEDDING_MODEL || "text-embedding-004";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:batchEmbedContents?key=${encodeURIComponent(apiKey)}`;

  const requests = texts.map((text) => ({
    model: `models/${model}`,
    content: { parts: [{ text }] }
  }));

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS)
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Gemini embedding error (${res.status})`);
  }

  const embeddings = data?.embeddings;
  if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
    throw new Error("Gemini returned unexpected embeddings shape");
  }

  return embeddings.map((e) => e.values);
}

async function embedWithOpenAI(texts, apiKey) {
  const model = process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small";
  const res = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      input: texts
    }),
    signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS)
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `OpenAI embedding error (${res.status})`);
  }

  if (!Array.isArray(data?.data) || data.data.length !== texts.length) {
    throw new Error("OpenAI returned unexpected embeddings shape");
  }

  return data.data
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((item) => item.embedding);
}

async function embedWithOllama(texts, ollamaUrl) {
  const model = process.env.OLLAMA_EMBEDDING_MODEL || "nomic-embed-text";
  const res = await fetch(`${ollamaUrl}/api/embed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      input: texts
    }),
    signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS)
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Ollama embedding error (${res.status})`);
  }

  if (!Array.isArray(data?.embeddings) || data.embeddings.length !== texts.length) {
    throw new Error("Ollama returned unexpected embeddings shape");
  }

  return data.embeddings;
}

async function generateEmbeddings(texts, batchSize = 32) {
  if (!Array.isArray(texts) || texts.length === 0) {
    return [];
  }

  const creds = getRuntimeCredentials();
  if (!creds.configured) {
    return texts.map(() => null);
  }

  const results = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    try {
      let vectors;
      if (creds.provider === "gemini") {
        vectors = await embedWithGemini(batch, creds.apiKey);
      } else if (creds.provider === "openai") {
        vectors = await embedWithOpenAI(batch, creds.apiKey);
      } else if (creds.provider === "ollama") {
        vectors = await embedWithOllama(batch, creds.ollamaUrl);
      } else {
        vectors = batch.map(() => null);
      }
      results.push(...vectors);
    } catch (err) {
      console.warn(`Embedding batch failed (${creds.provider}), falling back to lexical:`, err.message);
      results.push(...batch.map(() => null));
    }
  }

  return results;
}

async function generateQueryEmbedding(text) {
  const [vector] = await generateEmbeddings([text], 1);
  return vector || null;
}

module.exports = {
  cosineSimilarity,
  generateEmbeddings,
  generateQueryEmbedding
};
