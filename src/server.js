require("dotenv").config();
const path = require("path");
const express = require("express");
const cors = require("cors");
const multer = require("multer");

const documentRoutes = require("./routes/documentRoutes");
const chatRoutes = require("./routes/chatRoutes");
const { getLlmStatus, updateLlmConfig } = require("./services/llmService");

const app = express();

app.use(cors());
app.use(express.json({ limit: "2mb" }));

// Serve the ChatGPT-style RAG UI from /public
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/api/health", (req, res) => {
  res.json({
    message: "RAG backend is running successfully",
    llm: getLlmStatus()
  });
});

app.get("/api/settings/llm", (req, res) => {
  res.json(getLlmStatus());
});

app.post("/api/settings/llm", (req, res) => {
  const status = updateLlmConfig(req.body || {});
  res.json({
    message: "LLM settings updated",
    ...status
  });
});

app.use("/api/documents", documentRoutes);
app.use("/api/chat", chatRoutes);

// Centralized JSON error handler (multer limits, malformed JSON, unexpected errors)
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        message: "File is too large. Maximum allowed size is 10 MB."
      });
    }
    return res.status(400).json({
      message: `Upload error: ${err.message}`
    });
  }

  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({
      message: "Invalid JSON payload"
    });
  }

  console.error("Unhandled server error:", err);
  return res.status(err.status || 500).json({
    message: err.message || "Internal server error"
  });
});

const PORT = process.env.PORT || 5050;

if (require.main === module) {
  const server = app.listen(PORT, (err) => {
    if (err) {
      console.error(`Failed to start server on port ${PORT}:`, err.message);
      process.exit(1);
    }
    console.log(`Server running on http://localhost:${PORT}`);
  });

  server.on("close", () => {
    console.log("Server has closed!");
  });
}

module.exports = app;
