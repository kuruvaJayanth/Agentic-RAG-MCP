const API_BASE_URL =
    window.location.hostname === "127.0.0.1" ||
    window.location.hostname === "localhost"
        ? "http://127.0.0.1:8000"
        : "";


// ============================================================
// STATE
// ============================================================

let queuedFiles = [];
let availableDocuments = [];
let selectedDocuments = new Set();
let chatMessages = [];
let selectedLanguage = localStorage.getItem("rag_language") || "English";

// Studio state (Flashcards & Mind Map)
let activeStudioMode = "";
let flashcardDeck = [];
let currentCardIndex = 0;
let flashcardGridMode = false;
let mindMapData = null;

// Multimodal question state
let attachedAudioBlob = null;
let attachedAudioUrl = "";
let attachedAudioExt = "webm";
let attachedPhotoFile = null;
let attachedPhotoUrl = "";
let mediaRecorder = null;
let recordingChunks = [];
let recordingStream = null;
let recordingTimerId = null;
let recordingSeconds = 0;


// ============================================================
// DOM ELEMENTS
// ============================================================

const documentChips = document.getElementById("documentChips");
const selectedDocsSummary = document.getElementById("selectedDocsSummary");
const selectAllDocsButton = document.getElementById("selectAllDocsButton");

const questionInput = document.getElementById("question");
const askButton = document.getElementById("askButton");
const compareButton = document.getElementById("compareButton");

const answerContent = document.getElementById("answerContent");
const answerStatus = document.getElementById("answerStatus");
const clearChatButton = document.getElementById("clearChatButton");

const sourcesContent = document.getElementById("sourcesContent");
const sourceCount = document.getElementById("sourceCount");

const characterCount = document.querySelector(".character-count");

// Upload elements
const uploadArea = document.getElementById("uploadArea");
const pdfInput = document.getElementById("pdfInput");
const chooseFileButton = document.getElementById("chooseFileButton");

const selectedFilePanel = document.getElementById("selectedFile");
const selectedFilesSummary = document.getElementById("selectedFilesSummary");
const selectedFilesList = document.getElementById("selectedFilesList");

const uploadButton = document.getElementById("uploadButton");
const uploadStatus = document.getElementById("uploadStatus");

// Multimodal elements
const voiceRecordButton = document.getElementById("voiceRecordButton");
const voiceRecordIcon = document.getElementById("voiceRecordIcon");
const voiceRecordLabel = document.getElementById("voiceRecordLabel");
const mediaStatus = document.getElementById("mediaStatus");

const voiceAttachment = document.getElementById("voiceAttachment");
const voicePreviewPlayer = document.getElementById("voicePreviewPlayer");
const voiceDurationLabel = document.getElementById("voiceDurationLabel");
const removeVoiceButton = document.getElementById("removeVoiceButton");

const photoInput = document.getElementById("photoInput");
const photoUploadButton = document.getElementById("photoUploadButton");
const photoAttachment = document.getElementById("photoAttachment");
const photoPreviewThumb = document.getElementById("photoPreviewThumb");
const photoFileName = document.getElementById("photoFileName");
const photoFileSize = document.getElementById("photoFileSize");
const removePhotoButton = document.getElementById("removePhotoButton");

// Language & Studio elements
const languageSelect = document.getElementById("languageSelect");
const languagePills = document.getElementById("languagePills");
const languageLabel = document.getElementById("languageLabel");
const mindMapButton = document.getElementById("mindMapButton");
const flashcardsButton = document.getElementById("flashcardsButton");
const mindMapBtnText = document.getElementById("mindMapBtnText");
const flashcardsBtnText = document.getElementById("flashcardsBtnText");
const compareBtnText = document.getElementById("compareBtnText");
const askBtnText = document.getElementById("askBtnText");

const studioSection = document.getElementById("studioSection");
const studioCardIcon = document.getElementById("studioCardIcon");
const studioCardLabel = document.getElementById("studioCardLabel");
const studioCardTitle = document.getElementById("studioCardTitle");
const studioStatus = document.getElementById("studioStatus");
const studioContent = document.getElementById("studioContent");
const closeStudioButton = document.getElementById("closeStudioButton");


// ============================================================
// LOAD & RENDER DOCUMENTS
// ============================================================

async function loadDocuments(newlyAddedNames = []) {
    try {
        const response = await fetch(`${API_BASE_URL}/api/documents`);

        if (!response.ok) {
            throw new Error("Failed to load documents.");
        }

        const data = await response.json();
        availableDocuments = data.documents || [];

        // Keep previously selected docs that still exist, and auto-select new ones
        const nextSelection = new Set(
            Array.from(selectedDocuments).filter((name) =>
                availableDocuments.includes(name)
            )
        );

        for (const name of newlyAddedNames) {
            if (availableDocuments.includes(name)) {
                nextSelection.add(name);
            }
        }

        // On initial load, select all available documents by default
        if (nextSelection.size === 0 && availableDocuments.length > 0 && newlyAddedNames.length === 0) {
            availableDocuments.forEach((name) => nextSelection.add(name));
        }

        selectedDocuments = nextSelection;
        renderDocumentChips();
    } catch (error) {
        console.error("Document loading error:", error);
    }
}

function renderDocumentChips() {
    if (!availableDocuments.length) {
        documentChips.innerHTML = `
            <div class="doc-chips-empty">
                No documents uploaded yet. Upload PDFs or Word (.docx) docs above.
            </div>
        `;
        selectedDocsSummary.textContent = "0 documents";
        return;
    }

    selectedDocsSummary.textContent =
        `${selectedDocuments.size} of ${availableDocuments.length} selected`;

    selectAllDocsButton.textContent =
        selectedDocuments.size === availableDocuments.length
            ? "Deselect All"
            : "Select All";

    documentChips.innerHTML = availableDocuments
        .map((docName) => {
            const isActive = selectedDocuments.has(docName);
            const isDocx = docName.toLowerCase().endsWith(".docx");
            const badge = isDocx ? "DOCX" : "PDF";
            return `
                <div
                    class="doc-chip ${isActive ? "active" : ""}"
                    data-doc="${escapeHTML(docName)}"
                    title="${escapeHTML(docName)}"
                >
                    <span class="doc-chip-check">${isActive ? "✓" : "○"}</span>
                    <span class="doc-chip-name">[${badge}] ${escapeHTML(docName)}</span>
                    <button
                        type="button"
                        class="doc-chip-delete"
                        data-delete-doc="${escapeHTML(docName)}"
                        title="Remove document"
                    >×</button>
                </div>
            `;
        })
        .join("");

    documentChips.querySelectorAll(".doc-chip").forEach((chip) => {
        chip.addEventListener("click", (event) => {
            if (event.target.closest(".doc-chip-delete")) {
                return;
            }
            const name = chip.getAttribute("data-doc");
            if (selectedDocuments.has(name)) {
                selectedDocuments.delete(name);
            } else {
                selectedDocuments.add(name);
            }
            renderDocumentChips();
        });
    });

    documentChips.querySelectorAll(".doc-chip-delete").forEach((btn) => {
        btn.addEventListener("click", async (event) => {
            event.stopPropagation();
            const name = btn.getAttribute("data-delete-doc");
            await deleteIndexedDocument(name);
        });
    });
}

async function deleteIndexedDocument(documentName) {
    try {
        const response = await fetch(
            `${API_BASE_URL}/api/documents/${encodeURIComponent(documentName)}`,
            { method: "DELETE" }
        );
        if (!response.ok) {
            const err = await response.json().catch(() => ({}));
            throw new Error(err.detail || "Failed to remove document.");
        }
        selectedDocuments.delete(documentName);
        await loadDocuments();
    } catch (error) {
        showUploadStatus(error.message || "Failed to delete document.", "error");
    }
}

selectAllDocsButton.addEventListener("click", () => {
    if (!availableDocuments.length) {
        return;
    }
    if (selectedDocuments.size === availableDocuments.length) {
        selectedDocuments.clear();
    } else {
        availableDocuments.forEach((name) => selectedDocuments.add(name));
    }
    renderDocumentChips();
});


// ============================================================
// FILE SELECTION & DRAG-AND-DROP (MULTI-FILE PDF / DOCX)
// ============================================================

chooseFileButton.addEventListener("click", () => {
    pdfInput.click();
});

uploadArea.addEventListener("click", (event) => {
    if (event.target !== chooseFileButton) {
        pdfInput.click();
    }
});

uploadArea.addEventListener("dragover", (event) => {
    event.preventDefault();
    uploadArea.classList.add("dragging");
});

uploadArea.addEventListener("dragleave", () => {
    uploadArea.classList.remove("dragging");
});

uploadArea.addEventListener("drop", (event) => {
    event.preventDefault();
    uploadArea.classList.remove("dragging");

    const files = event.dataTransfer.files;
    if (files.length > 0) {
        addSelectedFiles(files);
    }
});

pdfInput.addEventListener("change", () => {
    if (pdfInput.files.length > 0) {
        addSelectedFiles(pdfInput.files);
        pdfInput.value = "";
    }
});

function isSupportedDocument(file) {
    const lower = file.name.toLowerCase();
    return lower.endsWith(".pdf") || lower.endsWith(".docx");
}

function addSelectedFiles(fileList) {
    const rejected = [];

    for (const file of fileList) {
        if (!isSupportedDocument(file)) {
            rejected.push(file.name);
            continue;
        }
        const alreadyQueued = queuedFiles.some(
            (existing) => existing.name === file.name && existing.size === file.size
        );
        if (!alreadyQueued) {
            queuedFiles.push(file);
        }
    }

    if (rejected.length > 0) {
        showUploadStatus(
            `Skipped unsupported file(s): ${rejected.join(", ")}. Only .pdf and .docx are supported.`,
            "error"
        );
    } else {
        uploadStatus.classList.add("hidden");
    }

    renderQueuedFiles();
}

function renderQueuedFiles() {
    if (!queuedFiles.length) {
        selectedFilePanel.classList.add("hidden");
        selectedFilesList.innerHTML = "";
        return;
    }

    selectedFilePanel.classList.remove("hidden");
    const noun = queuedFiles.length === 1 ? "file" : "files";
    selectedFilesSummary.textContent = `${queuedFiles.length} ${noun} ready to index`;

    selectedFilesList.innerHTML = queuedFiles
        .map((file, index) => {
            const isDocx = file.name.toLowerCase().endsWith(".docx");
            const badge = isDocx ? "DOCX" : "PDF";
            return `
                <div class="queued-file-row">
                    <div class="selected-file-icon ${isDocx ? "docx" : ""}">
                        ${badge}
                    </div>
                    <div class="selected-file-info">
                        <strong>${escapeHTML(file.name)}</strong>
                        <span>${formatFileSize(file.size)}</span>
                    </div>
                    <button
                        type="button"
                        class="remove-file-btn"
                        data-remove-index="${index}"
                        title="Remove from queue"
                    >×</button>
                </div>
            `;
        })
        .join("");

    selectedFilesList.querySelectorAll(".remove-file-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const idx = Number(btn.getAttribute("data-remove-index"));
            queuedFiles.splice(idx, 1);
            renderQueuedFiles();
        });
    });
}

function formatFileSize(bytes) {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}


// ============================================================
// UPLOAD MULTIPLE DOCUMENTS
// ============================================================

uploadButton.addEventListener("click", uploadDocuments);

async function uploadDocuments() {
    if (!queuedFiles.length) {
        showUploadStatus("Please select at least one PDF or Word (.docx) file first.", "error");
        return;
    }

    const formData = new FormData();
    for (const file of queuedFiles) {
        formData.append("files", file);
    }

    uploadButton.disabled = true;
    uploadButton.textContent = "Processing...";

    showUploadStatus(
        `Uploading and indexing ${queuedFiles.length} document(s)...`,
        "loading"
    );

    try {
        const response = await fetch(`${API_BASE_URL}/api/upload`, {
            method: "POST",
            body: formData
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.detail || "Upload failed.");
        }

        const uploadedNames = (data.documents || []).map((item) => item.document);
        showUploadStatus(
            `✓ ${data.message} (${data.chunks} total chunks indexed)`,
            "success"
        );

        queuedFiles = [];
        renderQueuedFiles();

        await loadDocuments(uploadedNames);
    } catch (error) {
        console.error("Upload error:", error);
        showUploadStatus(error.message || "Failed to upload documents.", "error");
    } finally {
        uploadButton.disabled = false;
        uploadButton.textContent = "Upload & Index All";
    }
}

function showUploadStatus(message, type) {
    uploadStatus.textContent = message;
    uploadStatus.className = `upload-status ${type}`;
    uploadStatus.classList.remove("hidden");
}


// ============================================================
// QUESTION INPUT & QUICK PROMPTS
// ============================================================

questionInput.addEventListener("input", updateCharCounter);

function updateCharCounter() {
    characterCount.textContent = `${questionInput.value.length} / 1500`;
}

document.querySelectorAll(".quick-prompt-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
        questionInput.value = btn.getAttribute("data-prompt") || "";
        updateCharCounter();
        questionInput.focus();
    });
});


// ============================================================
// VOICE RECORDING & PHOTO UPLOAD / PASTE
// ============================================================

function showMediaStatus(message) {
    if (!message) {
        mediaStatus.textContent = "";
        mediaStatus.classList.add("hidden");
        return;
    }
    mediaStatus.textContent = message;
    mediaStatus.classList.remove("hidden");
}

function formatDuration(totalSeconds) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}:${String(secs).padStart(2, "0")}`;
}

function clearVoiceAttachment({ revoke = true } = {}) {
    if (revoke && attachedAudioUrl) {
        URL.revokeObjectURL(attachedAudioUrl);
    }
    attachedAudioBlob = null;
    attachedAudioUrl = "";
    voicePreviewPlayer.removeAttribute("src");
    voiceDurationLabel.textContent = "0:00";
    voiceAttachment.classList.add("hidden");
}

function clearPhotoAttachment({ revoke = true } = {}) {
    if (revoke && attachedPhotoUrl) {
        URL.revokeObjectURL(attachedPhotoUrl);
    }
    attachedPhotoFile = null;
    attachedPhotoUrl = "";
    photoPreviewThumb.removeAttribute("src");
    photoAttachment.classList.add("hidden");
    photoInput.value = "";
}

function stopActiveMicTracks() {
    if (recordingStream) {
        recordingStream.getTracks().forEach((track) => track.stop());
        recordingStream = null;
    }
}

function pickSupportedAudioMime() {
    if (typeof MediaRecorder === "undefined") {
        return "";
    }
    const candidates = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus",
        "audio/mp4"
    ];
    for (const mime of candidates) {
        if (MediaRecorder.isTypeSupported(mime)) {
            return mime;
        }
    }
    return "";
}

voiceRecordButton.addEventListener("click", async () => {
    if (mediaRecorder && mediaRecorder.state === "recording") {
        mediaRecorder.stop();
        return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showMediaStatus("Microphone recording is not supported in this browser.");
        return;
    }

    showMediaStatus("");

    try {
        recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeType = pickSupportedAudioMime();
        mediaRecorder = mimeType
            ? new MediaRecorder(recordingStream, { mimeType })
            : new MediaRecorder(recordingStream);

        recordingChunks = [];
        recordingSeconds = 0;

        mediaRecorder.addEventListener("dataavailable", (event) => {
            if (event.data && event.data.size > 0) {
                recordingChunks.push(event.data);
            }
        });

        mediaRecorder.addEventListener("stop", () => {
            clearInterval(recordingTimerId);
            recordingTimerId = null;
            stopActiveMicTracks();

            voiceRecordButton.classList.remove("recording");
            voiceRecordIcon.textContent = "🎙️";
            voiceRecordLabel.textContent = "Voice Message";

            if (!recordingChunks.length) {
                return;
            }

            const finalMime = (mediaRecorder.mimeType || mimeType || "audio/webm").split(";")[0];
            attachedAudioExt = finalMime.includes("ogg")
                ? "ogg"
                : finalMime.includes("mp4")
                ? "m4a"
                : "webm";

            clearVoiceAttachment();
            attachedAudioBlob = new Blob(recordingChunks, { type: finalMime });
            attachedAudioUrl = URL.createObjectURL(attachedAudioBlob);
            voicePreviewPlayer.src = attachedAudioUrl;
            voiceDurationLabel.textContent = formatDuration(recordingSeconds);
            voiceAttachment.classList.remove("hidden");
        });

        mediaRecorder.start();
        voiceRecordButton.classList.add("recording");
        voiceRecordIcon.textContent = "■";
        voiceRecordLabel.textContent = "Recording 0:00 — Click to stop";

        recordingTimerId = setInterval(() => {
            recordingSeconds += 1;
            voiceRecordLabel.textContent = `Recording ${formatDuration(recordingSeconds)} — Click to stop`;
        }, 1000);
    } catch (error) {
        stopActiveMicTracks();
        showMediaStatus(
            error.name === "NotAllowedError"
                ? "Microphone permission was denied. Allow mic access in your browser."
                : `Could not start recording: ${error.message}`
        );
    }
});

removeVoiceButton.addEventListener("click", () => clearVoiceAttachment());

photoUploadButton.addEventListener("click", () => {
    photoInput.click();
});

photoInput.addEventListener("change", () => {
    if (photoInput.files && photoInput.files.length > 0) {
        attachPhoto(photoInput.files[0]);
    }
});

questionInput.addEventListener("paste", (event) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) {
                event.preventDefault();
                attachPhoto(file);
                break;
            }
        }
    }
});

function attachPhoto(file) {
    if (!file || !file.type.startsWith("image/")) {
        showMediaStatus("Please choose a valid image file (PNG, JPG, WEBP, GIF).");
        return;
    }

    showMediaStatus("");
    clearPhotoAttachment();

    attachedPhotoFile = file;
    attachedPhotoUrl = URL.createObjectURL(file);
    photoPreviewThumb.src = attachedPhotoUrl;
    photoFileName.textContent = file.name || "pasted-photo.png";
    photoFileSize.textContent = formatFileSize(file.size);
    photoAttachment.classList.remove("hidden");
}

removePhotoButton.addEventListener("click", () => clearPhotoAttachment());


// ============================================================
// SINGLE CHAT & COMPARISON ACTIONS
// ============================================================

askButton.addEventListener("click", () => submitQuestion({ compareMode: false }));

compareButton.addEventListener("click", () => {
    if (availableDocuments.length < 2) {
        showInlineChatError("Upload at least 2 PDF or Word documents to compare projects.");
        return;
    }
    if (selectedDocuments.size < 2) {
        availableDocuments.forEach((name) => selectedDocuments.add(name));
        renderDocumentChips();
    }

    const customQuestion = questionInput.value.trim();
    const comparePrompt =
        customQuestion ||
        "Compare all selected documents: summarize what each project did (objectives, methodology, tech stack, key results, and limitations) and provide a clear side-by-side comparison table.";

    submitQuestion({ overrideQuestion: comparePrompt, compareMode: true });
});

clearChatButton.addEventListener("click", () => {
    chatMessages = [];
    clearVoiceAttachment();
    clearPhotoAttachment();
    renderEmptyChatState();
    answerStatus.textContent = "Waiting";
    sourceCount.textContent = "0 sources";
    sourcesContent.innerHTML = `
        <div class="empty-state small">
            <div class="empty-icon">◈</div>
            <p>Retrieved document sources will appear here.</p>
        </div>
    `;
});

async function submitQuestion({ overrideQuestion = "", compareMode = false } = {}) {
    if (mediaRecorder && mediaRecorder.state === "recording") {
        showInlineChatError("Please stop your voice recording first before sending.");
        return;
    }

    const question = (overrideQuestion || questionInput.value).trim();
    const hasAudio = Boolean(attachedAudioBlob);
    const hasPhoto = Boolean(attachedPhotoFile);

    if (!availableDocuments.length) {
        showInlineChatError("Please upload at least one PDF or Word (.docx) document first.");
        return;
    }

    const activeDocs =
        selectedDocuments.size > 0
            ? Array.from(selectedDocuments)
            : [...availableDocuments];

    if (!question && !hasAudio && !hasPhoto) {
        showInlineChatError("Please enter a question, record a voice message, or attach a photo.");
        return;
    }

    if (!overrideQuestion) {
        questionInput.value = "";
        updateCharCounter();
    }

    const historyToSend = chatMessages.slice(-6).map((msg) => ({
        role: msg.role,
        content: msg.content
    }));

    const scopeLabel =
        activeDocs.length === availableDocuments.length
            ? `All ${activeDocs.length} docs`
            : `${activeDocs.length} selected doc(s)`;

    const audioToSend = attachedAudioBlob;
    const audioExtToSend = attachedAudioExt;
    const photoToSend = attachedPhotoFile;
    const audioPreviewUrl = attachedAudioUrl;
    const photoPreviewUrl = attachedPhotoUrl;

    // Detach from input bar without revoking URLs still shown in chat history
    clearVoiceAttachment({ revoke: false });
    clearPhotoAttachment({ revoke: false });

    const userBubbleIndex = chatMessages.length;
    chatMessages.push({
        role: "user",
        content: question || (hasAudio && hasPhoto ? "Voice + Photo Question" : hasAudio ? "Voice Message" : "Photo Question"),
        meta: scopeLabel,
        audioUrl: audioPreviewUrl,
        photoUrl: photoPreviewUrl,
        transcript: ""
    });

    setBusyState(true, compareMode);
    renderChatThread({ isLoading: true, isComparison: compareMode });

    document.getElementById("results")?.scrollIntoView({
        behavior: "smooth",
        block: "nearest"
    });

    try {
        let response;

        if (hasAudio || hasPhoto) {
            const formData = new FormData();
            formData.append("question", question);
            formData.append("document_names", JSON.stringify(activeDocs));
            formData.append("chat_history", JSON.stringify(historyToSend));
            formData.append("compare_mode", String(compareMode));
            formData.append("language", selectedLanguage);

            if (audioToSend) {
                formData.append("audio", audioToSend, `voice-message.${audioExtToSend}`);
            }
            if (photoToSend) {
                formData.append("image", photoToSend, photoToSend.name || "photo.png");
            }

            response = await fetch(`${API_BASE_URL}/api/ask-multimodal`, {
                method: "POST",
                body: formData
            });
        } else {
            response = await fetch(`${API_BASE_URL}/api/ask`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    question: question,
                    document_names: activeDocs,
                    chat_history: historyToSend,
                    compare_mode: compareMode,
                    language: selectedLanguage
                })
            });
        }

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.detail || "Request failed.");
        }

        if (data.transcript) {
            chatMessages[userBubbleIndex].transcript = data.transcript;
        }
        if (!question && data.question) {
            chatMessages[userBubbleIndex].content = data.question;
        }

        chatMessages.push({
            role: "assistant",
            content: data.answer,
            meta: data.document || scopeLabel
        });

        renderChatThread({ isLoading: false });
        displaySources(data.sources || []);
        answerStatus.textContent = "Complete";
    } catch (error) {
        console.error("Ask error:", error);
        chatMessages.push({
            role: "assistant",
            content: `**Error:** ${error.message || "Something went wrong."}`,
            meta: "Error"
        });
        renderChatThread({ isLoading: false });
        answerStatus.textContent = "Error";
    } finally {
        setBusyState(false, compareMode);
    }
}

function setBusyState(isBusy, isCompare) {
    askButton.disabled = isBusy;
    compareButton.disabled = isBusy;

    if (isBusy) {
        answerStatus.textContent = isCompare ? "Comparing" : "Thinking";
        askButton.innerHTML = `
            <span class="ask-icon">✦</span>
            <span>Researching...</span>
            <span class="ask-arrow">...</span>
        `;
    } else {
        const label = getUiCopy(selectedLanguage).askBtn;
        askButton.innerHTML = `
            <span class="ask-icon">✦</span>
            <span id="askBtnText">${escapeHTML(label)}</span>
            <span class="ask-arrow">→</span>
        `;
    }
}

function renderEmptyChatState() {
    clearChatButton.classList.add("hidden");
    answerContent.className = "answer-content empty-state";
    answerContent.innerHTML = `
        <div class="empty-icon">◇</div>
        <h4>Your answer will appear here</h4>
        <p>
            Upload multiple PDFs or Word docs, keep them selected, and ask a question or click Compare All Projects.
        </p>
    `;
}

function showInlineChatError(message) {
    if (chatMessages.length > 0) {
        chatMessages.push({
            role: "assistant",
            content: `**Notice:** ${message}`,
            meta: "Notice"
        });
        renderChatThread({ isLoading: false });
        answerStatus.textContent = "Notice";
        return;
    }

    answerStatus.textContent = "Error";
    answerContent.className = "answer-content";
    answerContent.innerHTML = `
        <div class="error-state">
            <div class="empty-icon">!</div>
            <h4>Action needed</h4>
            <p>${escapeHTML(message)}</p>
        </div>
    `;
}

function renderChatThread({ isLoading = false, isComparison = false } = {}) {
    clearChatButton.classList.remove("hidden");
    answerContent.className = "answer-content";

    const bubbles = chatMessages
        .map((msg) => {
            const roleLabel = msg.role === "user" ? "You" : "AI Research Assistant";
            let mediaHtml = "";

            if (msg.role === "user" && (msg.photoUrl || msg.audioUrl || msg.transcript)) {
                const photoPart = msg.photoUrl
                    ? `<img src="${escapeHTML(msg.photoUrl)}" class="chat-photo-preview" alt="Attached photo">`
                    : "";
                const audioPart = msg.audioUrl
                    ? `<audio src="${escapeHTML(msg.audioUrl)}" class="chat-voice-player" controls></audio>`
                    : "";
                const transcriptPart = msg.transcript
                    ? `<div class="chat-transcript-note">🎙️ Transcript: ${escapeHTML(msg.transcript)}</div>`
                    : "";
                mediaHtml = `<div class="chat-media-attachments">${photoPart}${audioPart}${transcriptPart}</div>`;
            }

            const bodyHtml =
                msg.role === "user"
                    ? `${mediaHtml}<div class="answer-text">${escapeHTML(msg.content)}</div>`
                    : `<div class="markdown-body">${renderMarkdown(msg.content)}</div>`;

            return `
                <div class="chat-message ${msg.role}">
                    <div class="chat-message-meta">
                        <span>${roleLabel}</span>
                        <span>${escapeHTML(msg.meta || "")}</span>
                    </div>
                    ${bodyHtml}
                </div>
            `;
        })
        .join("");

    const loadingHtml = isLoading
        ? `
            <div class="loading-state" style="min-height: 140px;">
                <div class="loading-spinner"></div>
                <p>${
                    isComparison
                        ? "Comparing all selected projects and building comparison table..."
                        : "Searching selected documents and generating a grounded answer..."
                }</p>
            </div>
        `
        : "";

    answerContent.innerHTML = `<div class="chat-thread">${bubbles}${loadingHtml}</div>`;
}


// ============================================================
// DISPLAY SOURCES
// ============================================================

function displaySources(sources) {
    sourceCount.textContent = `${sources.length} source${sources.length === 1 ? "" : "s"}`;

    if (!sources.length) {
        sourcesContent.innerHTML = `
            <div class="empty-state small">
                <div class="empty-icon">◈</div>
                <p>No sources were returned.</p>
            </div>
        `;
        return;
    }

    sourcesContent.innerHTML = sources
        .map((source, index) => {
            const unitLabel = source.doc_type === "docx" ? "Section" : "Page";
            return `
                <div class="source-item">
                    <div class="source-number">
                        ${String(index + 1).padStart(2, "0")}
                    </div>
                    <div class="source-details">
                        <strong>${escapeHTML(source.document)}</strong>
                        <span>${unitLabel} ${escapeHTML(source.page)}</span>
                    </div>
                </div>
            `;
        })
        .join("");
}


// ============================================================
// SAFE MARKDOWN RENDERER (TABLES, HEADINGS, LISTS, INLINE)
// ============================================================

function formatInlineMarkdown(escapedText) {
    return escapedText
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

function isTableSeparator(line) {
    return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(line.trim());
}

function parseTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map((cell) => formatInlineMarkdown(cell.trim()));
}

function renderMarkdown(rawText) {
    const escaped = escapeHTML(rawText || "").replace(/\r\n/g, "\n");
    const lines = escaped.split("\n");
    const html = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();

        if (!trimmed) {
            i += 1;
            continue;
        }

        // Markdown table
        if (
            trimmed.includes("|") &&
            i + 1 < lines.length &&
            isTableSeparator(lines[i + 1])
        ) {
            const headers = parseTableRow(lines[i]);
            i += 2;
            const rows = [];
            while (i < lines.length && lines[i].trim().includes("|")) {
                rows.push(parseTableRow(lines[i]));
                i += 1;
            }

            const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead>`;
            const tbody = rows.length
                ? `<tbody>${rows
                      .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
                      .join("")}</tbody>`
                : "";
            html.push(`<div class="table-scroll"><table>${thead}${tbody}</table></div>`);
            continue;
        }

        // Headings
        const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
        if (headingMatch) {
            const level = headingMatch[1].length;
            html.push(`<h${level}>${formatInlineMarkdown(headingMatch[2])}</h${level}>`);
            i += 1;
            continue;
        }

        // Bullet list
        if (/^[-*]\s+/.test(trimmed)) {
            const items = [];
            while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
                items.push(`<li>${formatInlineMarkdown(lines[i].trim().replace(/^[-*]\s+/, ""))}</li>`);
                i += 1;
            }
            html.push(`<ul>${items.join("")}</ul>`);
            continue;
        }

        // Numbered list
        if (/^\d+\.\s+/.test(trimmed)) {
            const items = [];
            while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
                items.push(`<li>${formatInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, ""))}</li>`);
                i += 1;
            }
            html.push(`<ol>${items.join("")}</ol>`);
            continue;
        }

        // Paragraph
        const paraLines = [];
        while (
            i < lines.length &&
            lines[i].trim() &&
            !/^(#{1,4})\s+/.test(lines[i].trim()) &&
            !/^[-*]\s+/.test(lines[i].trim()) &&
            !/^\d+\.\s+/.test(lines[i].trim()) &&
            !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
        ) {
            paraLines.push(formatInlineMarkdown(lines[i].trim()));
            i += 1;
        }
        html.push(`<p>${paraLines.join("<br>")}</p>`);
    }

    return html.join("");
}


// ============================================================
// HTML ESCAPE
// ============================================================

function escapeHTML(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}


// ============================================================
// KEYBOARD SHORTCUT
// ============================================================

questionInput.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        submitQuestion({ compareMode: false });
    }
});


// ============================================================
// INITIALIZE
// ============================================================

loadDocuments();


// ============================================================
// LANGUAGE SWITCHER (UI + AI OUTPUT + VOICE LOCALES)
// ============================================================

const UI_COPY = {
    English: {
        langLabel: "Response & Studio Language:",
        mindMap: "Mind Map",
        flashcards: "Flashcards",
        compare: "Compare All Projects",
        askBtn: "Ask AI",
        voiceBtn: "Voice Message",
        photoBtn: "Upload Photo",
        placeholder: "Ask a question or compare all uploaded projects (e.g., Compare what each project did, their tech stacks, and results)...",
        locale: "en-US",
    },
    Hindi: {
        langLabel: "उत्तर और स्टूडियो भाषा (Hindi):",
        mindMap: "माइंड मैप",
        flashcards: "फ़्लैशकार्ड",
        compare: "सभी प्रोजेक्ट्स की तुलना करें",
        askBtn: "AI से पूछें",
        voiceBtn: "वॉइस संदेश",
        photoBtn: "फ़ोटो अपलोड",
        placeholder: "अपने दस्तावेज़ों के बारे में पूछें या प्रोजेक्ट्स की तुलना करें...",
        locale: "hi-IN",
    },
    Bengali: {
        langLabel: "উত্তর ও স্টুডিও ভাষা (Bengali):",
        mindMap: "মাইন্ড ম্যাপ",
        flashcards: "ফ্ল্যাশকার্ড",
        compare: "সব প্রজেক্ট তুলনা করুন",
        askBtn: "AI-কে জিজ্ঞাসা করুন",
        voiceBtn: "ভয়েস মেসেজ",
        photoBtn: "ছবি আপলোড",
        placeholder: "আপনার ডকুমেন্ট সম্পর্কে প্রশ্ন করুন বা প্রজেক্ট তুলনা করুন...",
        locale: "bn-IN",
    },
    Gujarati: {
        langLabel: "જવાબ અને સ્ટુડિયો ભાષા (Gujarati):",
        mindMap: "માઇન્ડ મેપ",
        flashcards: "ફ્લેશકાર્ડ્સ",
        compare: "બધા પ્રોજેક્ટ્સની સરખામણી",
        askBtn: "AI ને પૂછો",
        voiceBtn: "વોઇસ મેસેજ",
        photoBtn: "ફોટો અપલોડ",
        placeholder: "તમારા દસ્તાવેજો વિશે પૂછો અથવા પ્રોજેક્ટ્સની સરખામણી કરો...",
        locale: "gu-IN",
    },
    Kannada: {
        langLabel: "ಉತ್ತರ ಮತ್ತು ಸ್ಟುಡಿಯೋ ಭಾಷೆ (Kannada):",
        mindMap: "ಮೈಂಡ್ ಮ್ಯಾಪ್",
        flashcards: "ಫ್ಲ್ಯಾಶ್‌ಕಾರ್ಡ್‌ಗಳು",
        compare: "ಎಲ್ಲಾ ಯೋಜನೆಗಳನ್ನು ಹೋಲಿಸಿ",
        askBtn: "AI ಕೇಳಿ",
        voiceBtn: "ಧ್ವನಿ ಸಂದೇಶ",
        photoBtn: "ಫೋಟೋ ಅಪ್‌ಲೋಡ್",
        placeholder: "ನಿಮ್ಮ ದಾಖಲೆಗಳ ಬಗ್ಗೆ ಕೇಳಿ ಅಥವಾ ಯೋಜನೆಗಳನ್ನು ಹೋಲಿಸಿ...",
        locale: "kn-IN",
    },
    Malayalam: {
        langLabel: "മറുപടിയും സ്റ്റുഡിയോ ഭാഷയും (Malayalam):",
        mindMap: "മൈൻഡ് മാപ്പ്",
        flashcards: "ഫ്ലാഷ്കാർഡുകൾ",
        compare: "എല്ലാ പ്രോജക്ടുകളും താരതമ്യം ചെയ്യുക",
        askBtn: "AI-യോട് ചോദിക്കുക",
        voiceBtn: "വോയ്സ് സന്ദേശം",
        photoBtn: "ഫോട്ടോ അപ്‌ലോഡ്",
        placeholder: "രേഖകളെക്കുറിച്ച് ചോദിക്കുക അല്ലെങ്കിൽ പ്രോജക്ടുകൾ താരതമ്യം ചെയ്യുക...",
        locale: "ml-IN",
    },
    Marathi: {
        langLabel: "उत्तर आणि स्टुडिओ भाषा (Marathi):",
        mindMap: "माइंड मॅप",
        flashcards: "फ्लॅशकार्ड्स",
        compare: "सर्व प्रकल्पांची तुलना करा",
        askBtn: "AI ला विचारा",
        voiceBtn: "व्हॉइस मेसेज",
        photoBtn: "फोटो अपलोड",
        placeholder: "तुमच्या दस्तऐवजांबद्दल विचारा किंवा प्रकल्पांची तुलना करा...",
        locale: "mr-IN",
    },
    Punjabi: {
        langLabel: "ਜਵਾਬ ਅਤੇ ਸਟੂਡੀਓ ਭਾਸ਼ਾ (Punjabi):",
        mindMap: "ਮਾਈਂਡ ਮੈਪ",
        flashcards: "ਫਲੈਸ਼ਕਾਰਡ",
        compare: "ਸਾਰੇ ਪ੍ਰੋਜੈਕਟਾਂ ਦੀ ਤੁਲਨਾ ਕਰੋ",
        askBtn: "AI ਨੂੰ ਪੁੱਛੋ",
        voiceBtn: "ਵੌਇਸ ਸੁਨੇਹਾ",
        photoBtn: "ਫੋਟੋ ਅੱਪਲੋਡ",
        placeholder: "ਆਪਣੇ ਦਸਤਾਵੇਜ਼ਾਂ ਬਾਰੇ ਪੁੱਛੋ ਜਾਂ ਪ੍ਰੋਜੈਕਟਾਂ ਦੀ ਤੁਲਨਾ ਕਰੋ...",
        locale: "pa-IN",
    },
    Tamil: {
        langLabel: "பதில் மற்றும் ஸ்டுடியோ மொழி (Tamil):",
        mindMap: "மைண்ட் மேப்",
        flashcards: "ஃபிளாஷ்கார்டுகள்",
        compare: "அனைத்து திட்டங்களையும் ஒப்பிடுக",
        askBtn: "AI-யிடம் கேளுங்கள்",
        voiceBtn: "குரல் செய்தி",
        photoBtn: "புகைப்படம் பதிவேற்று",
        placeholder: "உங்கள் ஆவணங்களைப் பற்றி கேளுங்கள் அல்லது திட்டங்களை ஒப்பிடுங்கள்...",
        locale: "ta-IN",
    },
    Telugu: {
        langLabel: "సమాధానం & స్టూடியோ భాష (Telugu):",
        mindMap: "మైండ్ మ్యాప్",
        flashcards: "ఫ్లాష్‌కార్డ్స్",
        compare: "అన్ని ప్రాజెక్ట్‌లను పోల్చండి",
        askBtn: "AI ని అడగండి",
        voiceBtn: "వాయిస్ మెసేజ్",
        photoBtn: "ఫోటో అప్‌లోడ్",
        placeholder: "మీ డాక్యుమెంట్ల గురించి అడగండి లేదా ప్రాజెక్ట్‌లను పోల్చండి...",
        locale: "te-IN",
    },
};

function getUiCopy(lang) {
    return UI_COPY[lang] || UI_COPY.English;
}

function applyLanguage(lang) {
    selectedLanguage = UI_COPY[lang] ? lang : "English";
    localStorage.setItem("rag_language", selectedLanguage);

    if (languageSelect) {
        languageSelect.value = selectedLanguage;
    }

    document.querySelectorAll("#languagePills .lang-pill").forEach((pill) => {
        pill.classList.toggle("active", pill.getAttribute("data-lang") === selectedLanguage);
    });

    const copy = getUiCopy(selectedLanguage);
    if (languageLabel) languageLabel.textContent = copy.langLabel;
    if (mindMapBtnText) mindMapBtnText.textContent = copy.mindMap;
    if (flashcardsBtnText) flashcardsBtnText.textContent = copy.flashcards;
    if (compareBtnText) compareBtnText.textContent = copy.compare;
    const askSpan = document.getElementById("askBtnText");
    if (askSpan) askSpan.textContent = copy.askBtn;
    if (!(mediaRecorder && mediaRecorder.state === "recording")) {
        voiceRecordLabel.textContent = copy.voiceBtn;
    }
    const photoSpan = photoUploadButton?.querySelector("span:last-child");
    if (photoSpan) photoSpan.textContent = copy.photoBtn;
    questionInput.placeholder = copy.placeholder;
}

if (languageSelect) {
    languageSelect.addEventListener("change", () => {
        applyLanguage(languageSelect.value);
    });
}

if (languagePills) {
    languagePills.querySelectorAll(".lang-pill").forEach((pill) => {
        pill.addEventListener("click", () => {
            applyLanguage(pill.getAttribute("data-lang"));
        });
    });
}

function speakText(text) {
    if (!("speechSynthesis" in window) || !text) {
        return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = getUiCopy(selectedLanguage).locale;
    window.speechSynthesis.speak(utterance);
}


// ============================================================
// STUDIO: FLASHCARDS & MIND MAP
// ============================================================

mindMapButton.addEventListener("click", () => openStudio("mindmap"));
flashcardsButton.addEventListener("click", () => openStudio("flashcards"));

closeStudioButton.addEventListener("click", () => {
    studioSection.classList.add("hidden");
    window.speechSynthesis?.cancel();
});

async function openStudio(mode) {
    if (!availableDocuments.length) {
        showInlineChatError("Please upload at least one PDF or Word (.docx) document first.");
        return;
    }

    const activeDocs =
        selectedDocuments.size > 0
            ? Array.from(selectedDocuments)
            : [...availableDocuments];

    activeStudioMode = mode;
    studioSection.classList.remove("hidden");
    mindMapButton.disabled = true;
    flashcardsButton.disabled = true;

    const isMindMap = mode === "mindmap";
    studioCardIcon.textContent = isMindMap ? "☍" : "❐";
    studioCardLabel.textContent = `STUDIO • ${selectedLanguage.toUpperCase()}`;
    studioCardTitle.textContent = isMindMap
        ? `Mind Map (${activeDocs.length} doc${activeDocs.length === 1 ? "" : "s"})`
        : `Flashcards (${activeDocs.length} doc${activeDocs.length === 1 ? "" : "s"})`;
    studioStatus.textContent = "Generating";

    studioContent.innerHTML = `
        <div class="loading-state" style="min-height: 200px;">
            <div class="loading-spinner"></div>
            <p>Generating ${isMindMap ? "Mind Map" : "Flashcards"} in ${escapeHTML(selectedLanguage)}...</p>
        </div>
    `;

    studioSection.scrollIntoView({ behavior: "smooth", block: "nearest" });

    try {
        const response = await fetch(`${API_BASE_URL}/api/studio`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                mode: mode,
                document_names: activeDocs,
                language: selectedLanguage,
                topic: questionInput.value.trim(),
            })
        });

        const result = await response.json();
        if (!response.ok) {
            throw new Error(result.detail || `Failed to generate ${mode}.`);
        }

        studioStatus.textContent = "Ready";

        if (isMindMap) {
            mindMapData = result.data || {};
            renderMindMapView(mindMapData);
        } else {
            const payload = result.data || {};
            flashcardDeck = Array.isArray(payload.cards) ? payload.cards : [];
            currentCardIndex = 0;
            flashcardGridMode = false;
            if (payload.title) {
                studioCardTitle.textContent = payload.title;
            }
            renderFlashcardsView();
        }
    } catch (error) {
        studioStatus.textContent = "Error";
        studioContent.innerHTML = `
            <div class="error-state">
                <div class="empty-icon">!</div>
                <h4>Studio generation failed</h4>
                <p>${escapeHTML(error.message || "Something went wrong.")}</p>
            </div>
        `;
    } finally {
        mindMapButton.disabled = false;
        flashcardsButton.disabled = false;
    }
}

function renderFlashcardsView() {
    if (!flashcardDeck.length) {
        studioContent.innerHTML = `<p class="media-meta">No flashcards were generated.</p>`;
        return;
    }

    if (flashcardGridMode) {
        studioContent.innerHTML = `
            <div class="flashcard-controls">
                <span class="flashcard-counter">${flashcardDeck.length} flashcards</span>
                <div class="card-header-actions">
                    <button type="button" id="toggleFlashcardGridBtn" class="mini-action-btn">Card View</button>
                    <button type="button" id="regenFlashcardsBtn" class="mini-action-btn">Regenerate</button>
                </div>
            </div>
            <div class="flashcard-grid">
                ${flashcardDeck
                    .map(
                        (card, idx) => `
                            <div class="flashcard-mini">
                                <strong>${idx + 1}. ${escapeHTML(card.front)}</strong>
                                <p>${escapeHTML(card.back)}</p>
                                <span>${escapeHTML(card.source || "")}</span>
                            </div>
                        `
                    )
                    .join("")}
            </div>
        `;
    } else {
        const card = flashcardDeck[currentCardIndex];
        studioContent.innerHTML = `
            <div class="flashcard-controls">
                <span class="flashcard-counter">Card ${currentCardIndex + 1} of ${flashcardDeck.length} • Click card to flip</span>
                <div class="card-header-actions">
                    <button type="button" id="speakCardBtn" class="mini-action-btn">🔊 Listen</button>
                    <button type="button" id="shuffleCardsBtn" class="mini-action-btn">Shuffle</button>
                    <button type="button" id="toggleFlashcardGridBtn" class="mini-action-btn">Grid View</button>
                    <button type="button" id="regenFlashcardsBtn" class="mini-action-btn">Regenerate</button>
                </div>
            </div>
            <div class="flashcard-stage">
                <div id="activeFlashcard" class="flashcard-3d" tabindex="0">
                    <div class="flashcard-face flashcard-front">
                        <span class="flashcard-side-tag">QUESTION / CONCEPT</span>
                        <div class="flashcard-text">${escapeHTML(card.front)}</div>
                        <div class="flashcard-source">${escapeHTML(card.source || "")}</div>
                    </div>
                    <div class="flashcard-face flashcard-back">
                        <span class="flashcard-side-tag">ANSWER</span>
                        <div class="flashcard-text">${escapeHTML(card.back)}</div>
                        <div class="flashcard-source">${escapeHTML(card.source || "")}</div>
                    </div>
                </div>
            </div>
            <div class="flashcard-nav">
                <button type="button" id="prevCardBtn" class="mini-action-btn">← Previous</button>
                <button type="button" id="flipCardBtn" class="mini-action-btn">Flip Card</button>
                <button type="button" id="nextCardBtn" class="mini-action-btn">Next →</button>
            </div>
        `;

        const cardEl = document.getElementById("activeFlashcard");
        const flip = () => cardEl?.classList.toggle("flipped");
        cardEl?.addEventListener("click", flip);
        document.getElementById("flipCardBtn")?.addEventListener("click", flip);
        document.getElementById("prevCardBtn")?.addEventListener("click", () => {
            currentCardIndex = (currentCardIndex - 1 + flashcardDeck.length) % flashcardDeck.length;
            renderFlashcardsView();
        });
        document.getElementById("nextCardBtn")?.addEventListener("click", () => {
            currentCardIndex = (currentCardIndex + 1) % flashcardDeck.length;
            renderFlashcardsView();
        });
        document.getElementById("shuffleCardsBtn")?.addEventListener("click", () => {
            for (let i = flashcardDeck.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [flashcardDeck[i], flashcardDeck[j]] = [flashcardDeck[j], flashcardDeck[i]];
            }
            currentCardIndex = 0;
            renderFlashcardsView();
        });
        document.getElementById("speakCardBtn")?.addEventListener("click", () => {
            const flipped = cardEl?.classList.contains("flipped");
            speakText(flipped ? card.back : card.front);
        });
    }

    document.getElementById("toggleFlashcardGridBtn")?.addEventListener("click", () => {
        flashcardGridMode = !flashcardGridMode;
        renderFlashcardsView();
    });
    document.getElementById("regenFlashcardsBtn")?.addEventListener("click", () => {
        openStudio("flashcards");
    });
}

function buildMindMapNodeHtml(node, depth = 0) {
    const children = Array.isArray(node.children) ? node.children : [];
    const hasChildren = children.length > 0;
    const summaryAttr = escapeHTML(node.summary || "No additional summary.");
    const nameText = escapeHTML(node.name || "Topic");
    const toggleHtml = hasChildren
        ? `<span class="mm-toggle" data-toggle="true">−</span>`
        : "";
    const childrenHtml = hasChildren
        ? `<div class="mm-children">${children.map((child) => buildMindMapNodeHtml(child, depth + 1)).join("")}</div>`
        : "";

    return `
        <div class="mm-node-row">
            <button
                type="button"
                class="mm-pill depth-${Math.min(depth, 2)}${depth === 0 ? " selected" : ""}"
                data-node-name="${nameText}"
                data-node-summary="${summaryAttr}"
            >
                <span>${nameText}</span>
                ${toggleHtml}
            </button>
            ${childrenHtml}
        </div>
    `;
}

function renderMindMapView(rootNode) {
    studioContent.innerHTML = `
        <div class="mindmap-toolbar">
            <span class="flashcard-counter">Click any node to view details or expand/collapse branches</span>
            <div class="card-header-actions">
                <button type="button" id="expandAllMapBtn" class="mini-action-btn">Expand All</button>
                <button type="button" id="collapseAllMapBtn" class="mini-action-btn">Collapse Branches</button>
                <button type="button" id="regenMapBtn" class="mini-action-btn">Regenerate</button>
            </div>
        </div>
        <div class="mindmap-tree-scroll">
            ${buildMindMapNodeHtml(rootNode, 0)}
        </div>
        <div id="mindmapDetailBox" class="mindmap-detail-box">
            <strong id="mindmapDetailTitle">${escapeHTML(rootNode.name || "Overview")}</strong>
            <p id="mindmapDetailText">${escapeHTML(rootNode.summary || "")}</p>
        </div>
    `;

    const detailTitle = document.getElementById("mindmapDetailTitle");
    const detailText = document.getElementById("mindmapDetailText");

    studioContent.querySelectorAll(".mm-pill").forEach((pill) => {
        pill.addEventListener("click", (event) => {
            studioContent.querySelectorAll(".mm-pill.selected").forEach((el) => el.classList.remove("selected"));
            pill.classList.add("selected");
            detailTitle.textContent = pill.getAttribute("data-node-name") || "";
            detailText.textContent = pill.getAttribute("data-node-summary") || "";

            const row = pill.parentElement;
            const childBox = row?.querySelector(":scope > .mm-children");
            const toggleIcon = pill.querySelector(".mm-toggle");

            if (childBox && (event.target.closest(".mm-toggle") || pill.classList.contains("depth-1"))) {
                const isCollapsed = childBox.classList.toggle("collapsed");
                if (toggleIcon) toggleIcon.textContent = isCollapsed ? "+" : "−";
            }
        });
    });

    document.getElementById("expandAllMapBtn")?.addEventListener("click", () => {
        studioContent.querySelectorAll(".mm-children").forEach((box) => box.classList.remove("collapsed"));
        studioContent.querySelectorAll(".mm-toggle").forEach((t) => (t.textContent = "−"));
    });

    document.getElementById("collapseAllMapBtn")?.addEventListener("click", () => {
        studioContent.querySelectorAll(".mm-children .mm-children").forEach((box) => box.classList.add("collapsed"));
        studioContent.querySelectorAll(".mm-children .mm-toggle").forEach((t) => (t.textContent = "+"));
    });

    document.getElementById("regenMapBtn")?.addEventListener("click", () => {
        openStudio("mindmap");
    });
}

applyLanguage(selectedLanguage);
