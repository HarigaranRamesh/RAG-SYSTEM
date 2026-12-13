const {
  listDocuments,
  isSmallTalk,
  buildSmallTalkReply,
  retrieveAdvancedContext,
  generateFallbackAnswer
} = require("../services/ragService");
const {
  generateLlmResponse,
  streamLlmResponse,
  rewriteQueryWithHistory,
  getLlmStatus
} = require("../services/llmService");

const NO_DOCS_MESSAGE =
  "Please upload a document first (PDF, TXT, or Markdown) using the **sidebar** or the **paperclip button** below so I can answer based on your files.";

const NO_MATCH_MESSAGE =
  "I couldn't find that in your uploaded documents. Try rephrasing your question or selecting different documents in the sidebar.";

function sendSseEvent(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

async function handleChat(req, res) {
  try {
    const { message, documentIds, topK, history } = req.body || {};

    if (!message || typeof message !== "string" || !message.trim()) {
      return res.status(400).json({
        message: "Please provide a message"
      });
    }

    const safeHistory = Array.isArray(history) ? history : [];
    const docs = listDocuments();
    const documentNames = docs.map((d) => d.name);

    // Handle quick greetings naturally without unnecessary retrieval noise
    if (isSmallTalk(message)) {
      const status = getLlmStatus();
      if (status.configured) {
        try {
          const llmAnswer = await generateLlmResponse({
            message,
            history: safeHistory,
            sources: [],
            documentNames
          });
          if (llmAnswer) {
            return res.status(200).json({
              answer: llmAnswer,
              sources: [],
              mode: status.provider,
              model: status.model,
              timestamp: new Date().toISOString()
            });
          }
        } catch (err) {
          console.warn("LLM small-talk fallback:", err.message);
        }
      }

      return res.status(200).json({
        answer: buildSmallTalkReply(message),
        sources: [],
        mode: "local",
        timestamp: new Date().toISOString()
      });
    }

    // Strict RAG: block non-small-talk questions when no documents are uploaded
    if (docs.length === 0) {
      return res.status(200).json({
        answer: NO_DOCS_MESSAGE,
        sources: [],
        mode: "strict-no-docs",
        timestamp: new Date().toISOString()
      });
    }

    const searchQuery = await rewriteQueryWithHistory(message, safeHistory);
    const { sources, pipeline } = await retrieveAdvancedContext(searchQuery, {
      documentIds: Array.isArray(documentIds) ? documentIds : null,
      topK: typeof topK === "number" ? Math.min(Math.max(topK, 1), 8) : 5
    });

    // Strict RAG: do not call the LLM when no relevant chunks were found
    if (sources.length === 0) {
      return res.status(200).json({
        answer: NO_MATCH_MESSAGE,
        sources: [],
        pipeline,
        mode: "strict-no-match",
        timestamp: new Date().toISOString()
      });
    }

    const status = getLlmStatus();
    if (status.configured) {
      try {
        const llmAnswer = await generateLlmResponse({
          message,
          history: safeHistory,
          sources,
          documentNames
        });

        if (llmAnswer) {
          return res.status(200).json({
            answer: llmAnswer,
            sources,
            pipeline,
            rewrittenQuery: searchQuery !== message ? searchQuery : undefined,
            mode: status.provider,
            model: status.model,
            timestamp: new Date().toISOString()
          });
        }
      } catch (llmError) {
        console.error("LLM error:", llmError.message);
        const fallback = generateFallbackAnswer(message, sources);
        return res.status(200).json({
          answer: `*(LLM request failed: ${llmError.message} — showing retrieved excerpts instead)*\n\n${fallback}`,
          sources,
          pipeline,
          mode: "fallback",
          timestamp: new Date().toISOString()
        });
      }
    }

    const answer = generateFallbackAnswer(message, sources);

    return res.status(200).json({
      answer,
      sources,
      pipeline,
      mode: "retrieval-only",
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error("Chat error:", error);

    return res.status(500).json({
      message: "Failed to process chat request"
    });
  }
}

async function handleChatStream(req, res) {
  const { message, documentIds, topK, history } = req.body || {};

  if (!message || typeof message !== "string" || !message.trim()) {
    return res.status(400).json({
      message: "Please provide a message"
    });
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  try {
    const safeHistory = Array.isArray(history) ? history : [];
    const docs = listDocuments();
    const documentNames = docs.map((d) => d.name);
    const status = getLlmStatus();

    if (isSmallTalk(message)) {
      sendSseEvent(res, "sources", { sources: [] });

      if (status.configured) {
        try {
          const fullText = await streamLlmResponse({
            message,
            history: safeHistory,
            sources: [],
            documentNames,
            onToken: (delta) => sendSseEvent(res, "token", { delta })
          });

          if (fullText) {
            sendSseEvent(res, "done", {
              answer: fullText,
              sources: [],
              mode: status.provider,
              model: status.model,
              timestamp: new Date().toISOString()
            });
            return res.end();
          }
        } catch (err) {
          console.warn("LLM stream small-talk fallback:", err.message);
        }
      }

      const reply = buildSmallTalkReply(message);
      sendSseEvent(res, "token", { delta: reply });
      sendSseEvent(res, "done", {
        answer: reply,
        sources: [],
        mode: "local",
        timestamp: new Date().toISOString()
      });
      return res.end();
    }

    // Strict RAG: block non-small-talk questions when no documents are uploaded
    if (docs.length === 0) {
      sendSseEvent(res, "sources", { sources: [] });
      sendSseEvent(res, "token", { delta: NO_DOCS_MESSAGE });
      sendSseEvent(res, "done", {
        answer: NO_DOCS_MESSAGE,
        sources: [],
        mode: "strict-no-docs",
        timestamp: new Date().toISOString()
      });
      return res.end();
    }

    const searchQuery = await rewriteQueryWithHistory(message, safeHistory);
    const { sources, pipeline } = await retrieveAdvancedContext(searchQuery, {
      documentIds: Array.isArray(documentIds) ? documentIds : null,
      topK: typeof topK === "number" ? Math.min(Math.max(topK, 1), 8) : 5
    });

    sendSseEvent(res, "sources", {
      sources,
      pipeline,
      rewrittenQuery: searchQuery !== message ? searchQuery : undefined
    });

    // Strict RAG: do not call the LLM when no relevant chunks were found
    if (sources.length === 0) {
      sendSseEvent(res, "token", { delta: NO_MATCH_MESSAGE });
      sendSseEvent(res, "done", {
        answer: NO_MATCH_MESSAGE,
        sources: [],
        pipeline,
        mode: "strict-no-match",
        timestamp: new Date().toISOString()
      });
      return res.end();
    }

    if (status.configured) {
      try {
        const fullText = await streamLlmResponse({
          message,
          history: safeHistory,
          sources,
          documentNames,
          onToken: (delta) => sendSseEvent(res, "token", { delta })
        });

        if (fullText) {
          sendSseEvent(res, "done", {
            answer: fullText,
            sources,
            pipeline,
            mode: status.provider,
            model: status.model,
            timestamp: new Date().toISOString()
          });
          return res.end();
        }
      } catch (llmError) {
        console.error("LLM stream error:", llmError.message);
        const fallback = `*(LLM request failed: ${llmError.message} — showing retrieved excerpts instead)*\n\n${generateFallbackAnswer(message, sources)}`;
        sendSseEvent(res, "token", { delta: fallback });
        sendSseEvent(res, "done", {
          answer: fallback,
          sources,
          pipeline,
          mode: "fallback",
          timestamp: new Date().toISOString()
        });
        return res.end();
      }
    }

    const answer = generateFallbackAnswer(message, sources);
    sendSseEvent(res, "token", { delta: answer });
    sendSseEvent(res, "done", {
      answer,
      sources,
      pipeline,
      mode: "retrieval-only",
      timestamp: new Date().toISOString()
    });
    return res.end();
  } catch (error) {
    console.error("Chat stream error:", error);
    sendSseEvent(res, "error", { message: "Failed to process chat request" });
    return res.end();
  }
}

module.exports = { handleChat, handleChatStream };
