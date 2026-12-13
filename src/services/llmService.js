// LLM Service supporting Gemini, OpenAI, and Ollama using Node 22 native fetch

const LLM_TIMEOUT_MS = 30000;
const STREAM_TIMEOUT_MS = 60000;
const REWRITE_TIMEOUT_MS = 10000;

const runtimeConfig = {
  provider: process.env.LLM_PROVIDER || detectDefaultProvider(),
  apiKey:
    process.env.GEMINI_API_KEY ||
    process.env.OPENAI_API_KEY ||
    "",
  model:
    process.env.LLM_MODEL ||
    defaultModelFor(process.env.LLM_PROVIDER || detectDefaultProvider()),
  ollamaUrl: process.env.OLLAMA_URL || "http://localhost:11434"
};

function detectDefaultProvider() {
  if (process.env.GEMINI_API_KEY) return "gemini";
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.OLLAMA_MODEL) return "ollama";
  return "none";
}

function defaultModelFor(provider) {
  switch (provider) {
    case "gemini":
      return "gemini-2.5-flash";
    case "openai":
      return "gpt-4o-mini";
    case "ollama":
      return process.env.OLLAMA_MODEL || "llama3.2";
    default:
      return "";
  }
}

function getLlmStatus() {
  const configured =
    (runtimeConfig.provider === "gemini" && Boolean(runtimeConfig.apiKey)) ||
    (runtimeConfig.provider === "openai" && Boolean(runtimeConfig.apiKey)) ||
    runtimeConfig.provider === "ollama";

  return {
    configured,
    provider: runtimeConfig.provider,
    model: runtimeConfig.model || defaultModelFor(runtimeConfig.provider),
    ollamaUrl: runtimeConfig.ollamaUrl
  };
}

// Internal helper for embeddingService; never expose apiKey in HTTP responses
function getRuntimeCredentials() {
  return {
    ...getLlmStatus(),
    apiKey: runtimeConfig.apiKey
  };
}

function updateLlmConfig({ provider, apiKey, model, ollamaUrl }) {
  if (provider) {
    runtimeConfig.provider = provider;
  }
  if (typeof apiKey === "string" && apiKey.trim()) {
    runtimeConfig.apiKey = apiKey.trim();
  } else if (provider === "none") {
    runtimeConfig.apiKey = "";
  }
  if (typeof model === "string" && model.trim()) {
    runtimeConfig.model = model.trim();
  } else if (provider) {
    runtimeConfig.model = defaultModelFor(provider);
  }
  if (typeof ollamaUrl === "string" && ollamaUrl.trim()) {
    runtimeConfig.ollamaUrl = ollamaUrl.trim().replace(/\/+$/, "");
  }
  return getLlmStatus();
}

function buildSystemPrompt(sources, documentNames) {
  const docSummary =
    documentNames.length > 0
      ? `Uploaded documents currently available: ${documentNames.join(", ")}.`
      : "No documents are currently uploaded.";

  const contextBlock =
    sources.length > 0
      ? sources
          .map((s, i) => {
            const parts = [];
            if (s.page) parts.push(`Page ${s.page}`);
            if (s.metadata && s.metadata.section) parts.push(`Section: ${s.metadata.section}`);
            parts.push(`Chunk #${s.chunkIndex + 1}`);
            const textBody = s.expandedContent || s.content;
            return `[${i + 1}] Source: ${s.documentName} (${parts.join(", ")})\n${textBody}`;
          })
          .join("\n\n---\n\n")
      : "No specific document excerpts were retrieved for this turn.";

  return [
    "You are DocuMind, a strict Retrieval-Augmented Generation (RAG) document assistant.",
    "Guidelines:",
    "- Respond clearly and concisely in well-formatted Markdown (headings, bullet points, tables, code blocks where helpful).",
    "- For casual greetings or small talk (e.g. 'hi', 'thanks'), reply warmly and briefly without forcing document quotes.",
    "- For all other questions, answer STRICTLY and EXCLUSIVELY using the Retrieved Context excerpts below, and cite sources inline like [1], [2].",
    "- Do NOT use outside or general pre-trained knowledge to answer questions that are not supported by the Retrieved Context.",
    "- Never dump raw unformatted chunks verbatim; explain and summarize in plain English.",
    "- If the Retrieved Context does not contain the answer, clearly reply: \"I couldn't find that in your uploaded documents.\"",
    "",
    docSummary,
    "",
    "Retrieved Context:",
    contextBlock
  ].join("\n");
}

async function callGemini({ systemPrompt, history, message, timeoutMs = LLM_TIMEOUT_MS, maxTokens = 1200 }) {
  const model = runtimeConfig.model || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(runtimeConfig.apiKey)}`;

  const contents = [];
  for (const turn of history.slice(-8)) {
    contents.push({
      role: turn.role === "assistant" ? "model" : "user",
      parts: [{ text: turn.content }]
    });
  }
  contents.push({
    role: "user",
    parts: [{ text: message }]
  });

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: maxTokens
      }
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Gemini API error (${res.status})`);
  }

  const text = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || "")
    .join("")
    .trim();

  if (!text) {
    throw new Error("Gemini returned an empty response");
  }
  return text;
}

async function callOpenAI({ systemPrompt, history, message, timeoutMs = LLM_TIMEOUT_MS, maxTokens = 1200 }) {
  const model = runtimeConfig.model || "gpt-4o-mini";
  const messages = [{ role: "system", content: systemPrompt }];

  for (const turn of history.slice(-8)) {
    messages.push({
      role: turn.role === "assistant" ? "assistant" : "user",
      content: turn.content
    });
  }
  messages.push({ role: "user", content: message });

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${runtimeConfig.apiKey}`
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.3,
      max_tokens: maxTokens
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `OpenAI API error (${res.status})`);
  }

  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new Error("OpenAI returned an empty response");
  }
  return text;
}

async function callOllama({ systemPrompt, history, message, timeoutMs = LLM_TIMEOUT_MS }) {
  const model = runtimeConfig.model || "llama3.2";
  const messages = [{ role: "system", content: systemPrompt }];

  for (const turn of history.slice(-8)) {
    messages.push({
      role: turn.role === "assistant" ? "assistant" : "user",
      content: turn.content
    });
  }
  messages.push({ role: "user", content: message });

  const res = await fetch(`${runtimeConfig.ollamaUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      stream: false
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `Ollama error (${res.status})`);
  }

  const text = data?.message?.content?.trim();
  if (!text) {
    throw new Error("Ollama returned an empty response");
  }
  return text;
}

async function streamGemini({ systemPrompt, history, message, onToken }) {
  const model = runtimeConfig.model || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(runtimeConfig.apiKey)}`;

  const contents = [];
  for (const turn of history.slice(-8)) {
    contents.push({
      role: turn.role === "assistant" ? "model" : "user",
      parts: [{ text: turn.content }]
    });
  }
  contents.push({
    role: "user",
    parts: [{ text: message }]
  });

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 1200
      }
    }),
    signal: AbortSignal.timeout(STREAM_TIMEOUT_MS)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(errText || `Gemini streaming error (${res.status})`);
  }

  return consumeSseStream(res.body, (json) => {
    return json?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  }, onToken);
}

async function streamOpenAI({ systemPrompt, history, message, onToken }) {
  const model = runtimeConfig.model || "gpt-4o-mini";
  const messages = [{ role: "system", content: systemPrompt }];

  for (const turn of history.slice(-8)) {
    messages.push({
      role: turn.role === "assistant" ? "assistant" : "user",
      content: turn.content
    });
  }
  messages.push({ role: "user", content: message });

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${runtimeConfig.apiKey}`
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.3,
      max_tokens: 1200,
      stream: true
    }),
    signal: AbortSignal.timeout(STREAM_TIMEOUT_MS)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(errText || `OpenAI streaming error (${res.status})`);
  }

  return consumeSseStream(res.body, (json) => {
    return json?.choices?.[0]?.delta?.content || "";
  }, onToken);
}

async function streamOllama({ systemPrompt, history, message, onToken }) {
  const model = runtimeConfig.model || "llama3.2";
  const messages = [{ role: "system", content: systemPrompt }];

  for (const turn of history.slice(-8)) {
    messages.push({
      role: turn.role === "assistant" ? "assistant" : "user",
      content: turn.content
    });
  }
  messages.push({ role: "user", content: message });

  const res = await fetch(`${runtimeConfig.ollamaUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages,
      stream: true
    }),
    signal: AbortSignal.timeout(STREAM_TIMEOUT_MS)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(errText || `Ollama streaming error (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullText = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        const delta = parsed?.message?.content || "";
        if (delta) {
          fullText += delta;
          if (onToken) onToken(delta);
        }
      } catch {
        // Skip partial JSON lines
      }
    }
  }

  return fullText.trim();
}

async function consumeSseStream(body, extractDelta, onToken) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullText = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;

      try {
        const parsed = JSON.parse(payload);
        const delta = extractDelta(parsed);
        if (delta) {
          fullText += delta;
          if (onToken) onToken(delta);
        }
      } catch {
        // Ignore malformed SSE chunks
      }
    }
  }

  return fullText.trim();
}

async function rewriteQueryWithHistory(message, history = []) {
  const status = getLlmStatus();
  if (!status.configured || !Array.isArray(history) || history.length === 0) {
    return message;
  }

  const recentTurns = history.slice(-4);
  const transcript = recentTurns
    .map((t) => `${t.role === "assistant" ? "Assistant" : "User"}: ${t.content}`)
    .join("\n");

  const systemPrompt = [
    "Rewrite the user's latest message into a standalone search query for document retrieval.",
    "Use the conversation history only to resolve pronouns or ambiguous references (e.g., 'it', 'they', 'that section').",
    "If the message is already standalone, return it unchanged.",
    "Output ONLY the rewritten query text, with no quotes or explanation."
  ].join("\n");

  const promptMessage = `Conversation history:\n${transcript}\n\nLatest message: ${message}`;

  try {
    let rewritten = null;
    if (status.provider === "gemini") {
      rewritten = await callGemini({
        systemPrompt,
        history: [],
        message: promptMessage,
        timeoutMs: REWRITE_TIMEOUT_MS,
        maxTokens: 120
      });
    } else if (status.provider === "openai") {
      rewritten = await callOpenAI({
        systemPrompt,
        history: [],
        message: promptMessage,
        timeoutMs: REWRITE_TIMEOUT_MS,
        maxTokens: 120
      });
    } else if (status.provider === "ollama") {
      rewritten = await callOllama({
        systemPrompt,
        history: [],
        message: promptMessage,
        timeoutMs: REWRITE_TIMEOUT_MS
      });
    }

    if (rewritten && rewritten.length > 0 && rewritten.length < 400) {
      return rewritten.replace(/^["']|["']$/g, "").trim();
    }
  } catch (err) {
    console.warn("Query rewrite skipped:", err.message);
  }

  return message;
}

async function generateLlmResponse({ message, history = [], sources = [], documentNames = [] }) {
  const status = getLlmStatus();
  if (!status.configured) {
    return null;
  }

  const systemPrompt = buildSystemPrompt(sources, documentNames);

  if (status.provider === "gemini") {
    return callGemini({ systemPrompt, history, message });
  }
  if (status.provider === "openai") {
    return callOpenAI({ systemPrompt, history, message });
  }
  if (status.provider === "ollama") {
    return callOllama({ systemPrompt, history, message });
  }

  return null;
}

async function streamLlmResponse({ message, history = [], sources = [], documentNames = [], onToken }) {
  const status = getLlmStatus();
  if (!status.configured) {
    return null;
  }

  const systemPrompt = buildSystemPrompt(sources, documentNames);

  if (status.provider === "gemini") {
    return streamGemini({ systemPrompt, history, message, onToken });
  }
  if (status.provider === "openai") {
    return streamOpenAI({ systemPrompt, history, message, onToken });
  }
  if (status.provider === "ollama") {
    return streamOllama({ systemPrompt, history, message, onToken });
  }

  return null;
}

async function callProviderQuick(systemPrompt, promptMessage, maxTokens = 180) {
  const status = getLlmStatus();
  if (!status.configured) return null;

  if (status.provider === "gemini") {
    return callGemini({
      systemPrompt,
      history: [],
      message: promptMessage,
      timeoutMs: REWRITE_TIMEOUT_MS,
      maxTokens
    });
  }
  if (status.provider === "openai") {
    return callOpenAI({
      systemPrompt,
      history: [],
      message: promptMessage,
      timeoutMs: REWRITE_TIMEOUT_MS,
      maxTokens
    });
  }
  if (status.provider === "ollama") {
    return callOllama({
      systemPrompt,
      history: [],
      message: promptMessage,
      timeoutMs: REWRITE_TIMEOUT_MS
    });
  }
  return null;
}

async function expandQueryVariants(query) {
  const status = getLlmStatus();
  if (!status.configured || !query || query.trim().length < 6) {
    return [query];
  }

  const systemPrompt = [
    "Generate 2 concise alternative search queries that capture different phrasings or synonyms of the user's question for document retrieval.",
    "Return ONLY a JSON array of 2 strings, e.g. [\"query 1\", \"query 2\"]. No markdown or extra text."
  ].join("\n");

  try {
    const raw = await callProviderQuick(systemPrompt, `User question: ${query}`, 140);
    if (!raw) return [query];
    const match = raw.match(/\[[\s\S]*\]/);
    if (!match) return [query];
    const parsed = JSON.parse(match[0]);
    if (Array.isArray(parsed)) {
      const cleaned = parsed
        .filter((q) => typeof q === "string" && q.trim().length > 2)
        .map((q) => q.trim())
        .slice(0, 2);
      return Array.from(new Set([query, ...cleaned]));
    }
  } catch (err) {
    console.warn("Multi-query expansion skipped:", err.message);
  }
  return [query];
}

async function rerankWithLlm(query, candidates, topK = 5) {
  const status = getLlmStatus();
  if (!status.configured || !Array.isArray(candidates) || candidates.length <= 2) {
    return null;
  }

  const pool = candidates.slice(0, Math.min(candidates.length, 10));
  const numbered = pool
    .map((c, idx) => `[${idx}] ${c.content.replace(/\s+/g, " ").slice(0, 280)}`)
    .join("\n");

  const systemPrompt = [
    "You are a precision document reranker.",
    "Score each numbered passage from 0 (irrelevant) to 10 (directly answers the query).",
    "Return ONLY a JSON array of objects: [{\"index\": 0, \"score\": 8}, ...]. No markdown or explanation."
  ].join("\n");

  try {
    const raw = await callProviderQuick(
      systemPrompt,
      `Query: ${query}\n\nPassages:\n${numbered}`,
      260
    );
    if (!raw) return null;
    const match = raw.match(/\[[\s\S]*\]/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed)) return null;

    const scoreMap = new Map();
    for (const item of parsed) {
      if (typeof item.index === "number" && typeof item.score === "number") {
        scoreMap.set(item.index, Math.max(0, Math.min(10, item.score)));
      }
    }

    if (scoreMap.size === 0) return null;

    return pool
      .map((c, idx) => ({
        ...c,
        rerankScore: scoreMap.has(idx) ? scoreMap.get(idx) : 0
      }))
      .sort((a, b) => b.rerankScore - a.rerankScore || b.score - a.score)
      .slice(0, topK);
  } catch (err) {
    console.warn("LLM reranking skipped:", err.message);
    return null;
  }
}

module.exports = {
  getLlmStatus,
  getRuntimeCredentials,
  updateLlmConfig,
  buildSystemPrompt,
  rewriteQueryWithHistory,
  expandQueryVariants,
  rerankWithLlm,
  generateLlmResponse,
  streamLlmResponse
};
