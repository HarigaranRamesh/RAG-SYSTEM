const path = require("path");
const { extractPages } = require("../services/pdfService");
const { splitPagesIntoChunks } = require("../services/chunkService");
const { generateEmbeddings } = require("../services/embeddingService");
const {
  addDocument,
  listDocuments,
  deleteDocument
} = require("../services/ragService");

async function uploadDocument(req, res) {
  try {
    if (!req.file) {
      return res.status(400).json({
        message: "Please upload a PDF, TXT, or Markdown file"
      });
    }

    const ext = path.extname(req.file.originalname || "").toLowerCase();
    const isPdf = req.file.mimetype === "application/pdf" || ext === ".pdf";
    const isText =
      req.file.mimetype.startsWith("text/") || ext === ".txt" || ext === ".md";

    if (!isPdf && !isText) {
      return res.status(400).json({
        message: "Unsupported file type. Please upload a .pdf, .txt, or .md file."
      });
    }

    let extractedText = "";
    let chunks = [];

    if (isPdf) {
      const pages = await extractPages(req.file.buffer);
      extractedText = pages.map((p) => p.text).join("\n\n");
      chunks = splitPagesIntoChunks(pages);
    } else {
      extractedText = req.file.buffer.toString("utf-8");
      chunks = splitPagesIntoChunks([{ page: null, text: extractedText }]);
    }

    if (!extractedText || !extractedText.trim() || chunks.length === 0) {
      return res.status(400).json({
        message: "No readable text could be extracted from this file."
      });
    }

    const rawName = req.file.originalname || "document";
    const decodedName = Buffer.from(rawName, "latin1").toString("utf8");

    const embeddings = await generateEmbeddings(chunks.map((c) => c.content));

    const document = addDocument({
      name: decodedName,
      size: req.file.size,
      text: extractedText,
      chunks,
      embeddings
    });

    const responsePayload = {
      message: "Document processed successfully",
      document,
      totalCharacters: extractedText.length,
      totalChunks: chunks.length,
      embeddedChunks: document.embeddedChunks,
      preview: chunks.slice(0, 2)
    };

    if (req.query && req.query.includeChunks === "true") {
      responsePayload.chunks = chunks;
    }

    return res.status(200).json(responsePayload);
  } catch (error) {
    console.error("Upload error:", error);

    return res.status(500).json({
      message: "Document processing failed"
    });
  }
}

function getDocuments(req, res) {
  return res.status(200).json({
    documents: listDocuments()
  });
}

function removeDocument(req, res) {
  const { id } = req.params;
  const deleted = deleteDocument(id);

  if (!deleted) {
    return res.status(404).json({
      message: "Document not found"
    });
  }

  return res.status(200).json({
    message: "Document removed",
    id
  });
}

module.exports = { uploadDocument, getDocuments, removeDocument };
