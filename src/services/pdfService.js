const pdf = require("pdf-parse");

async function extractPages(buffer) {
  const pages = [];

  const options = {
    pagerender: async (pageData) => {
      const textContent = await pageData.getTextContent({
        normalizeWhitespace: false,
        disableCombineTextItems: false
      });

      let lastY;
      let pageText = "";

      for (const item of textContent.items) {
        if (lastY === item.transform[5] || lastY === undefined) {
          pageText += item.str;
        } else {
          pageText += `\n${item.str}`;
        }
        lastY = item.transform[5];
      }

      const cleaned = pageText.trim();
      pages.push({
        page: pages.length + 1,
        text: cleaned
      });

      return cleaned;
    }
  };

  const data = await pdf(buffer, options);

  if (pages.length === 0 && data && data.text) {
    return [{ page: 1, text: data.text.trim() }];
  }

  return pages.filter((p) => p.text.length > 0);
}

async function extractText(buffer) {
  const pages = await extractPages(buffer);
  return pages.map((p) => p.text).join("\n\n");
}

module.exports = { extractText, extractPages };
