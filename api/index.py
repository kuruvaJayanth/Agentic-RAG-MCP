import os
import re
import uuid
import io
import json
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from dotenv import load_dotenv

from google import genai
from google.genai import types

from pypdf import PdfReader
from docx import Document as DocxDocument


# ==================================================
# Environment
# ==================================================

PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(PROJECT_ROOT / ".env")

GEMINIAI_API_KEY = os.getenv("GEMINIAI_API_KEY")
UPSTASH_VECTOR_REST_URL = os.getenv("UPSTASH_VECTOR_REST_URL")
UPSTASH_VECTOR_REST_TOKEN = os.getenv("UPSTASH_VECTOR_REST_TOKEN")

if not GEMINIAI_API_KEY:
    raise ValueError("GEMINIAI_API_KEY is not set")


# ==================================================
# Clients
# ==================================================

gemini = genai.Client(
    api_key=GEMINIAI_API_KEY
)

USE_UPSTASH = bool(
    UPSTASH_VECTOR_REST_URL and UPSTASH_VECTOR_REST_TOKEN
)

vector_index = None
local_collection = None
_local_embedder = None

if USE_UPSTASH:
    from upstash_vector import Index

    vector_index = Index(
        url=UPSTASH_VECTOR_REST_URL,
        token=UPSTASH_VECTOR_REST_TOKEN
    )
else:
    import chromadb

    chroma_client = chromadb.PersistentClient(
        path=str(PROJECT_ROOT / "vectorstore")
    )
    local_collection = chroma_client.get_or_create_collection(
        name="web_documents"
    )


def _get_local_embedder():
    """Lazily load the local sentence-transformer model for offline ChromaDB embeddings."""
    global _local_embedder
    if _local_embedder is None:
        from sentence_transformers import SentenceTransformer

        try:
            _local_embedder = SentenceTransformer(
                "all-MiniLM-L6-v2",
                local_files_only=True
            )
        except Exception:
            _local_embedder = SentenceTransformer("all-MiniLM-L6-v2")
    return _local_embedder


# ==================================================
# FastAPI
# ==================================================

app = FastAPI(
    title="Agentic RAG + MCP API",
    description="Intelligent Multi-Document Research & Comparison Assistant",
    version="2.0.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ==================================================
# Request Models
# ==================================================

class ChatMessage(BaseModel):
    role: str
    content: str


class AskRequest(BaseModel):
    question: str
    document_name: str = ""
    document_names: list[str] = []
    chat_history: list[ChatMessage] = []
    compare_mode: bool = False
    language: str = "English"


class StudioRequest(BaseModel):
    mode: str
    document_names: list[str] = []
    language: str = "English"
    topic: str = ""


class FlashcardItem(BaseModel):
    front: str
    back: str
    source: str


class FlashcardsDeck(BaseModel):
    title: str
    cards: list[FlashcardItem]


class MindMapLeaf(BaseModel):
    name: str
    summary: str


class MindMapBranch(BaseModel):
    name: str
    summary: str
    children: list[MindMapLeaf]


class MindMapRoot(BaseModel):
    name: str
    summary: str
    children: list[MindMapBranch]


# ==================================================
# Text Cleaning & Chunking
# ==================================================

def clean_text(text: str) -> str:
    text = text.replace("\x00", " ")
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def create_chunks(
    text: str,
    chunk_size: int = 1200,
    overlap: int = 200
) -> list[str]:
    text = clean_text(text)

    if not text:
        return []

    chunks = []
    start = 0

    while start < len(text):
        end = min(start + chunk_size, len(text))
        chunk = text[start:end].strip()

        if chunk:
            chunks.append(chunk)

        if end >= len(text):
            break

        start = end - overlap

    return chunks


def _extract_pdf_chunks(filename: str, file_bytes: bytes) -> list[dict]:
    """Extract text chunks per page from a PDF file."""
    reader = PdfReader(io.BytesIO(file_bytes))
    all_chunks = []

    for page_number, page in enumerate(reader.pages, start=1):
        page_text = page.extract_text()
        if not page_text:
            continue

        for chunk in create_chunks(page_text):
            all_chunks.append({
                "text": chunk,
                "page": page_number,
                "document": filename,
                "doc_type": "pdf",
            })

    return all_chunks


def _extract_docx_chunks(filename: str, file_bytes: bytes) -> list[dict]:
    """Extract paragraph and table text chunks from a Word (.docx) file."""
    doc = DocxDocument(io.BytesIO(file_bytes))
    blocks = []

    for paragraph in doc.paragraphs:
        text = clean_text(paragraph.text)
        if text:
            blocks.append(text)

    for table in doc.tables:
        for row in table.rows:
            row_cells = [clean_text(cell.text) for cell in row.cells]
            row_text = " | ".join(cell for cell in row_cells if cell)
            if row_text:
                blocks.append(row_text)

    combined = "\n".join(blocks)
    raw_chunks = create_chunks(combined)

    return [
        {
            "text": chunk,
            "page": idx + 1,
            "document": filename,
            "doc_type": "docx",
        }
        for idx, chunk in enumerate(raw_chunks)
    ]


def extract_document_chunks(filename: str, file_bytes: bytes) -> list[dict]:
    """Dispatch extraction by supported document extension (.pdf or .docx)."""
    lower_name = filename.lower()

    if lower_name.endswith(".pdf"):
        return _extract_pdf_chunks(filename, file_bytes)
    if lower_name.endswith(".docx"):
        return _extract_docx_chunks(filename, file_bytes)
    if lower_name.endswith(".doc"):
        raise HTTPException(
            status_code=400,
            detail=(
                f"Legacy .doc format is not supported ({filename}). "
                "Please save the Word document as .docx or .pdf."
            )
        )

    raise HTTPException(
        status_code=400,
        detail=f"Unsupported file type for '{filename}'. Only .pdf and .docx are allowed."
    )


# ==================================================
# Embeddings
# ==================================================

def get_embedding(text: str, task_type: str) -> list[float]:
    if not USE_UPSTASH:
        return _get_local_embedder().encode(text).tolist()

    response = gemini.models.embed_content(
        model="gemini-embedding-001",
        contents=text,
        config=types.EmbedContentConfig(
            task_type=task_type,
            output_dimensionality=768
        )
    )
    return response.embeddings[0].values


def get_embeddings(texts: list[str], task_type: str) -> list[list[float]]:
    if not texts:
        return []

    if not USE_UPSTASH:
        return _get_local_embedder().encode(texts).tolist()

    all_embeddings = []
    for start in range(0, len(texts), 100):
        batch = texts[start:start + 100]
        response = gemini.models.embed_content(
            model="gemini-embedding-001",
            contents=batch,
            config=types.EmbedContentConfig(
                task_type=task_type,
                output_dimensionality=768
            )
        )
        all_embeddings.extend(
            embedding.values for embedding in response.embeddings
        )

    return all_embeddings


# ==================================================
# Vector Store Helpers (Upstash or Local ChromaDB)
# ==================================================

def _list_indexed_documents() -> list[str]:
    names = set()

    if USE_UPSTASH:
        cursor = "0"
        while True:
            result = vector_index.range(
                cursor=cursor,
                limit=1000,
                include_vectors=False,
                include_metadata=True,
                include_data=False
            )
            for vector_info in result.vectors:
                metadata = vector_info.metadata or {}
                if metadata.get("type") == "chunk":
                    doc_name = metadata.get("document")
                    if doc_name:
                        names.add(doc_name)
            cursor = result.next_cursor
            if cursor == "":
                break
    else:
        if local_collection.count() > 0:
            result = local_collection.get(include=["metadatas"])
            for metadata in result.get("metadatas") or []:
                if not metadata:
                    continue
                doc_name = metadata.get("document")
                if doc_name:
                    names.add(doc_name)

    return sorted(names)


def _delete_document_chunks(document_name: str) -> int:
    """Remove all indexed chunks belonging to a document. Returns deleted count if known."""
    if USE_UPSTASH:
        cursor = "0"
        ids_to_delete = []
        while True:
            result = vector_index.range(
                cursor=cursor,
                limit=1000,
                include_vectors=False,
                include_metadata=True,
                include_data=False
            )
            for vector_info in result.vectors:
                metadata = vector_info.metadata or {}
                if metadata.get("document") == document_name:
                    ids_to_delete.append(vector_info.id)
            cursor = result.next_cursor
            if cursor == "":
                break
        if ids_to_delete:
            vector_index.delete(ids=ids_to_delete)
        return len(ids_to_delete)

    if local_collection.count() == 0:
        return 0

    existing = local_collection.get(
        where={"document": document_name},
        include=[]
    )
    ids = existing.get("ids") or []
    if ids:
        local_collection.delete(ids=ids)
    return len(ids)


def _upsert_document_chunks(all_chunks: list[dict], embeddings: list[list[float]]) -> None:
    if USE_UPSTASH:
        vectors = [
            {
                "id": str(uuid.uuid4()),
                "vector": embedding,
                "metadata": {
                    "type": "chunk",
                    "document": item["document"],
                    "page": item["page"],
                    "doc_type": item.get("doc_type", "pdf"),
                    "text": item["text"],
                },
            }
            for item, embedding in zip(all_chunks, embeddings)
        ]
        for start in range(0, len(vectors), 100):
            vector_index.upsert(vectors=vectors[start:start + 100])
    else:
        local_collection.upsert(
            ids=[str(uuid.uuid4()) for _ in all_chunks],
            embeddings=embeddings,
            documents=[item["text"] for item in all_chunks],
            metadatas=[
                {
                    "type": "chunk",
                    "document": item["document"],
                    "page": item["page"],
                    "doc_type": item.get("doc_type", "pdf"),
                }
                for item in all_chunks
            ],
        )


def _query_document_chunks(
    query_embedding: list[float],
    document_name: str = "",
    top_k: int = 8
) -> list[dict]:
    retrieved = []

    if USE_UPSTASH:
        if document_name:
            safe_document = document_name.replace("'", "\\'")
            query_filter = f"type = 'chunk' AND document = '{safe_document}'"
        else:
            query_filter = "type = 'chunk'"

        results = vector_index.query(
            vector=query_embedding,
            top_k=top_k,
            include_metadata=True,
            include_vectors=False,
            filter=query_filter
        )

        for result in results:
            metadata = result.metadata or {}
            if metadata.get("type") != "chunk":
                continue
            retrieved.append({
                "text": metadata.get("text", ""),
                "document": metadata.get("document", "Unknown"),
                "page": metadata.get("page", "Unknown"),
                "doc_type": metadata.get("doc_type", "pdf"),
                "score": result.score,
            })
    else:
        total_chunks = local_collection.count()
        if total_chunks == 0:
            return []

        query_kwargs = {
            "query_embeddings": [query_embedding],
            "n_results": min(top_k, total_chunks),
            "include": ["documents", "metadatas", "distances"],
        }
        if document_name:
            query_kwargs["where"] = {"document": document_name}

        results = local_collection.query(**query_kwargs)
        docs = (results.get("documents") or [[]])[0]
        metas = (results.get("metadatas") or [[]])[0]
        dists = (results.get("distances") or [[]])[0]

        for text, metadata, dist in zip(docs, metas, dists):
            metadata = metadata or {}
            retrieved.append({
                "text": text,
                "document": metadata.get("document", "Unknown"),
                "page": metadata.get("page", "Unknown"),
                "doc_type": metadata.get("doc_type", "pdf"),
                "score": 1.0 - float(dist) if dist is not None else 0.0,
            })

    return retrieved


def _get_intro_chunks(document_name: str, limit: int = 2) -> list[dict]:
    """Fetch early chunks (page/section 1..2) so project title and overview are preserved in comparisons."""
    if USE_UPSTASH:
        return []

    if local_collection.count() == 0:
        return []

    results = local_collection.get(
        where={"document": document_name},
        include=["documents", "metadatas"]
    )
    docs = results.get("documents") or []
    metas = results.get("metadatas") or []

    paired = []
    for text, metadata in zip(docs, metas):
        metadata = metadata or {}
        page = metadata.get("page", 9999)
        sort_key = page if isinstance(page, int) else 9999
        paired.append((sort_key, {
            "text": text,
            "document": metadata.get("document", document_name),
            "page": page,
            "doc_type": metadata.get("doc_type", "pdf"),
            "score": 1.0,
        }))

    paired.sort(key=lambda item: item[0])
    return [item[1] for item in paired[:limit]]


def _is_comparison_query(question: str, compare_mode: bool, target_docs: list[str]) -> bool:
    if compare_mode:
        return True
    if len(target_docs) < 2:
        return False
    lowered = question.lower()
    keywords = (
        "compare", "comparison", "comparis", "difference", "differ",
        "similarity", "similar", "versus", " vs ", "all pdf", "all doc",
        "each project", "what they done", "what they did", "overview"
    )
    return any(keyword in lowered for keyword in keywords)


def _retrieve_balanced_context(
    query_embedding: list[float],
    target_docs: list[str],
    is_comparison: bool
) -> list[dict]:
    """Ensure every selected document contributes chunks, avoiding single-document dominance."""
    if len(target_docs) <= 1:
        doc_filter = target_docs[0] if target_docs else ""
        return _query_document_chunks(query_embedding, doc_filter, top_k=8)

    per_doc_k = max(3, min(6, 24 // len(target_docs)))
    retrieved = []
    seen_keys = set()

    for doc_name in target_docs:
        doc_chunks = []

        if is_comparison:
            doc_chunks.extend(_get_intro_chunks(doc_name, limit=2))

        doc_chunks.extend(
            _query_document_chunks(query_embedding, doc_name, top_k=per_doc_k)
        )

        for chunk in doc_chunks:
            dedupe_key = (chunk["document"], chunk["page"], chunk["text"][:120])
            if dedupe_key not in seen_keys:
                seen_keys.add(dedupe_key)
                retrieved.append(chunk)

    return retrieved


# ==================================================
# API Status & Health
# ==================================================

@app.get("/api")
def api_status():
    return {
        "status": "online",
        "message": "Agentic RAG + MCP API is running"
    }


@app.get("/api/health")
def health():
    return {"status": "healthy"}


# ==================================================
# Documents
# ==================================================

@app.get("/api/documents")
def documents():
    try:
        return {"documents": _list_indexed_documents()}
    except Exception as e:
        print("DOCUMENT ERROR:", str(e))
        raise HTTPException(
            status_code=500,
            detail=f"Failed to load documents: {str(e)}"
        )


@app.delete("/api/documents/{document_name:path}")
def delete_document(document_name: str):
    try:
        deleted = _delete_document_chunks(document_name)
        if deleted == 0:
            raise HTTPException(
                status_code=404,
                detail=f"Document '{document_name}' was not found."
            )
        return {
            "success": True,
            "document": document_name,
            "deleted_chunks": deleted,
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=f"Failed to delete document: {str(e)}"
        )


# ==================================================
# Upload PDFs & Word Docs (.pdf, .docx)
# ==================================================

@app.post("/api/upload")
async def upload_documents(
    files: list[UploadFile] = File(default=[]),
    file: Optional[UploadFile] = File(default=None)
):
    incoming_files = list(files)
    if file is not None:
        incoming_files.append(file)

    if not incoming_files:
        raise HTTPException(
            status_code=400,
            detail="Please select at least one PDF or Word (.docx) file."
        )

    try:
        indexed_results = []
        total_chunks = 0

        for upload in incoming_files:
            filename = upload.filename or "untitled"
            file_bytes = await upload.read()

            if not file_bytes:
                raise HTTPException(
                    status_code=400,
                    detail=f"The uploaded file '{filename}' is empty."
                )

            all_chunks = extract_document_chunks(filename, file_bytes)
            if not all_chunks:
                raise HTTPException(
                    status_code=400,
                    detail=f"Could not extract readable text from '{filename}'."
                )

            texts = [item["text"] for item in all_chunks]
            embeddings = get_embeddings(texts, "RETRIEVAL_DOCUMENT")

            _delete_document_chunks(filename)
            _upsert_document_chunks(all_chunks, embeddings)

            chunk_count = len(all_chunks)
            total_chunks += chunk_count
            indexed_results.append({
                "document": filename,
                "chunks": chunk_count,
            })

        doc_count = len(indexed_results)
        noun = "document" if doc_count == 1 else "documents"

        return {
            "success": True,
            "message": f"{doc_count} {noun} uploaded and indexed successfully.",
            "documents": indexed_results,
            "document": indexed_results[-1]["document"],
            "chunks": total_chunks,
        }

    except HTTPException:
        raise
    except Exception as e:
        print("UPLOAD ERROR:", str(e))
        raise HTTPException(
            status_code=500,
            detail=f"Failed to process documents: {str(e)}"
        )


# ==================================================
# Multimodal & RAG Helpers
# ==================================================

_AUDIO_EXT_MIME = {
    ".webm": "audio/webm",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
}

_IMAGE_EXT_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}


def _normalize_mime_type(content_type: Optional[str], filename: str, kind: str) -> str:
    ext_map = _AUDIO_EXT_MIME if kind == "audio" else _IMAGE_EXT_MIME
    base_type = (content_type or "").split(";")[0].strip().lower()

    if base_type.startswith(f"{kind}/"):
        return base_type

    lower_name = (filename or "").lower()
    for ext, mime in ext_map.items():
        if lower_name.endswith(ext):
            return mime

    raise HTTPException(
        status_code=400,
        detail=f"Unsupported {kind} file type for '{filename or kind}'."
    )


GEMINI_MODELS = ("gemini-3.5-flash-lite", "gemini-3.8-flash")


def _generate_gemini_content(
    contents,
    response_mime_type: Optional[str] = None,
    response_schema=None,
) -> str:
    config = None
    if response_mime_type or response_schema:
        config = types.GenerateContentConfig(
            response_mime_type=response_mime_type,
            response_schema=response_schema,
        )

    last_err = None
    for model_name in GEMINI_MODELS:
        try:
            response = gemini.models.generate_content(
                model=model_name,
                contents=contents,
                config=config
            )
            return (response.text or "").strip()
        except Exception as gemini_err:
            last_err = gemini_err
            err_msg = str(gemini_err)
            if "401" in err_msg or "UNAUTHENTICATED" in err_msg or "API key not valid" in err_msg:
                raise HTTPException(
                    status_code=401,
                    detail=(
                        "Gemini API authentication failed. Please set a valid Gemini API key "
                        "in .env as GEMINIAI_API_KEY and restart the server."
                    )
                )
            if "503" in err_msg or "UNAVAILABLE" in err_msg or "429" in err_msg:
                continue
            raise

    raise last_err


def _parse_json_payload(raw_text: str) -> dict:
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        return json.loads(cleaned, strict=False)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", cleaned, re.DOTALL)
        if match:
            return json.loads(match.group(0), strict=False)
        raise


def _resolve_target_docs(
    available_docs: list[str],
    document_name: str = "",
    document_names: Optional[list[str]] = None,
) -> list[str]:
    if document_names:
        return [d for d in document_names if d in available_docs]
    if document_name:
        return [document_name] if document_name in available_docs else []
    return available_docs


def _build_context_block(retrieved: list[dict]) -> str:
    context_parts = []
    for i, item in enumerate(retrieved):
        unit_label = "Section" if item.get("doc_type") == "docx" else "Page"
        context_parts.append(
            f"SOURCE {i + 1}\n"
            f"Document: {item['document']}\n"
            f"{unit_label}: {item['page']}\n"
            f"Content:\n{item['text']}\n"
        )
    return "\n".join(context_parts)


def _transcribe_audio(audio_bytes: bytes, mime_type: str) -> str:
    return _generate_gemini_content([
        (
            "Transcribe this spoken voice message accurately into plain text. "
            "Return ONLY the spoken words, with no labels or extra commentary."
        ),
        types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
    ])


def _extract_image_search_query(image_bytes: bytes, mime_type: str, user_question: str) -> str:
    hint = f" User note: {user_question}" if user_question else ""
    return _generate_gemini_content([
        (
            "Inspect this image and write a concise 1-2 sentence search query capturing any question, "
            "topic, diagram concepts, terms, or text shown so relevant research documents can be retrieved."
            f"{hint} Return ONLY the search query."
        ),
        types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
    ])


def _run_rag_answer(
    *,
    question: str,
    retrieval_query: str,
    document_name: str = "",
    document_names: Optional[list[str]] = None,
    chat_history: Optional[list[ChatMessage]] = None,
    compare_mode: bool = False,
    language: str = "English",
    media_parts: Optional[list] = None,
    transcript: str = "",
    has_image: bool = False,
) -> dict:
    available_docs = _list_indexed_documents()

    if not available_docs:
        return {
            "question": question,
            "transcript": transcript,
            "documents": [],
            "answer": "No documents are uploaded yet. Please upload one or more PDF or Word (.docx) files first.",
            "sources": [],
        }

    target_docs = _resolve_target_docs(available_docs, document_name, document_names)

    if not target_docs:
        return {
            "question": question,
            "transcript": transcript,
            "documents": [],
            "answer": "None of the selected documents were found in the index.",
            "sources": [],
        }

    is_comparison = _is_comparison_query(
        retrieval_query,
        compare_mode,
        target_docs
    )

    query_embedding = get_embedding(retrieval_query, "RETRIEVAL_QUERY")
    retrieved = _retrieve_balanced_context(
        query_embedding,
        target_docs,
        is_comparison
    )

    if not retrieved:
        return {
            "question": question,
            "transcript": transcript,
            "document": target_docs[0] if len(target_docs) == 1 else "All selected documents",
            "documents": target_docs,
            "answer": "No relevant information was found in the selected documents.",
            "sources": [],
        }

    context = _build_context_block(retrieved)

    history_block = ""
    if chat_history:
        recent_history = chat_history[-6:]
        history_lines = [
            f"{msg.role.upper()}: {msg.content}"
            for msg in recent_history
        ]
        history_block = (
            "Previous Conversation in This Chat:\n"
            + "\n".join(history_lines)
            + "\n\n"
        )

    selected_list = ", ".join(target_docs)
    target_language = (language or "English").strip() or "English"

    if is_comparison and len(target_docs) > 1:
        task_instructions = """
You are comparing multiple project documents in a single research chat.
Using ONLY the retrieved document context below:
1. First, summarize what each document/project did (Objective/Problem, Methodology/Approach, Tech Stack/Tools, Key Findings/Results, and Limitations).
2. Next, provide a clean Markdown comparison table comparing all selected documents side-by-side across key dimensions (Project/Document, Objective, Methodology & Tech Stack, Key Results, Limitations).
3. Finally, list key similarities and key differences, citing document names and page/section numbers.
If any detail is missing for a document in the retrieved context, explicitly state "Not mentioned in retrieved context" rather than guessing.
"""
    else:
        task_instructions = """
Answer the user's question using ONLY the retrieved document context below.
If multiple documents are selected, clearly attribute facts to each document name.
If the answer cannot be found in the context, state that the information is not available in the retrieved document context.
Do not invent information.
"""

    multimodal_note = ""
    if has_image:
        multimodal_note = (
            "\nThe user also attached an image/photo. Analyze the image (any handwritten/printed question, "
            "diagram, table, code, or screenshot) and connect or compare it directly against the retrieved document context.\n"
        )

    language_note = (
        f"\nOutput Language Requirement: Write your ENTIRE response (headings, prose, bullet points, and comparison table headers/cells) in {target_language}. "
        "Keep exact document filenames and standard technical acronyms recognizable.\n"
    )

    prompt = f"""
You are an intelligent research assistant.

Selected Documents ({len(target_docs)}): {selected_list}

{task_instructions}{multimodal_note}{language_note}

{history_block}User Question:
{question}

Retrieved Document Context:
{context}

Provide a clear, well-structured Markdown response.
"""

    contents = [prompt, *media_parts] if media_parts else prompt
    answer_text = _generate_gemini_content(contents)

    sources = []
    seen_sources = set()
    for item in retrieved:
        key = (item["document"], item["page"])
        if key not in seen_sources:
            seen_sources.add(key)
            sources.append({
                "document": item["document"],
                "page": item["page"],
                "doc_type": item.get("doc_type", "pdf"),
            })

    return {
        "question": question,
        "transcript": transcript,
        "language": target_language,
        "document": target_docs[0] if len(target_docs) == 1 else f"{len(target_docs)} documents",
        "documents": target_docs,
        "answer": answer_text,
        "sources": sources,
    }


# ==================================================
# Ask / Compare in Single Chat
# ==================================================

@app.post("/api/ask")
def ask(request: AskRequest):
    try:
        return _run_rag_answer(
            question=request.question,
            retrieval_query=request.question,
            document_name=request.document_name,
            document_names=request.document_names,
            chat_history=request.chat_history,
            compare_mode=request.compare_mode,
            language=request.language,
        )
    except HTTPException:
        raise
    except Exception as e:
        print("ASK ERROR:", str(e))
        raise HTTPException(
            status_code=500,
            detail=f"Failed to answer question: {str(e)}"
        )


@app.post("/api/ask-multimodal")
async def ask_multimodal(
    question: str = Form(default=""),
    document_names: str = Form(default="[]"),
    chat_history: str = Form(default="[]"),
    compare_mode: bool = Form(default=False),
    language: str = Form(default="English"),
    audio: Optional[UploadFile] = File(default=None),
    image: Optional[UploadFile] = File(default=None),
):
    try:
        try:
            parsed_doc_names = json.loads(document_names or "[]")
            if not isinstance(parsed_doc_names, list):
                parsed_doc_names = []
        except json.JSONDecodeError:
            parsed_doc_names = []

        try:
            raw_history = json.loads(chat_history or "[]")
            parsed_history = [
                ChatMessage(role=str(m.get("role", "user")), content=str(m.get("content", "")))
                for m in raw_history
                if isinstance(m, dict)
            ]
        except Exception:
            parsed_history = []

        transcript = ""
        media_parts = []
        has_image = False
        query_parts = []

        if question.strip():
            query_parts.append(question.strip())

        if audio is not None:
            audio_bytes = await audio.read()
            if not audio_bytes:
                raise HTTPException(status_code=400, detail="The recorded voice message is empty.")
            audio_mime = _normalize_mime_type(audio.content_type, audio.filename or "voice.webm", "audio")
            transcript = _transcribe_audio(audio_bytes, audio_mime)
            if transcript:
                query_parts.append(transcript)
            media_parts.append(types.Part.from_bytes(data=audio_bytes, mime_type=audio_mime))

        image_query = ""
        if image is not None:
            image_bytes = await image.read()
            if not image_bytes:
                raise HTTPException(status_code=400, detail="The uploaded photo is empty.")
            image_mime = _normalize_mime_type(image.content_type, image.filename or "photo.png", "image")
            has_image = True
            combined_so_far = " ".join(query_parts).strip()
            image_query = _extract_image_search_query(image_bytes, image_mime, combined_so_far)
            media_parts.append(types.Part.from_bytes(data=image_bytes, mime_type=image_mime))

        visible_question = " ".join(query_parts).strip()
        if not visible_question and image_query:
            visible_question = f"Analyze this photo against the uploaded documents: {image_query}"

        if not visible_question:
            raise HTTPException(
                status_code=400,
                detail="Please enter a question, record a voice message, or attach a photo."
            )

        retrieval_query = " ".join(part for part in [*query_parts, image_query] if part).strip()

        return _run_rag_answer(
            question=visible_question,
            retrieval_query=retrieval_query,
            document_names=[str(d) for d in parsed_doc_names],
            chat_history=parsed_history,
            compare_mode=compare_mode,
            language=language,
            media_parts=media_parts,
            transcript=transcript,
            has_image=has_image,
        )

    except HTTPException:
        raise
    except Exception as e:
        print("MULTIMODAL ASK ERROR:", str(e))
        raise HTTPException(
            status_code=500,
            detail=f"Failed to answer multimodal question: {str(e)}"
        )


# ==================================================
# Studio: Flashcards & Mind Map
# ==================================================

@app.post("/api/studio")
def generate_studio_artifact(request: StudioRequest):
    try:
        mode = (request.mode or "").strip().lower()
        if mode not in ("flashcards", "mindmap"):
            raise HTTPException(
                status_code=400,
                detail="Studio mode must be 'flashcards' or 'mindmap'."
            )

        available_docs = _list_indexed_documents()
        if not available_docs:
            raise HTTPException(
                status_code=400,
                detail="Please upload at least one PDF or Word (.docx) document first."
            )

        target_docs = _resolve_target_docs(available_docs, "", request.document_names)
        if not target_docs:
            raise HTTPException(
                status_code=400,
                detail="No matching selected documents were found."
            )

        search_seed = (
            request.topic.strip()
            or "project overview objective methodology architecture datasets key findings limitations"
        )
        query_embedding = get_embedding(search_seed, "RETRIEVAL_QUERY")
        retrieved = _retrieve_balanced_context(
            query_embedding,
            target_docs,
            is_comparison=True
        )

        if not retrieved:
            raise HTTPException(
                status_code=404,
                detail="No document chunks found to generate studio content."
            )

        context = _build_context_block(retrieved)
        target_language = (request.language or "English").strip() or "English"
        selected_list = ", ".join(target_docs)
        topic_line = f"Focus topic: {request.topic.strip()}\n" if request.topic.strip() else ""

        if mode == "flashcards":
            schema_model = FlashcardsDeck
            studio_prompt = f"""
You are a research study assistant. Using ONLY the retrieved context below from ({selected_list}),
generate 8 high-value flashcards covering key concepts, project methodologies, architectures, comparisons, and findings.
{topic_line}
Write all titles, questions (front), and answers (back) in {target_language} (keeping exact document filenames and standard technical terms recognizable).

Retrieved Context:
{context}
"""
        else:
            schema_model = MindMapRoot
            studio_prompt = f"""
You are a research architecture assistant. Using ONLY the retrieved context below from ({selected_list}),
build a hierarchical Mind Map tree organizing the projects, objectives, methodologies/tech stack, findings, and limitations (or comparisons across documents if multiple are selected).
{topic_line}
Write all node names and summaries in {target_language} (keeping exact document filenames and standard technical acronyms recognizable).
Keep node names concise (2-6 words) and include 3-5 main branches with 2-4 child nodes each.

Retrieved Context:
{context}
"""

        raw_json = _generate_gemini_content(
            studio_prompt,
            response_mime_type="application/json",
            response_schema=schema_model
        )
        data = _parse_json_payload(raw_json)

        return {
            "mode": mode,
            "language": target_language,
            "documents": target_docs,
            "data": data,
        }

    except HTTPException:
        raise
    except Exception as e:
        print("STUDIO ERROR:", str(e))
        raise HTTPException(
            status_code=500,
            detail=f"Failed to generate {request.mode}: {str(e)}"
        )


# ==================================================
# Frontend Static Files
# ==================================================

PUBLIC_DIR = PROJECT_ROOT / "public"

if PUBLIC_DIR.exists():
    app.mount(
        "/",
        StaticFiles(directory=str(PUBLIC_DIR), html=True),
        name="public"
    )
else:
    @app.get("/")
    def root():
        return {
            "status": "online",
            "message": "Agentic RAG + MCP API is running"
        }
