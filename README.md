# Agentic RAG + MCP — Intelligent Multi-Document Research & Studio Assistant

An AI-powered research, multi-document comparison, and study assistant built with **FastAPI**, **Google Gemini**, **Agentic RAG**, **Model Context Protocol (MCP)**, and **Upstash Vector / ChromaDB**.

> **Live Website:** [https://agentic-rag-mcp.vercel.app/](https://agentic-rag-mcp.vercel.app/)  
> **GitHub Repository:** [https://github.com/kuruvaJayanth/Agentic-RAG-MCP](https://github.com/kuruvaJayanth/Agentic-RAG-MCP)

---

## Table of Contents
- [How to Access & Use the Website](#how-to-access--use-the-website)
- [Key Features](#key-features)
- [How the Project Works (Architecture)](#how-the-project-works-architecture)
- [Project Structure](#project-structure)
- [API Endpoints](#api-endpoints)
- [Run Locally](#run-locally)
- [Deploy to Vercel](#deploy-to-vercel)

---

## How to Access & Use the Website

### 1. Open the Live App
1. Open any modern browser (Chrome, Edge, Safari, or Firefox) and go to:  
   **[https://agentic-rag-mcp.vercel.app/](https://agentic-rag-mcp.vercel.app/)**
2. Wait a moment for the status badge to show **AI Online** and for previously indexed documents to load under **Documents in This Chat**.
3. Click **Start researching** (or scroll to the **Research Workspace** section).

### 2. Step-by-Step Usage Guide
1. **Choose Your Language (Optional):**
   - Use the **Response & Studio Language** dropdown or quick pills to receive answers, comparison tables, flashcards, and mind maps in **English**, **Hindi (हिन्दी)**, **Bengali (বাংলা)**, **Gujarati (ગુજરાતી)**, **Kannada (ಕನ್ನಡ)**, **Malayalam (മലയാളം)**, **Marathi (मराठी)**, **Punjabi (ਪੰਜਾਬੀ)**, **Tamil (தமிழ்)**, or **Telugu (తెలుగు)**.
2. **Upload Documents (`.pdf` or `.docx`):**
   - Drag and drop one or multiple `.pdf` or `.docx` files into the upload box (or click **browse files**), then click **Upload & Index All**.
   - *(Note: Legacy `.doc` files are not supported; convert them to `.docx` or `.pdf` first. On Vercel, keep individual upload requests within Vercel's serverless payload limit.)*
3. **Select Documents for Your Chat:**
   - Click document chips under **Documents in This Chat** to include/exclude specific files, use **Select All**, or click `×` on a chip to delete a document from the vector index.
4. **Ask Questions or Compare Projects:**
   - Type a question in **Your Question** (or pick a quick prompt like **Compare all projects**, **Compare tech stacks**, or **Similarities & differences**).
   - Click **Ask AI** (or press `Ctrl + Enter`) for grounded Q&A, or **Compare All Projects** to force a structured side-by-side comparison summary, Markdown comparison table, similarities, and differences across selected documents.
5. **Ask with Voice or Photos (Multimodal):**
   - Click **Voice Message** to record a spoken question via your microphone (transcribed and passed directly to Gemini).
   - Click **Upload Photo** (or paste an image directly with `Ctrl + V`) to analyze diagrams, screenshots, tables, or handwritten questions against your indexed documents.
6. **Generate Study Artifacts in Research Studio:**
   - Click **Flashcards** to generate an 8-card study deck with flip and grid views.
   - Click **Mind Map** to generate a hierarchical mind map (main branches + child concepts + summaries) from the selected documents.
7. **Verify Citations:**
   - Every response lists the exact retrieved **Document** and **Page / Section** references in the **Sources** panel.

---

## Key Features

- **Multi-Document Ingestion (`.pdf` & `.docx`):** Extracts PDF text page-by-page (`pypdf`) and Word paragraphs + tables (`python-docx`), cleans whitespace, and splits content into overlapping chunks (`1200` chars with `200`-char overlap).
- **Balanced Multi-Document Retrieval:** Prevents a single large document from dominating results by fetching balanced chunks across all selected documents (plus early intro chunks in local ChromaDB mode).
- **Context-Grounded Answers & Side-by-Side Comparisons:** Uses Gemini (`gemini-3.5-flash-lite` with automatic fallback to `gemini-3.8-flash` on `429`/`503`) to answer strictly from retrieved context and build comparison tables.
- **Multimodal Q&A (`/api/ask-multimodal`):** Supports audio recordings (`.webm`, `.ogg`, `.wav`, `.mp3`, `.m4a`, `.mp4`) and images (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`), combined with text queries and conversation history.
- **Research Studio (`/api/studio`):** Uses structured JSON schemas (`FlashcardsDeck`, `MindMapRoot`) to build interactive flashcards and hierarchical mind maps in your chosen language.
- **Dual Vector Backend:**
  - **Cloud / Vercel mode:** Uses **Upstash Vector** + Gemini embeddings (`gemini-embedding-001`, `768` dimensions) when `UPSTASH_VECTOR_REST_URL` and `UPSTASH_VECTOR_REST_TOKEN` are configured.
  - **Local offline vector mode:** Automatically falls back to **ChromaDB** (`vectorstore/`) + `SentenceTransformer("all-MiniLM-L6-v2")` when Upstash credentials are not set.
- **Local MCP Server + Agent Implementation (`mcp_server/`, `agent/`, `app.py`):** Includes a standalone `FastMCP` server (`Agentic RAG Server`) over stdio with tools for document retrieval, query refinement, entity extraction, and relevance checking, paired with a Streamlit interface.

---

## How the Project Works (Architecture)

```mermaid
flowchart LR
    UI["Web UI (public/index.html, script.js, style.css)"] -->|HTTP / JSON / FormData| API["FastAPI Backend (api/index.py)"]
    API -->|Extract & Chunk| PARSE["pypdf (.pdf) & python-docx (.docx)"]
    API -->|If Upstash env vars set| UPSTASH["Upstash Vector + gemini-embedding-001 (768-d)"]
    API -->|Local fallback| CHROMA["ChromaDB (vectorstore/) + all-MiniLM-L6-v2"]
    API -->|Grounded Prompts, Multimodal & Structured JSON| GEMINI["Google Gemini (gemini-3.5-flash-lite / gemini-3.8-flash)"]
```

### Two Ways the Codebase Can Run
1. **Production Web App & FastAPI API (`api/index.py` + `public/`):**  
   Powers [https://agentic-rag-mcp.vercel.app/](https://agentic-rag-mcp.vercel.app/) and local `uvicorn` runs. Serves the static frontend from `public/` and exposes REST endpoints under `/api/*`.
2. **Local MCP + Streamlit Pipeline (`app.py`, `agent/`, `mcp_server/`, `rag/`):**  
   A modular local workflow where `agent/agent.py` spawns `mcp_server/server.py` (`FastMCP`) over `stdio` and lets Gemini invoke MCP tools (`retrieve_documents_tool`, `refine_query_tool`, `extract_entities_tool`, `check_relevance_tool`) backed by ChromaDB (`rag/`).

---

## Project Structure

```text
Agentic-RAG-MCP/
├── api/
│   ├── index.py                # Main FastAPI v2.0.0 backend (Vercel serverless + local)
│   └── api/index.py            # Legacy v1.0.0 API stub
├── public/                     # Static frontend served in production & by FastAPI
│   ├── index.html
│   ├── script.js
│   └── style.css
├── frontend/                   # Frontend source mirror of public/
│   ├── index.html
│   ├── script.js
│   └── style.css
├── mcp_server/
│   ├── server.py               # FastMCP server exposing RAG & agentic tools
│   └── agentic_tools.py        # refine_query, extract_entities, check_relevance
├── agent/
│   ├── agent.py                # Gemini + MCP stdio client agent loop
│   └── tools.py
├── rag/
│   ├── ingestion.py            # PDF extraction & chunking for local ChromaDB flow
│   ├── embeddings.py           # Local SentenceTransformer embeddings -> ChromaDB
│   └── retrieval.py            # Local ChromaDB semantic retrieval
├── app.py                      # Streamlit UI for the local MCP agent flow
├── config.py                   # Loads GEMINIAI_API_KEY from .env
├── requirements.txt            # Lightweight Vercel deployment dependencies
├── requirements-local.txt      # Full local dependencies (includes chromadb & sentence-transformers)
├── pyproject.toml              # Python project metadata & Vercel dependencies
└── Dockerfile                  # Container setup for Streamlit mode (port 8501)
```

---

## API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api` | API status check |
| `GET` | `/api/health` | Health check (`{"status": "healthy"}`) |
| `GET` | `/api/documents` | List all indexed documents |
| `DELETE` | `/api/documents/{document_name}` | Delete all indexed chunks for a document |
| `POST` | `/api/upload` | Upload & index one or more `.pdf` / `.docx` files |
| `POST` | `/api/ask` | Text Q&A & multi-document comparison (`AskRequest`) |
| `POST` | `/api/ask-multimodal` | Multipart Q&A supporting text, voice `audio`, and `image` |
| `POST` | `/api/studio` | Generate `flashcards` or `mindmap` JSON for selected docs |

---

## Run Locally

### Prerequisites
- **Python 3.12+** (tested locally on Python 3.13)
- A **Google Gemini API Key**

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/kuruvaJayanth/Agentic-RAG-MCP.git
cd Agentic-RAG-MCP

python -m venv venv
# Windows (PowerShell):
.\venv\Scripts\Activate.ps1
# macOS / Linux:
# source venv/bin/activate

pip install -r requirements-local.txt
```

### 2. Configure Environment Variables
Create a `.env` file in the project root:
```env
GEMINIAI_API_KEY=your_gemini_api_key_here

# Optional: set both to use Upstash Vector instead of local ChromaDB
# UPSTASH_VECTOR_REST_URL=https://your-upstash-url.upstash.io
# UPSTASH_VECTOR_REST_TOKEN=your_upstash_token
```

### 3. Start the Web App Locally
```bash
uvicorn api.index:app --host 127.0.0.1 --port 8000
```
Then open **[http://127.0.0.1:8000/](http://127.0.0.1:8000/)** in your browser.

> **Optional (Streamlit + MCP Agent UI):**  
> If you want to run `app.py` instead of the FastAPI web app, install `streamlit` and `mcp` (`pip install streamlit mcp`) and run:
> ```bash
> streamlit run app.py
> ```

---

## Deploy to Vercel

This repository is structured for zero-config Vercel deployment (`public/` static assets + `api/index.py` Python serverless function):

1. **Keep Serverless Dependencies Lightweight:**  
   `requirements.txt` and `pyproject.toml` intentionally exclude `chromadb` and `sentence-transformers` (which pull in `torch` and exceed Vercel's serverless bundle size limit). Keep local-only packages in `requirements-local.txt`.
2. **Configure Vercel Environment Variables:**  
   In your Vercel project (**Settings → Environment Variables**), set:
   - `GEMINIAI_API_KEY`
   - `UPSTASH_VECTOR_REST_URL`
   - `UPSTASH_VECTOR_REST_TOKEN`  
   *(Make sure your Upstash Vector index uses `768` dimensions with cosine similarity to match `gemini-embedding-001`.)*
3. **Deploy:**  
   Push to `main` on GitHub (if connected to Vercel Git integration) or run `vercel --prod`.
