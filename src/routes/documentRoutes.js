const express = require("express");
const multer = require("multer");

const {
  uploadDocument,
  getDocuments,
  removeDocument
} = require("../controllers/documentController");

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024
  }
});

router.get("/", getDocuments);
router.post("/upload", upload.single("document"), uploadDocument);
router.delete("/:id", removeDocument);

module.exports = router;
