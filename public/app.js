(() => {
  const STORAGE_KEY = "rag_chat_conversations_v1";
  const THEME_KEY = "rag_chat_theme";

  const state = {
    documents: [],
    selectedDocIds: new Set(),
    conversations: [],
    activeConversationId: null,
    isSending: false,
    abortController: null,
    chatSearchQuery: ""
  };

  // DOM references
  const appShell = document.getElementById("appShell");
  const sidebarBackdrop = document.getElementById("sidebarBackdrop");
  const closeSidebarBtn = document.getElementById("closeSidebarBtn");
  const openSidebarBtn = document.getElementById("openSidebarBtn");
  const newChatBtn = document.getElementById("newChatBtn");
  const fileInput = document.getElementById("fileInput");
  const uploadDropzone = document.getElementById("uploadDropzone");
  const attachBtn = document.getElementById("attachBtn");
  const docList = document.getElementById("docList");
  const docCountBadge = document.getElementById("docCountBadge");
  const activeDocsPill = document.getElementById("activeDocsPill");
  const activeDocsLabel = document.getElementById("activeDocsLabel");
  const chatHistory = document.getElementById("chatHistory");
  const chatSearchInput = document.getElementById("chatSearchInput");
  const exportChatBtn = document.getElementById("exportChatBtn");
  const scrollBottomBtn = document.getElementById("scrollBottomBtn");
  const serverStatus = document.getElementById("serverStatus");
  const themeToggleBtn = document.getElementById("themeToggleBtn");
  const chatScroll = document.getElementById("chatScroll");
  const welcomeScreen = document.getElementById("welcomeScreen");
  const messagesContainer = document.getElementById("messagesContainer");
  const suggestionGrid = document.getElementById("suggestionGrid");
  const chatForm = document.getElementById("chatForm");
  const messageInput = document.getElementById("messageInput");
  const sendBtn = document.getElementById("sendBtn");
  const stopBtn = document.getElementById("stopBtn");
  const toastContainer = document.getElementById("toastContainer");
  const openSettingsBtn = document.getElementById("openSettingsBtn");
  const modelTagLabel = document.getElementById("modelTagLabel");
  const settingsModal = document.getElementById("settingsModal");
  const closeSettingsBtn = document.getElementById("closeSettingsBtn");
  const cancelSettingsBtn = document.getElementById("cancelSettingsBtn");
  const settingsForm = document.getElementById("settingsForm");
  const providerSelect = document.getElementById("providerSelect");
  const apiKeyField = document.getElementById("apiKeyField");
  const apiKeyInput = document.getElementById("apiKeyInput");
  const modelField = document.getElementById("modelField");
  const modelInput = document.getElementById("modelInput");
  const ollamaUrlField = document.getElementById("ollamaUrlField");
  const ollamaUrlInput = document.getElementById("ollamaUrlInput");

  // Utilities
  function generateId() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatMarkdown(text) {
    // Extract fenced code blocks first so their contents aren't altered
    const codeBlocks = [];
    const withPlaceholders = text.replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length;
      const safeLang = escapeHtml((lang || "code").trim());
      const trimmedCode = code.replace(/\n$/, "");
      codeBlocks.push(
        `<div class="code-block-wrap">` +
          `<div class="code-block-header">` +
            `<span class="code-lang">${safeLang}</span>` +
            `<button type="button" class="code-copy-btn">Copy code</button>` +
          `</div>` +
          `<pre><code>${escapeHtml(trimmedCode)}</code></pre>` +
        `</div>`
      );
      return `@@CODEBLOCK_${idx}@@`;
    });

    const escaped = escapeHtml(withPlaceholders);
    const blocks = escaped.split(/\n{2,}/);

    const rendered = blocks
      .map((block) => {
        const trimmed = block.trim();
        if (/^@@CODEBLOCK_\d+@@$/.test(trimmed)) {
          return trimmed;
        }

        const lines = block.split("\n");

        // Markdown tables
        if (
          lines.length >= 2 &&
          lines[0].includes("|") &&
          /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[1])
        ) {
          const parseRow = (line) =>
            line
              .trim()
              .replace(/^\|/, "")
              .replace(/\|$/, "")
              .split("|")
              .map((cell) => cell.trim());

          const headers = parseRow(lines[0]);
          const bodyRows = lines.slice(2).filter((l) => l.includes("|")).map(parseRow);
          const thead = `<thead><tr>${headers
            .map((h) => `<th>${applyInlineMarkdown(h)}</th>`)
            .join("")}</tr></thead>`;
          const tbody = `<tbody>${bodyRows
            .map(
              (row) =>
                `<tr>${row.map((c) => `<td>${applyInlineMarkdown(c)}</td>`).join("")}</tr>`
            )
            .join("")}</tbody>`;
          return `<div class="table-scroll"><table>${thead}${tbody}</table></div>`;
        }

        if (lines.every((l) => l.trim().startsWith("&gt;"))) {
          const inner = lines.map((l) => l.replace(/^\s*&gt;\s?/, "")).join("<br />");
          return `<blockquote>${applyInlineMarkdown(inner)}</blockquote>`;
        }

        if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
          const items = lines
            .map((l) => `<li>${applyInlineMarkdown(l.replace(/^\s*[-*]\s+/, ""))}</li>`)
            .join("");
          return `<ul>${items}</ul>`;
        }

        if (lines.every((l) => /^\s*\d+\.\s+/.test(l))) {
          const items = lines
            .map((l) => `<li>${applyInlineMarkdown(l.replace(/^\s*\d+\.\s+/, ""))}</li>`)
            .join("");
          return `<ol>${items}</ol>`;
        }

        if (lines.length === 1 && /^#{1,3}\s+/.test(trimmed)) {
          const level = trimmed.match(/^(#{1,3})\s+/)[1].length;
          return `<h${level}>${applyInlineMarkdown(trimmed.replace(/^#{1,3}\s+/, ""))}</h${level}>`;
        }

        return `<p>${applyInlineMarkdown(lines.join("<br />"))}</p>`;
      })
      .join("");

    return rendered.replace(/@@CODEBLOCK_(\d+)@@/g, (_, idx) => codeBlocks[Number(idx)] || "");
  }

  function applyInlineMarkdown(str) {
    return str
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");
  }

  function showToast(message, type = "info") {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    toastContainer.appendChild(el);

    setTimeout(() => {
      el.remove();
    }, 3400);
  }

  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  // Persistence
  function loadConversations() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        state.conversations = JSON.parse(raw);
      }
    } catch {
      state.conversations = [];
    }

    if (state.conversations.length === 0) {
      createNewConversation(false);
    } else {
      state.activeConversationId = state.conversations[0].id;
    }
  }

  function saveConversations() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.conversations));
    } catch {
      // Ignore storage quota errors
    }
  }

  function getActiveConversation() {
    return state.conversations.find((c) => c.id === state.activeConversationId) || null;
  }

  function createNewConversation(render = true) {
    const conv = {
      id: generateId(),
      title: "New chat",
      messages: [],
      createdAt: new Date().toISOString()
    };
    state.conversations.unshift(conv);
    state.activeConversationId = conv.id;
    saveConversations();

    if (render) {
      renderChatHistory();
      renderMessages();
      messageInput.focus();
    }
  }

  function deleteConversation(id) {
    state.conversations = state.conversations.filter((c) => c.id !== id);
    if (state.conversations.length === 0) {
      createNewConversation(false);
    } else if (state.activeConversationId === id) {
      state.activeConversationId = state.conversations[0].id;
    }
    saveConversations();
    renderChatHistory();
    renderMessages();
  }

  // Theme
  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY) || "dark";
    document.documentElement.setAttribute("data-theme", saved);
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem(THEME_KEY, next);
  }

  // Backend API calls
  async function checkServerHealth() {
    const statusText = serverStatus.querySelector(".status-text");
    try {
      const res = await fetch("/api/health");
      if (!res.ok) throw new Error();
      const data = await res.json();
      serverStatus.classList.remove("offline");
      serverStatus.classList.add("online");
      statusText.textContent = "Backend online";
      if (data.llm) {
        updateLlmBadge(data.llm);
      }
    } catch {
      serverStatus.classList.remove("online");
      serverStatus.classList.add("offline");
      statusText.textContent = "Backend offline";
    }
  }

  function updateLlmBadge(llm) {
    if (llm && llm.configured) {
      openSettingsBtn.classList.add("connected");
      modelTagLabel.textContent = llm.model || llm.provider;
    } else {
      openSettingsBtn.classList.remove("connected");
      modelTagLabel.textContent = "Connect LLM";
    }
  }

  function syncProviderFields() {
    const p = providerSelect.value;
    apiKeyField.hidden = p === "ollama" || p === "none";
    modelField.hidden = p === "none";
    ollamaUrlField.hidden = p !== "ollama";

    if (p === "gemini") {
      modelInput.placeholder = "gemini-2.5-flash";
      if (!modelInput.value || modelInput.value === "gpt-4o-mini" || modelInput.value === "llama3.2") {
        modelInput.value = "gemini-2.5-flash";
      }
    } else if (p === "openai") {
      modelInput.placeholder = "gpt-4o-mini";
      if (!modelInput.value || modelInput.value === "gemini-2.5-flash" || modelInput.value === "llama3.2") {
        modelInput.value = "gpt-4o-mini";
      }
    } else if (p === "ollama") {
      modelInput.placeholder = "llama3.2";
      if (!modelInput.value || modelInput.value === "gemini-2.5-flash" || modelInput.value === "gpt-4o-mini") {
        modelInput.value = "llama3.2";
      }
    }
  }

  async function openSettingsModal() {
    try {
      const res = await fetch("/api/settings/llm");
      if (res.ok) {
        const llm = await res.json();
        providerSelect.value = llm.provider === "none" ? "gemini" : llm.provider;
        modelInput.value = llm.model || "";
        ollamaUrlInput.value = llm.ollamaUrl || "http://localhost:11434";
      }
    } catch {
      // ignore
    }
    apiKeyInput.value = "";
    syncProviderFields();
    settingsModal.hidden = false;
  }

  function closeSettingsModal() {
    settingsModal.hidden = true;
  }

  async function fetchDocuments() {
    try {
      const res = await fetch("/api/documents");
      if (!res.ok) throw new Error();
      const data = await res.json();
      const prevIds = new Set(state.documents.map((d) => d.id));
      state.documents = data.documents || [];

      for (const doc of state.documents) {
        if (!prevIds.has(doc.id)) {
          state.selectedDocIds.add(doc.id);
        }
      }

      // Prune removed doc IDs
      const currentIds = new Set(state.documents.map((d) => d.id));
      for (const id of Array.from(state.selectedDocIds)) {
        if (!currentIds.has(id)) state.selectedDocIds.delete(id);
      }

      renderDocuments();
    } catch {
      renderDocuments();
    }
  }

  async function uploadFiles(files) {
    if (!files || files.length === 0) return;

    for (const file of files) {
      const formData = new FormData();
      formData.append("document", file);

      showToast(`Uploading ${file.name}…`);

      try {
        const res = await fetch("/api/documents/upload", {
          method: "POST",
          body: formData
        });
        const data = await res.json();

        if (!res.ok) {
          throw new Error(data.message || "Upload failed");
        }

        if (data.document) {
          state.selectedDocIds.add(data.document.id);
        }

        const embedNote = data.embeddedChunks > 0 ? " · semantic" : "";
        showToast(
          `Indexed "${file.name}" (${data.totalChunks} chunks${embedNote})`,
          "success"
        );
        await fetchDocuments();
      } catch (err) {
        showToast(err.message || `Failed to upload ${file.name}`, "error");
      }
    }
  }

  async function deleteDoc(id, name) {
    try {
      const res = await fetch(`/api/documents/${encodeURIComponent(id)}`, {
        method: "DELETE"
      });
      if (!res.ok) throw new Error("Failed to remove document");
      state.selectedDocIds.delete(id);
      showToast(`Removed "${name}"`);
      await fetchDocuments();
    } catch (err) {
      showToast(err.message || "Could not remove document", "error");
    }
  }

  // Rendering
  function renderDocuments() {
    docCountBadge.textContent = String(state.documents.length);

    const activeCount = state.selectedDocIds.size;
    activeDocsLabel.textContent =
      activeCount === 1 ? "1 doc active" : `${activeCount} docs active`;
    activeDocsPill.classList.toggle("has-docs", activeCount > 0);

    if (state.documents.length === 0) {
      docList.innerHTML = `<div class="doc-empty">No documents uploaded yet.</div>`;
      return;
    }

    docList.innerHTML = "";

    for (const doc of state.documents) {
      const item = document.createElement("div");
      item.className = "doc-item";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "doc-checkbox";
      checkbox.checked = state.selectedDocIds.has(doc.id);
      checkbox.title = "Include in RAG search";
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          state.selectedDocIds.add(doc.id);
        } else {
          state.selectedDocIds.delete(doc.id);
        }
        renderDocuments();
      });

      const info = document.createElement("div");
      info.className = "doc-info";
      info.innerHTML = `
        <span class="doc-name" title="${escapeHtml(doc.name)}">${escapeHtml(doc.name)}</span>
        <span class="doc-meta">${doc.totalChunks} chunks · ${formatBytes(doc.size)}</span>
      `;

      const delBtn = document.createElement("button");
      delBtn.className = "doc-delete-btn";
      delBtn.title = "Remove document";
      delBtn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
          <path d="M10 11v6M14 11v6"></path>
        </svg>
      `;
      delBtn.addEventListener("click", () => deleteDoc(doc.id, doc.name));

      item.append(checkbox, info, delBtn);
      docList.appendChild(item);
    }
  }

  function startInlineRename(conv, itemEl, titleEl) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "chat-rename-input";
    input.value = conv.title;

    const commit = () => {
      const next = input.value.trim();
      if (next) {
        conv.title = next;
        saveConversations();
      }
      renderChatHistory();
    };

    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commit();
      } else if (e.key === "Escape") {
        renderChatHistory();
      }
    });

    titleEl.replaceWith(input);
    input.focus();
    input.select();
  }

  function renderChatHistory() {
    chatHistory.innerHTML = "";

    const q = state.chatSearchQuery.trim().toLowerCase();
    const filtered = q
      ? state.conversations.filter(
          (c) =>
            c.title.toLowerCase().includes(q) ||
            c.messages.some((m) => (m.content || "").toLowerCase().includes(q))
        )
      : state.conversations;

    if (filtered.length === 0) {
      chatHistory.innerHTML = `<div class="doc-empty">No matching chats.</div>`;
      return;
    }

    for (const conv of filtered) {
      const item = document.createElement("div");
      item.className = `chat-history-item ${
        conv.id === state.activeConversationId ? "active" : ""
      }`;

      const title = document.createElement("span");
      title.className = "chat-history-title";
      title.textContent = conv.title;
      title.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        startInlineRename(conv, item, title);
      });

      const actions = document.createElement("div");
      actions.className = "chat-item-actions";

      const renameBtn = document.createElement("button");
      renameBtn.className = "chat-rename-btn";
      renameBtn.title = "Rename chat";
      renameBtn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h9"></path>
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
        </svg>
      `;
      renameBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        startInlineRename(conv, item, title);
      });

      const delBtn = document.createElement("button");
      delBtn.className = "chat-delete-btn";
      delBtn.title = "Delete chat";
      delBtn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      `;
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        deleteConversation(conv.id);
      });

      actions.append(renameBtn, delBtn);

      item.addEventListener("click", () => {
        state.activeConversationId = conv.id;
        renderChatHistory();
        renderMessages();
        if (window.innerWidth <= 768) {
          appShell.classList.add("sidebar-collapsed");
        }
      });

      item.append(title, actions);
      chatHistory.appendChild(item);
    }
  }

  function renderMessages() {
    const conv = getActiveConversation();
    const hasMessages = conv && conv.messages.length > 0;

    welcomeScreen.hidden = hasMessages;
    messagesContainer.hidden = !hasMessages;

    if (!hasMessages) {
      messagesContainer.innerHTML = "";
      updateScrollBottomButton();
      return;
    }

    messagesContainer.innerHTML = "";

    conv.messages.forEach((msg, index) => {
      const isLast = index === conv.messages.length - 1;
      messagesContainer.appendChild(createMessageElement(msg, index, isLast));
    });

    scrollToBottom();
  }

  function openUserInlineEdit(row, body, msg, msgIndex) {
    if (state.isSending) return;
    row.innerHTML = "";

    const box = document.createElement("div");
    box.className = "inline-edit-box";

    const textarea = document.createElement("textarea");
    textarea.className = "inline-edit-textarea";
    textarea.value = msg.content;

    const actions = document.createElement("div");
    actions.className = "inline-edit-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-secondary";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => renderMessages());

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "btn-primary";
    saveBtn.textContent = "Save & Submit";
    saveBtn.addEventListener("click", () => {
      const updated = textarea.value.trim();
      if (!updated) return;
      const conv = getActiveConversation();
      if (!conv) return;
      // Truncate from this user message onward and re-send
      conv.messages = conv.messages.slice(0, msgIndex);
      saveConversations();
      sendMessage(updated);
    });

    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        saveBtn.click();
      } else if (e.key === "Escape") {
        renderMessages();
      }
    });

    actions.append(cancelBtn, saveBtn);
    box.append(textarea, actions);
    row.appendChild(box);
    textarea.focus();
  }

  function regenerateLastResponse() {
    if (state.isSending) return;
    const conv = getActiveConversation();
    if (!conv || conv.messages.length < 2) return;

    // Find the last user message
    let lastUserIdx = -1;
    for (let i = conv.messages.length - 1; i >= 0; i--) {
      if (conv.messages[i].role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx === -1) return;

    const lastPrompt = conv.messages[lastUserIdx].content;
    conv.messages = conv.messages.slice(0, lastUserIdx);
    saveConversations();
    sendMessage(lastPrompt);
  }

  function exportActiveChat() {
    const conv = getActiveConversation();
    if (!conv || conv.messages.length === 0) {
      showToast("Nothing to export in this chat yet", "info");
      return;
    }

    const mdLines = [`# ${conv.title}`, ""];
    for (const m of conv.messages) {
      if (m.loading) continue;
      mdLines.push(m.role === "user" ? "## You" : "## DocuMind");
      mdLines.push("");
      mdLines.push(m.content || "");
      mdLines.push("");
    }

    const blob = new Blob([mdLines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeName = (conv.title || "documind-chat")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    a.href = url;
    a.download = `${safeName || "documind-chat"}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("Chat exported as Markdown", "success");
  }

  let speakingMsgId = null;

  function formatMessageTimestamp(iso) {
    const date = iso ? new Date(iso) : new Date();
    if (Number.isNaN(date.getTime())) return "Just now";

    const now = new Date();
    const timeStr = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

    const isSameDay = (a, b) =>
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate();

    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);

    if (isSameDay(date, now)) return `Today, ${timeStr}`;
    if (isSameDay(date, yesterday)) return `Yesterday, ${timeStr}`;
    const dateStr = date.toLocaleDateString([], { month: "short", day: "numeric" });
    return `${dateStr}, ${timeStr}`;
  }

  function stripMarkdownForSpeech(text) {
    return (text || "")
      .replace(/```[\s\S]*?```/g, " code block ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_#>~-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function toggleSpeakMessage(msg, btn) {
    if (!("speechSynthesis" in window)) {
      showToast("Read aloud is not supported in this browser", "error");
      return;
    }

    if (speakingMsgId === msg.id) {
      window.speechSynthesis.cancel();
      speakingMsgId = null;
      btn.classList.remove("speaking");
      return;
    }

    window.speechSynthesis.cancel();
    document.querySelectorAll(".msg-icon-btn.speaking").forEach((el) => {
      el.classList.remove("speaking");
    });

    const plain = stripMarkdownForSpeech(msg.content);
    if (!plain) return;

    const utterance = new SpeechSynthesisUtterance(plain);
    speakingMsgId = msg.id;
    btn.classList.add("speaking");

    utterance.onend = () => {
      speakingMsgId = null;
      btn.classList.remove("speaking");
    };
    utterance.onerror = () => {
      speakingMsgId = null;
      btn.classList.remove("speaking");
    };

    window.speechSynthesis.speak(utterance);
  }

  async function shareMessage(msg) {
    const text = msg.content || "";
    if (navigator.share) {
      try {
        await navigator.share({ title: "DocuMind Response", text });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast("Response copied to clipboard for sharing", "success");
    } catch {
      showToast("Could not share response", "error");
    }
  }

  function retryFromMessage(msgIndex) {
    if (state.isSending) return;
    const conv = getActiveConversation();
    if (!conv) return;

    let userIdx = -1;
    for (let i = msgIndex - 1; i >= 0; i--) {
      if (conv.messages[i].role === "user") {
        userIdx = i;
        break;
      }
    }
    if (userIdx === -1) return;

    const prompt = conv.messages[userIdx].content;
    conv.messages = conv.messages.slice(0, userIdx);
    saveConversations();
    sendMessage(prompt);
  }

  function branchInNewChat(msgIndex) {
    const conv = getActiveConversation();
    if (!conv) return;

    const clonedMessages = conv.messages.slice(0, msgIndex + 1).map((m) => ({
      ...m,
      id: generateId(),
      loading: false
    }));

    const baseTitle = conv.title.replace(/^Branch · /, "");
    const branched = {
      id: generateId(),
      title: `Branch · ${baseTitle}`.slice(0, 42),
      messages: clonedMessages,
      createdAt: new Date().toISOString()
    };

    state.conversations.unshift(branched);
    state.activeConversationId = branched.id;
    saveConversations();
    renderChatHistory();
    renderMessages();
    showToast("Branched into a new chat", "success");
  }

  function closeAllMessagePopovers() {
    document.querySelectorAll(".msg-popover").forEach((el) => {
      el.hidden = true;
    });
    document.querySelectorAll(".msg-more-btn.active").forEach((el) => {
      el.classList.remove("active");
    });
  }

  function createMessageElement(msg, msgIndex = 0, isLast = false) {
    const row = document.createElement("div");
    row.className = `message-row ${msg.role}`;
    if (msg.id) {
      row.dataset.msgId = msg.id;
    }

    if (msg.role === "assistant") {
      const avatar = document.createElement("div");
      avatar.className = "message-avatar";
      avatar.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3l1.912 5.813a2 2 0 0 0 1.275 1.275L21 12l-5.813 1.912a2 2 0 0 0-1.275 1.275L12 21l-1.912-5.813a2 2 0 0 0-1.275-1.275L3 12l5.813-1.912a2 2 0 0 0 1.275-1.275L12 3z"></path>
        </svg>
      `;
      row.appendChild(avatar);
    }

    const body = document.createElement("div");
    body.className = "message-body";

    if (msg.role === "user") {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "user-edit-btn";
      editBtn.title = "Edit message";
      editBtn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h9"></path>
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
        </svg>
      `;
      editBtn.addEventListener("click", () => openUserInlineEdit(row, body, msg, msgIndex));
      row.appendChild(editBtn);

      body.textContent = msg.content;
    } else if (msg.loading) {
      body.innerHTML = `<div class="thinking-dots"><span></span><span></span><span></span></div>`;
    } else {
      const contentDiv = document.createElement("div");
      contentDiv.className = "assistant-content";
      contentDiv.innerHTML = formatMarkdown(msg.content);
      body.appendChild(contentDiv);

      const actions = document.createElement("div");
      actions.className = "message-actions";

      const COPY_ICON = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
        </svg>
      `;
      const CHECK_ICON = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      `;

      // Copy icon button
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "msg-icon-btn";
      copyBtn.title = "Copy";
      copyBtn.setAttribute("aria-label", "Copy");
      copyBtn.innerHTML = COPY_ICON;
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(msg.content);
          copyBtn.innerHTML = CHECK_ICON;
          setTimeout(() => {
            copyBtn.innerHTML = COPY_ICON;
          }, 1500);
        } catch {
          showToast("Could not copy to clipboard", "error");
        }
      });

      // Good response (thumbs up)
      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = `msg-icon-btn ${msg.feedback === "up" ? "active-up" : ""}`;
      upBtn.title = "Good response";
      upBtn.setAttribute("aria-label", "Good response");
      upBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path>
        </svg>
      `;
      upBtn.addEventListener("click", () => {
        msg.feedback = msg.feedback === "up" ? null : "up";
        saveConversations();
        renderMessages();
      });

      // Bad response (thumbs down)
      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = `msg-icon-btn ${msg.feedback === "down" ? "active-down" : ""}`;
      downBtn.title = "Bad response";
      downBtn.setAttribute("aria-label", "Bad response");
      downBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"></path>
        </svg>
      `;
      downBtn.addEventListener("click", () => {
        msg.feedback = msg.feedback === "down" ? null : "down";
        saveConversations();
        renderMessages();
      });

      // Read aloud (speaker)
      const speakBtn = document.createElement("button");
      speakBtn.type = "button";
      speakBtn.className = `msg-icon-btn ${speakingMsgId === msg.id ? "speaking" : ""}`;
      speakBtn.title = "Read aloud";
      speakBtn.setAttribute("aria-label", "Read aloud");
      speakBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
        </svg>
      `;
      speakBtn.addEventListener("click", () => toggleSpeakMessage(msg, speakBtn));

      // Share button
      const shareBtn = document.createElement("button");
      shareBtn.type = "button";
      shareBtn.className = "msg-icon-btn";
      shareBtn.title = "Share";
      shareBtn.setAttribute("aria-label", "Share");
      shareBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path>
          <polyline points="16 6 12 2 8 6"></polyline>
          <line x1="12" y1="2" x2="12" y2="15"></line>
        </svg>
      `;
      shareBtn.addEventListener("click", () => shareMessage(msg));

      // More (...) menu with Timestamp, Retry, Branch in new chat
      const moreWrap = document.createElement("div");
      moreWrap.className = "msg-more-wrap";

      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "msg-icon-btn msg-more-btn";
      moreBtn.title = "More actions";
      moreBtn.setAttribute("aria-label", "More actions");
      moreBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="5" cy="12" r="1.8"></circle>
          <circle cx="12" cy="12" r="1.8"></circle>
          <circle cx="19" cy="12" r="1.8"></circle>
        </svg>
      `;

      const popover = document.createElement("div");
      popover.className = "msg-popover";
      popover.hidden = true;

      const timeEl = document.createElement("div");
      timeEl.className = "msg-popover-time";
      timeEl.textContent = formatMessageTimestamp(msg.timestamp);

      const retryItem = document.createElement("button");
      retryItem.type = "button";
      retryItem.className = "msg-popover-item";
      retryItem.innerHTML = `
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="23 4 23 10 17 10"></polyline>
          <polyline points="1 20 1 14 7 14"></polyline>
          <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
        </svg>
        <span>Retry</span>
      `;
      retryItem.addEventListener("click", (e) => {
        e.stopPropagation();
        closeAllMessagePopovers();
        retryFromMessage(msgIndex);
      });

      const branchItem = document.createElement("button");
      branchItem.type = "button";
      branchItem.className = "msg-popover-item";
      branchItem.innerHTML = `
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="6" y1="3" x2="6" y2="15"></line>
          <circle cx="18" cy="6" r="3"></circle>
          <circle cx="6" cy="18" r="3"></circle>
          <path d="M18 9a9 9 0 0 1-9 9"></path>
        </svg>
        <span>Branch in new chat</span>
      `;
      branchItem.addEventListener("click", (e) => {
        e.stopPropagation();
        closeAllMessagePopovers();
        branchInNewChat(msgIndex);
      });

      popover.append(timeEl, retryItem, branchItem);
      moreWrap.append(moreBtn, popover);

      moreBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const willOpen = popover.hidden;
        closeAllMessagePopovers();
        if (willOpen) {
          popover.hidden = false;
          moreBtn.classList.add("active");
        }
      });

      actions.append(copyBtn, upBtn, downBtn, speakBtn, shareBtn, moreWrap);

      if (msg.sources && msg.sources.length > 0) {
        const sourcesToggle = document.createElement("button");
        sourcesToggle.className = "action-chip";
        sourcesToggle.textContent = `Sources (${msg.sources.length})`;

        const drawer = document.createElement("div");
        drawer.className = "sources-drawer";
        drawer.hidden = true;

        if (msg.pipeline) {
          const metaParts = [`Confidence: ${msg.pipeline.confidence || "medium"}`];
          if (msg.pipeline.expandedQueries && msg.pipeline.expandedQueries.length > 1) {
            metaParts.push(`${msg.pipeline.expandedQueries.length} queries (RRF)`);
          }
          if (msg.pipeline.reranked) {
            metaParts.push("LLM reranked");
          }
          if (msg.pipeline.correctiveRetry) {
            metaParts.push("Corrective retry");
          }
          const summaryBar = document.createElement("div");
          summaryBar.className = "source-card";
          summaryBar.innerHTML = `<div class="source-header"><span>Advanced RAG Pipeline</span><span class="source-score">${escapeHtml(metaParts.join(" · "))}</span></div>`;
          drawer.appendChild(summaryBar);
        }

        for (const src of msg.sources) {
          const card = document.createElement("div");
          card.className = "source-card";
          const locParts = [];
          if (src.page) locParts.push(`Page ${src.page}`);
          if (src.metadata && src.metadata.section) locParts.push(src.metadata.section);
          locParts.push(`Chunk #${src.chunkIndex + 1}`);
          const loc = locParts.join(" · ");
          const badge = src.matchType ? `${src.matchType} · ${src.score}` : `score ${src.score}`;
          card.innerHTML = `
            <div class="source-header">
              <span>${escapeHtml(src.documentName)} · ${escapeHtml(loc)}</span>
              <span class="source-score">${escapeHtml(badge)}</span>
            </div>
            <div class="source-text">${escapeHtml(src.content)}</div>
          `;
          drawer.appendChild(card);
        }

        sourcesToggle.addEventListener("click", () => {
          drawer.hidden = !drawer.hidden;
          sourcesToggle.textContent = drawer.hidden
            ? `Sources (${msg.sources.length})`
            : `Hide sources (${msg.sources.length})`;
        });

        actions.appendChild(sourcesToggle);
        body.appendChild(actions);
        body.appendChild(drawer);
      } else {
        body.appendChild(actions);
      }
    }

    row.appendChild(body);
    return row;
  }

  function scrollToBottom(smooth = false) {
    chatScroll.scrollTo({
      top: chatScroll.scrollHeight,
      behavior: smooth ? "smooth" : "auto"
    });
    updateScrollBottomButton();
  }

  function updateScrollBottomButton() {
    const distanceFromBottom =
      chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight;
    scrollBottomBtn.hidden = distanceFromBottom < 140;
  }

  function stopGenerating() {
    if (state.abortController) {
      state.abortController.abort();
    }
  }

  function setSendingUi(isSending) {
    state.isSending = isSending;
    sendBtn.hidden = isSending;
    stopBtn.hidden = !isSending;
    updateSendButton();
  }

  // Send Message
  async function sendMessage(text) {
    const trimmed = text.trim();
    if (!trimmed || state.isSending) return;

    const conv = getActiveConversation();
    if (!conv) return;

    const controller = new AbortController();
    state.abortController = controller;
    setSendingUi(true);

    if (conv.messages.length === 0) {
      conv.title = trimmed.length > 38 ? `${trimmed.slice(0, 38)}…` : trimmed;
    }

    conv.messages.push({
      id: generateId(),
      role: "user",
      content: trimmed,
      timestamp: new Date().toISOString()
    });

    const placeholder = {
      id: generateId(),
      role: "assistant",
      content: "",
      loading: true,
      timestamp: new Date().toISOString()
    };
    conv.messages.push(placeholder);

    messageInput.value = "";
    autoResizeTextarea();
    renderChatHistory();
    renderMessages();

    try {
      const history = conv.messages
        .filter((m) => !m.loading && m !== placeholder)
        .slice(0, -1)
        .slice(-8)
        .map((m) => ({ role: m.role, content: m.content }));

      const res = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          message: trimmed,
          documentIds: Array.from(state.selectedDocIds),
          history
        })
      });

      const contentType = res.headers.get("content-type") || "";
      if (!res.ok) {
        const errData = contentType.includes("application/json")
          ? await res.json().catch(() => ({}))
          : {};
        throw new Error(errData.message || "Chat request failed");
      }

      if (contentType.includes("text/event-stream") && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let sseBuffer = "";
        let currentEvent = "message";

        const updateStreamingDom = () => {
          const rowEl = messagesContainer.querySelector(`[data-msg-id="${placeholder.id}"]`);
          if (!rowEl) return;
          const bodyEl = rowEl.querySelector(".message-body");
          if (!bodyEl) return;
          let contentDiv = bodyEl.querySelector(".assistant-content");
          if (!contentDiv) {
            bodyEl.innerHTML = "";
            contentDiv = document.createElement("div");
            contentDiv.className = "assistant-content";
            bodyEl.appendChild(contentDiv);
          }
          contentDiv.innerHTML = formatMarkdown(placeholder.content);
          scrollToBottom();
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });

          const lines = sseBuffer.split("\n");
          sseBuffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trimEnd();
            if (line.startsWith("event:")) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              const payloadStr = line.slice(5).trim();
              if (!payloadStr) continue;
              let payload;
              try {
                payload = JSON.parse(payloadStr);
              } catch {
                continue;
              }

              if (currentEvent === "sources") {
                placeholder.sources = payload.sources || [];
                if (payload.pipeline) placeholder.pipeline = payload.pipeline;
              } else if (currentEvent === "token") {
                placeholder.loading = false;
                placeholder.content += payload.delta || "";
                updateStreamingDom();
              } else if (currentEvent === "done") {
                placeholder.loading = false;
                if (typeof payload.answer === "string" && payload.answer.length > 0) {
                  placeholder.content = payload.answer;
                }
                if (Array.isArray(payload.sources)) {
                  placeholder.sources = payload.sources;
                }
                if (payload.pipeline) {
                  placeholder.pipeline = payload.pipeline;
                }
              } else if (currentEvent === "error") {
                throw new Error(payload.message || "Stream error");
              }
            }
          }
        }
        placeholder.loading = false;
      } else {
        const data = await res.json();
        placeholder.loading = false;
        placeholder.content = data.answer;
        placeholder.sources = data.sources || [];
      }
    } catch (err) {
      placeholder.loading = false;
      if (err && err.name === "AbortError") {
        if (!placeholder.content) {
          placeholder.content = "*Generation stopped.*";
        }
      } else {
        placeholder.content = `Sorry, something went wrong: **${err.message || "Unable to reach the RAG backend"}**`;
        placeholder.sources = [];
      }
    } finally {
      state.abortController = null;
      setSendingUi(false);
      saveConversations();
      renderMessages();
      messageInput.focus();
    }
  }

  function autoResizeTextarea() {
    messageInput.style.height = "auto";
    messageInput.style.height = `${Math.min(messageInput.scrollHeight, 180)}px`;
  }

  function updateSendButton() {
    sendBtn.disabled = state.isSending || messageInput.value.trim().length === 0;
  }

  // Event Listeners
  closeSidebarBtn.addEventListener("click", () => {
    appShell.classList.add("sidebar-collapsed");
  });

  openSidebarBtn.addEventListener("click", () => {
    appShell.classList.remove("sidebar-collapsed");
  });

  sidebarBackdrop.addEventListener("click", () => {
    appShell.classList.add("sidebar-collapsed");
  });

  newChatBtn.addEventListener("click", () => createNewConversation(true));
  themeToggleBtn.addEventListener("click", toggleTheme);

  attachBtn.addEventListener("click", () => fileInput.click());

  fileInput.addEventListener("change", async () => {
    await uploadFiles(fileInput.files);
    fileInput.value = "";
  });

  // Drag & Drop upload
  ["dragenter", "dragover"].forEach((eventName) => {
    uploadDropzone.addEventListener(eventName, (e) => {
      e.preventDefault();
      uploadDropzone.classList.add("drag-over");
    });
  });

  ["dragleave", "drop"].forEach((eventName) => {
    uploadDropzone.addEventListener(eventName, (e) => {
      e.preventDefault();
      uploadDropzone.classList.remove("drag-over");
    });
  });

  uploadDropzone.addEventListener("drop", async (e) => {
    if (e.dataTransfer && e.dataTransfer.files) {
      await uploadFiles(e.dataTransfer.files);
    }
  });

  // Suggestion cards
  suggestionGrid.addEventListener("click", (e) => {
    const card = e.target.closest(".suggestion-card");
    if (!card) return;
    const prompt = card.getAttribute("data-prompt");
    if (prompt) sendMessage(prompt);
  });

  // Composer input
  messageInput.addEventListener("input", () => {
    autoResizeTextarea();
    updateSendButton();
  });

  messageInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!sendBtn.disabled) {
        sendMessage(messageInput.value);
      }
    }
  });

  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    sendMessage(messageInput.value);
  });

  // Settings Modal events
  openSettingsBtn.addEventListener("click", openSettingsModal);
  closeSettingsBtn.addEventListener("click", closeSettingsModal);
  cancelSettingsBtn.addEventListener("click", closeSettingsModal);
  settingsModal.addEventListener("click", (e) => {
    if (e.target === settingsModal) closeSettingsModal();
  });
  providerSelect.addEventListener("change", syncProviderFields);

  settingsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await fetch("/api/settings/llm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: providerSelect.value,
          apiKey: apiKeyInput.value,
          model: modelInput.value,
          ollamaUrl: ollamaUrlInput.value
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to save settings");
      updateLlmBadge(data);
      closeSettingsModal();
      showToast(
        data.configured
          ? `Connected to ${data.model || data.provider}`
          : "Switched to Retrieval-Only mode",
        "success"
      );
    } catch (err) {
      showToast(err.message || "Could not save settings", "error");
    }
  });

  // ChatGPT-style extra controls
  stopBtn.addEventListener("click", stopGenerating);
  exportChatBtn.addEventListener("click", exportActiveChat);

  chatSearchInput.addEventListener("input", () => {
    state.chatSearchQuery = chatSearchInput.value;
    renderChatHistory();
  });

  chatScroll.addEventListener("scroll", updateScrollBottomButton);
  scrollBottomBtn.addEventListener("click", () => scrollToBottom(true));

  // Delegated Copy Code button for fenced code blocks
  messagesContainer.addEventListener("click", async (e) => {
    const btn = e.target.closest(".code-copy-btn");
    if (!btn) return;
    const wrap = btn.closest(".code-block-wrap");
    const codeEl = wrap && wrap.querySelector("pre code");
    if (!codeEl) return;
    try {
      await navigator.clipboard.writeText(codeEl.textContent || "");
      btn.textContent = "Copied!";
      setTimeout(() => {
        btn.textContent = "Copy code";
      }, 1500);
    } catch {
      showToast("Could not copy code", "error");
    }
  });

  // Close message popovers when clicking outside
  document.addEventListener("click", () => {
    closeAllMessagePopovers();
  });

  // Global keyboard shortcuts (Cmd/Ctrl+K for new chat, Esc to stop/close)
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      createNewConversation(true);
    } else if (e.key === "Escape") {
      closeAllMessagePopovers();
      if (!settingsModal.hidden) {
        closeSettingsModal();
      } else if (state.isSending) {
        stopGenerating();
      }
    }
  });

  // Init
  initTheme();
  loadConversations();
  renderChatHistory();
  renderMessages();
  checkServerHealth();
  fetchDocuments();
})();
