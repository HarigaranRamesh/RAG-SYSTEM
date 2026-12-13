const fs = require("fs");
const path = require("path");

const DEFAULT_STORAGE_PATH = path.join(__dirname, "..", "..", "data", "knowledge-base.json");

function getStoragePath() {
  return process.env.RAG_STORAGE_PATH || DEFAULT_STORAGE_PATH;
}

function loadStoredDocuments() {
  const filePath = getStoragePath();
  try {
    if (!fs.existsSync(filePath)) {
      return [];
    }
    const raw = fs.readFileSync(filePath, "utf-8");
    if (!raw.trim()) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.documents) ? parsed.documents : [];
  } catch (err) {
    console.warn("Could not load persisted knowledge base:", err.message);
    return [];
  }
}

function saveStoredDocuments(documentsList) {
  const filePath = getStoragePath();
  try {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });

    const payload = JSON.stringify(
      {
        version: 1,
        updatedAt: new Date().toISOString(),
        documents: documentsList
      },
      null,
      2
    );

    const tempPath = `${filePath}.tmp`;
    fs.writeFileSync(tempPath, payload, "utf-8");
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    console.warn("Could not persist knowledge base:", err.message);
  }
}

module.exports = {
  getStoragePath,
  loadStoredDocuments,
  saveStoredDocuments
};
