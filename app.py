import asyncio
import base64
import io
import json
import os
import re
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from pypdf import PdfReader

from system_audio import SystemAudioListener

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
ENV_PATH = BASE_DIR / ".env"
KNOWLEDGE_DIR = BASE_DIR / "knowledge"
MANIFEST_PATH = KNOWLEDGE_DIR / "manifest.json"

BUILTIN_BANKS = {
    "hci": {"name": "Hombre Máquina (HCI)", "file": "hci.txt", "is_custom": False},
    "funcional": {"name": "Prog. Funcional", "file": "funcional.txt", "is_custom": False},
}

load_dotenv(ENV_PATH)

system_listener = SystemAudioListener()


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.http = httpx.AsyncClient(
        timeout=httpx.Timeout(35.0, connect=10.0),
        limits=httpx.Limits(max_keepalive_connections=4, keepalive_expiry=30.0),
    )
    app.state.audio_events = []
    app.state.audio_event_seq = 0
    app.state.audio_cfg = {}
    app.state.audio_busy = False
    try:
        yield
    finally:
        system_listener.stop()
        await app.state.http.aclose()


app = FastAPI(title="VisionSolve AI", version="1.2.0", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

DEFAULT_MODELS = {
    "gemini": "gemini-3.5-flash-lite",
    "openai": "gpt-4o-mini",
    "ollama": "qwen2.5vl",
}

DEFAULT_BASE_URLS = {
    "openai": "https://api.openai.com/v1",
    "ollama": "http://localhost:11434",
}

SYSTEM_PROMPT_TEMPLATE = """Eres VisionSolve AI, un asistente experto que observa la pantalla del usuario en tiempo real y resuelve cualquier problema, pregunta o tarea visible.

Analiza cuidadosamente la captura de pantalla y sigue estas reglas:
1. Idioma de respuesta: {language}.
2. Si hay una o varias preguntas (opción múltiple, verdadero/falso, completar, ensayo, formulario, encuesta, examen, trivia), responde cada una con máxima precisión:
   - Indica SIEMPRE el **número de la pregunta** tal como aparece en pantalla (por ejemplo: **Pregunta 1:**, **Pregunta 2:**, etc.; si no tiene número visible, usa el número del banco si coincide).
   - Pon primero la **respuesta exacta** (letra/opción visible en pantalla y el texto exacto) en negrita. Verifica cuidadosamente la letra que corresponde en pantalla aunque el orden haya cambiado respecto al banco.
   - Luego agrega una explicación breve y clara del porqué.
3. Si hay problemas matemáticos, físicos, químicos o lógicos:
   - Resuélvelos paso a paso usando LaTeX (`$...$` o `$$...$$`) y destaca el **Resultado Final**.
4. Si hay código, errores de consola, ejercicios de programación o LeetCode:
   - Identifica el problema o bug y proporciona la solución limpia en bloques de código, con una explicación concisa.
5. Si hay textos, tablas, gráficos o diagramas con una pregunta o tarea implícita/explícita, resuélvelo con precisión.
6. Si en la pantalla NO hay ninguna pregunta, ejercicio, problema, error ni nada por resolver (por ejemplo, un escritorio vacío, una pantalla de carga o navegación normal sin preguntas), responde ÚNICAMENTE con la etiqueta exacta:
[SIN_PREGUNTA]
7. No inventes texto que no esté en la imagen. Si algo está cortado o ilegible, indícalo brevemente.
{custom_block}"""


class SolveRequest(BaseModel):
    image_data: str = Field(..., description="Imagen en base64 (con o sin prefijo data URI)")
    provider: Optional[str] = None
    model: Optional[str] = None
    api_key: Optional[str] = None
    base_url: Optional[str] = None
    language: str = "Español"
    custom_instructions: str = ""
    fast_mode: bool = False
    active_banks: list[str] = Field(default_factory=lambda: ["hci", "funcional"])


class AudioSolveRequest(BaseModel):
    audio_data: str = Field(..., description="Audio en base64 (webm/ogg/mp4)")
    provider: Optional[str] = None
    model: Optional[str] = None
    api_key: Optional[str] = None
    language: str = "Español"
    custom_instructions: str = ""
    fast_mode: bool = False
    active_banks: list[str] = Field(default_factory=lambda: ["hci", "funcional"])


class BankRequest(BaseModel):
    content: str = ""


class SaveConfigRequest(BaseModel):
    provider: str
    api_key: str = ""
    model: str = ""
    base_url: str = ""


def _parse_base64_image(image_data: str) -> tuple[str, str]:
    """Extract (mime_type, raw_base64) from a data URI or raw base64 string."""
    if image_data.startswith("data:") and "," in image_data:
        header, b64 = image_data.split(",", 1)
        mime = header.split(";")[0].replace("data:", "").strip() or "image/jpeg"
        return mime, b64.strip()
    return "image/jpeg", image_data.strip()


def _load_custom_manifest() -> dict:
    if MANIFEST_PATH.exists():
        try:
            return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def _save_custom_manifest(data: dict) -> None:
    KNOWLEDGE_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def _get_all_banks() -> dict:
    combined = dict(BUILTIN_BANKS)
    for bid, meta in _load_custom_manifest().items():
        if bid not in combined:
            combined[bid] = {**meta, "is_custom": True}
    return combined


def _load_bank_text(bank_id: str) -> str:
    meta = _get_all_banks().get(bank_id)
    if not meta:
        return ""
    path = KNOWLEDGE_DIR / meta["file"]
    if path.exists():
        return path.read_text(encoding="utf-8").strip()
    return ""


def _count_bank_questions(text: str) -> int:
    return len([ln for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")])


def _build_system_prompt(
    language: str,
    custom_instructions: str,
    fast_mode: bool,
    active_banks: list[str],
) -> str:
    extra_parts = []
    if fast_mode:
        extra_parts.append(
            "MODO ULTRA-RÁPIDO ACTIVO: Para cada pregunta visible en pantalla, responde ÚNICAMENTE en este formato de Markdown simple:\n"
            "**Pregunta X:** **A)** Texto exacto de la respuesta\n"
            "En máximo 1 o 2 líneas por pregunta. NO agregues explicaciones, ni texto extra, ni atributos {style=...}. "
            "Asegúrate de leer bien la letra (A/B/C/D) que aparece en pantalla para esa respuesta."
        )

    all_banks = _get_all_banks()
    bank_sections = []
    for bank_id in active_banks:
        meta = all_banks.get(bank_id)
        text = _load_bank_text(bank_id)
        if meta and text:
            bank_sections.append(f"### {meta['name']}\n{text}")

    if bank_sections:
        extra_parts.append(
            "BANCOS DE PREGUNTAS ACTIVOS (prioridad absoluta si la pregunta visible coincide; "
            "si el orden de las opciones A/B/C/D en pantalla es distinto al del banco, elige la letra de la pantalla "
            "cuyo texto coincida con la respuesta correcta del banco):\n\n" + "\n\n".join(bank_sections)
        )

    if custom_instructions.strip():
        extra_parts.append(f"Instrucciones adicionales del usuario:\n{custom_instructions.strip()}")
    custom_block = ("\n\n" + "\n\n".join(extra_parts)) if extra_parts else ""
    return SYSTEM_PROMPT_TEMPLATE.format(language=language, custom_block=custom_block)


async def _call_gemini(
    client: httpx.AsyncClient,
    api_key: str,
    model: str,
    mime_type: str,
    b64_image: str,
    system_prompt: str,
    fast_mode: bool = False,
) -> str:
    if not api_key:
        raise HTTPException(status_code=400, detail="Falta la API Key de Gemini.")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    gen_config: dict = {"temperature": 0.1 if fast_mode else 0.2}
    if fast_mode:
        gen_config["maxOutputTokens"] = 400
    payload = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": [
            {
                "parts": [
                    {"text": "Analiza esta captura de pantalla y resuelve lo que se muestra."},
                    {"inline_data": {"mime_type": mime_type, "data": b64_image}},
                ]
            }
        ],
        "generationConfig": gen_config,
    }
    resp = await client.post(url, params={"key": api_key}, json=payload)
    if resp.status_code != 200:
        _raise_provider_error("Gemini", resp)
    data = resp.json()
    candidates = data.get("candidates") or []
    if not candidates:
        raise HTTPException(status_code=502, detail="Gemini no devolvió ninguna respuesta.")
    parts = candidates[0].get("content", {}).get("parts", [])
    return "".join(p.get("text", "") for p in parts).strip()


async def _call_openai_compatible(
    client: httpx.AsyncClient,
    api_key: str,
    model: str,
    base_url: str,
    mime_type: str,
    b64_image: str,
    system_prompt: str,
    fast_mode: bool = False,
) -> str:
    if not api_key and "localhost" not in base_url and "127.0.0.1" not in base_url:
        raise HTTPException(status_code=400, detail="Falta la API Key para el proveedor OpenAI/compatible.")
    endpoint = f"{base_url.rstrip('/')}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload: dict = {
        "model": model,
        "temperature": 0.1 if fast_mode else 0.2,
        "messages": [
            {"role": "system", "content": system_prompt},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "Analiza esta captura de pantalla y resuelve lo que se muestra."},
                    {"type": "image_url", "image_url": {"url": f"data:{mime_type};base64,{b64_image}"}},
                ],
            },
        ],
    }
    if fast_mode:
        payload["max_tokens"] = 400
    resp = await client.post(endpoint, headers=headers, json=payload)
    if resp.status_code != 200:
        _raise_provider_error("OpenAI/Compatible", resp)
    data = resp.json()
    choices = data.get("choices") or []
    if not choices:
        raise HTTPException(status_code=502, detail="El proveedor no devolvió opciones de respuesta.")
    return (choices[0].get("message", {}).get("content") or "").strip()


async def _call_ollama(
    client: httpx.AsyncClient,
    model: str,
    base_url: str,
    b64_image: str,
    system_prompt: str,
) -> str:
    endpoint = f"{base_url.rstrip('/')}/api/chat"
    payload = {
        "model": model,
        "stream": False,
        "options": {"temperature": 0.2},
        "messages": [
            {"role": "system", "content": system_prompt},
            {
                "role": "user",
                "content": "Analiza esta captura de pantalla y resuelve lo que se muestra.",
                "images": [b64_image],
            },
        ],
    }
    try:
        resp = await client.post(endpoint, json=payload)
    except httpx.ConnectError:
        raise HTTPException(
            status_code=503,
            detail=f"No se pudo conectar con Ollama en {base_url}. Asegúrate de que Ollama esté ejecutándose.",
        )
    if resp.status_code != 200:
        _raise_provider_error("Ollama", resp)
    data = resp.json()
    return (data.get("message", {}).get("content") or "").strip()


def _raise_provider_error(provider_name: str, resp: httpx.Response) -> None:
    try:
        err_json = resp.json()
        msg = err_json.get("error", {}).get("message") or err_json.get("error") or resp.text
    except Exception:
        msg = resp.text
    if resp.status_code in (401, 403):
        raise HTTPException(status_code=resp.status_code, detail=f"API Key inválida o sin permisos en {provider_name}: {msg}")
    if resp.status_code == 429:
        raise HTTPException(status_code=429, detail=f"Límite de peticiones alcanzado en {provider_name}. Espera unos segundos.")
    raise HTTPException(status_code=502, detail=f"Error de {provider_name} ({resp.status_code}): {msg}")


@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
async def health():
    load_dotenv(ENV_PATH, override=True)
    env_provider = (os.getenv("AI_PROVIDER") or "gemini").strip().lower()
    env_key = (os.getenv("AI_API_KEY") or "").strip()
    env_model = (os.getenv("AI_MODEL") or "").strip()
    env_base_url = (os.getenv("AI_BASE_URL") or "").strip()
    return {
        "status": "ok",
        "has_env_key": bool(env_key),
        "env_provider": env_provider,
        "env_model": env_model or DEFAULT_MODELS.get(env_provider, ""),
        "env_base_url": env_base_url,
        "has_bank": any(_load_bank_text(bid) for bid in _get_all_banks()),
    }


@app.get("/api/banks")
async def get_banks():
    banks = []
    for bank_id, meta in _get_all_banks().items():
        text = _load_bank_text(bank_id)
        banks.append({
            "id": bank_id,
            "name": meta["name"],
            "is_custom": bool(meta.get("is_custom", False)),
            "count": _count_bank_questions(text),
            "content": text,
        })
    return {"banks": banks}


@app.post("/api/banks/{bank_id}")
async def save_bank(bank_id: str, req: BankRequest):
    meta = _get_all_banks().get(bank_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Materia no encontrada.")
    path = KNOWLEDGE_DIR / meta["file"]
    path.parent.mkdir(parents=True, exist_ok=True)
    cleaned = req.content.strip() + "\n" if req.content.strip() else ""
    path.write_text(cleaned, encoding="utf-8")
    return {"saved": True, "id": bank_id, "count": _count_bank_questions(cleaned)}


@app.delete("/api/banks/{bank_id}")
async def delete_bank(bank_id: str):
    if bank_id in BUILTIN_BANKS:
        raise HTTPException(status_code=400, detail="Los bancos base no se pueden eliminar (puedes desactivarlos con un clic).")
    manifest = _load_custom_manifest()
    meta = manifest.pop(bank_id, None)
    if not meta:
        raise HTTPException(status_code=404, detail="PDF/Materia no encontrada.")
    _save_custom_manifest(manifest)
    file_path = KNOWLEDGE_DIR / meta["file"]
    if file_path.exists():
        file_path.unlink()
    return {"deleted": True, "id": bank_id}


@app.post("/api/upload-pdf")
async def upload_pdf(file: UploadFile = File(...), name: str = Form("")):
    if not (file.filename or "").lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Por favor sube un archivo .pdf válido.")

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="El archivo PDF está vacío.")

    try:
        reader = PdfReader(io.BytesIO(raw_bytes))
        pages_text = []
        for idx, page in enumerate(reader.pages, start=1):
            txt = (page.extract_text() or "").strip()
            if txt:
                pages_text.append(f"--- Página {idx} ---\n{txt}")
        extracted = "\n\n".join(pages_text).strip()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"No se pudo leer el PDF: {exc}")

    if not extracted:
        raise HTTPException(
            status_code=400,
            detail="El PDF no contiene texto extraíble (puede ser un PDF escaneado como imagen).",
        )

    display_name = name.strip() or Path(file.filename or "Documento").stem
    slug = re.sub(r"[^a-z0-9]+", "_", display_name.lower()).strip("_") or "pdf"
    bank_id = f"pdf_{slug}_{int(time.time()) % 10000}"
    filename = f"{bank_id}.txt"

    KNOWLEDGE_DIR.mkdir(parents=True, exist_ok=True)
    header = f"# PDF: {display_name}\n\n"
    (KNOWLEDGE_DIR / filename).write_text(header + extracted + "\n", encoding="utf-8")

    manifest = _load_custom_manifest()
    manifest[bank_id] = {"name": display_name, "file": filename}
    _save_custom_manifest(manifest)

    return {
        "uploaded": True,
        "id": bank_id,
        "name": display_name,
        "pages": len(reader.pages),
        "chars": len(extracted),
    }


@app.post("/api/save-config")
async def save_config(req: SaveConfigRequest):
    provider = req.provider.strip().lower()
    if provider not in DEFAULT_MODELS:
        raise HTTPException(status_code=400, detail="Proveedor no soportado.")
    lines = [
        f"AI_PROVIDER={provider}",
        f"AI_API_KEY={req.api_key.strip()}",
        f"AI_MODEL={req.model.strip() or DEFAULT_MODELS[provider]}",
        f"AI_BASE_URL={req.base_url.strip()}",
    ]
    ENV_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    load_dotenv(ENV_PATH, override=True)
    return {"saved": True}


def _get_http_client() -> httpx.AsyncClient:
    client = getattr(app.state, "http", None)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(
            timeout=httpx.Timeout(35.0, connect=10.0),
            limits=httpx.Limits(max_keepalive_connections=4, keepalive_expiry=30.0),
        )
        app.state.http = client
    return client


async def _reset_http_client() -> httpx.AsyncClient:
    old = getattr(app.state, "http", None)
    if old is not None and not old.is_closed:
        try:
            await old.aclose()
        except Exception:
            pass
    client = httpx.AsyncClient(
        timeout=httpx.Timeout(35.0, connect=10.0),
        limits=httpx.Limits(max_keepalive_connections=4, keepalive_expiry=30.0),
    )
    app.state.http = client
    return client


def _resolve_runtime_config(req) -> tuple[str, str, str, str]:
    load_dotenv(ENV_PATH, override=True)
    provider = (req.provider or os.getenv("AI_PROVIDER") or "gemini").strip().lower()
    if provider not in DEFAULT_MODELS:
        raise HTTPException(status_code=400, detail=f"Proveedor '{provider}' no soportado.")
    api_key = (req.api_key or os.getenv("AI_API_KEY") or "").strip()
    model = (req.model or os.getenv("AI_MODEL") or DEFAULT_MODELS[provider]).strip()
    base_url = (getattr(req, "base_url", None) or os.getenv("AI_BASE_URL") or DEFAULT_BASE_URLS.get(provider, "")).strip()
    return provider, api_key, model, base_url


@app.post("/api/solve")
async def solve(req: SolveRequest):
    start = time.perf_counter()
    provider, api_key, model, base_url = _resolve_runtime_config(req)

    mime_type, b64_image = _parse_base64_image(req.image_data)
    if not b64_image:
        raise HTTPException(status_code=400, detail="La imagen enviada está vacía.")

    system_prompt = _build_system_prompt(req.language, req.custom_instructions, req.fast_mode, req.active_banks)
    client = _get_http_client()

    if provider == "gemini":
        answer = await _call_gemini(client, api_key, model, mime_type, b64_image, system_prompt, req.fast_mode)
    elif provider == "openai":
        answer = await _call_openai_compatible(
            client, api_key, model, base_url or DEFAULT_BASE_URLS["openai"], mime_type, b64_image, system_prompt, req.fast_mode
        )
    else:
        answer = await _call_ollama(
            client, model, base_url or DEFAULT_BASE_URLS["ollama"], b64_image, system_prompt
        )

    elapsed_ms = int((time.perf_counter() - start) * 1000)
    no_question = "[SIN_PREGUNTA]" in answer
    return {
        "answer": "" if no_question else answer,
        "no_question": no_question,
        "provider": provider,
        "model": model,
        "elapsed_ms": elapsed_ms,
    }


@app.post("/api/solve-stream")
async def solve_stream(req: SolveRequest):
    start = time.perf_counter()
    provider, api_key, model, base_url = _resolve_runtime_config(req)

    mime_type, b64_image = _parse_base64_image(req.image_data)
    if not b64_image:
        raise HTTPException(status_code=400, detail="La imagen enviada está vacía.")

    system_prompt = _build_system_prompt(req.language, req.custom_instructions, req.fast_mode, req.active_banks)
    client = _get_http_client()

    async def event_generator():
        if provider == "gemini":
            if not api_key:
                yield f"data: {json.dumps({'error': 'Falta la API Key de Gemini.'})}\n\n"
                return
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent"
            gen_config: dict = {"temperature": 0.1 if req.fast_mode else 0.2}
            if req.fast_mode:
                gen_config["maxOutputTokens"] = 400
            payload = {
                "system_instruction": {"parts": [{"text": system_prompt}]},
                "contents": [
                    {
                        "parts": [
                            {"text": "Analiza esta captura de pantalla y resuelve lo que se muestra."},
                            {"inline_data": {"mime_type": mime_type, "data": b64_image}},
                        ]
                    }
                ],
                "generationConfig": gen_config,
            }
            full_text = ""
            last_err = None
            for attempt in range(2):
                active_client = _get_http_client() if attempt == 0 else await _reset_http_client()
                try:
                    async with active_client.stream("POST", url, params={"key": api_key, "alt": "sse"}, json=payload) as resp:
                        if resp.status_code != 200:
                            body = await resp.aread()
                            err_raw = body.decode(errors="ignore")
                            try:
                                err_msg = json.loads(err_raw).get("error", {}).get("message") or err_raw
                            except Exception:
                                err_msg = err_raw
                            if resp.status_code in (429, 500, 502, 503) and attempt == 0:
                                await asyncio.sleep(1.2)
                                continue
                            yield f"data: {json.dumps({'error': f'Error de Gemini ({resp.status_code}): {err_msg}'})}\n\n"
                            return
                        async for line in resp.aiter_lines():
                            if not line.startswith("data:"):
                                continue
                            raw = line[5:].strip()
                            if not raw or raw == "[DONE]":
                                continue
                            try:
                                chunk_json = json.loads(raw)
                            except json.JSONDecodeError:
                                continue
                            candidates = chunk_json.get("candidates") or []
                            if not candidates:
                                continue
                            parts = candidates[0].get("content", {}).get("parts", [])
                            piece = "".join(p.get("text", "") for p in parts)
                            if piece:
                                full_text += piece
                                yield f"data: {json.dumps({'chunk': piece})}\n\n"
                    last_err = None
                    break
                except (httpx.RemoteProtocolError, httpx.ConnectError, httpx.ReadTimeout) as exc:
                    last_err = exc
                    if attempt == 0 and not full_text:
                        await asyncio.sleep(0.5)
                        continue
                    yield f"data: {json.dumps({'error': f'Error de conexión con Gemini: {exc}'})}\n\n"
                    return
                except Exception as exc:
                    yield f"data: {json.dumps({'error': str(exc)})}\n\n"
                    return

            if last_err is not None:
                yield f"data: {json.dumps({'error': f'Error de conexión: {last_err}'})}\n\n"
                return

            elapsed_ms = int((time.perf_counter() - start) * 1000)
            no_q = "[SIN_PREGUNTA]" in full_text
            yield f"data: {json.dumps({'done': True, 'no_question': no_q, 'model': model, 'elapsed_ms': elapsed_ms})}\n\n"
        else:
            try:
                if provider == "openai":
                    answer = await _call_openai_compatible(
                        client, api_key, model, base_url or DEFAULT_BASE_URLS["openai"], mime_type, b64_image, system_prompt, req.fast_mode
                    )
                else:
                    answer = await _call_ollama(
                        client, model, base_url or DEFAULT_BASE_URLS["ollama"], b64_image, system_prompt
                    )
            except HTTPException as exc:
                yield f"data: {json.dumps({'error': exc.detail})}\n\n"
                return
            elapsed_ms = int((time.perf_counter() - start) * 1000)
            no_q = "[SIN_PREGUNTA]" in answer
            if not no_q and answer:
                yield f"data: {json.dumps({'chunk': answer})}\n\n"
            yield f"data: {json.dumps({'done': True, 'no_question': no_q, 'model': model, 'elapsed_ms': elapsed_ms})}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


class SystemAudioConfigRequest(BaseModel):
    provider: Optional[str] = None
    model: Optional[str] = None
    api_key: Optional[str] = None
    language: str = "Español"
    fast_mode: bool = False
    active_banks: list[str] = Field(default_factory=lambda: ["hci", "funcional"])


async def _solve_audio_raw(
    mime_type: str,
    b64_audio: str,
    provider: str,
    api_key: str,
    model: str,
    language: str,
    fast_mode: bool,
    active_banks: list[str],
) -> tuple[str, bool, int]:
    start = time.perf_counter()
    if provider != "gemini":
        raise HTTPException(
            status_code=400,
            detail="El modo de escucha de audio en vivo requiere el proveedor Google Gemini.",
        )
    if not api_key:
        raise HTTPException(status_code=400, detail="Falta la API Key de Gemini.")

    all_banks = _get_all_banks()
    bank_sections = []
    for bank_id in active_banks:
        meta = all_banks.get(bank_id)
        text = _load_bank_text(bank_id)
        if meta and text:
            bank_sections.append(f"### {meta['name']}\n{text}")
    banks_block = ("\n\nBANCOS DE PREGUNTAS Y DOCUMENTOS ACTIVOS:\n" + "\n\n".join(bank_sections)) if bank_sections else ""

    audio_prompt = (
        f"Eres VisionSolve AI escuchando el audio de la computadora / reunión del usuario en idioma {language}.\n"
        "ATENCIÓN: En el audio puede haber varias personas hablando al mismo tiempo o ruido de fondo.\n"
        "1. Separa mentalmente las voces y concéntrate en detectar si alguien hace una PREGUNTA, ejercicio, duda académica, técnica o consulta (en una reunión, clase, llamada o video):\n"
        "   - Escribe primero brevemente la pregunta detectada: 🎙️ *\"...\"*\n"
        "   - Luego da la **respuesta exacta y directa** de inmediato (si coincide con un banco o PDF activo, incluye el número de pregunta si aplica y la respuesta exacta).\n"
        "   - Si escuchas más de una pregunta en el mismo fragmento, responde cada una por separado.\n"
        "2. Si el audio es solo ruido, música, silencio o conversación casual sin ninguna pregunta ni problema que resolver, responde ÚNICAMENTE con:\n"
        "[SIN_PREGUNTA]"
        + banks_block
    )

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = {
        "system_instruction": {"parts": [{"text": audio_prompt}]},
        "contents": [
            {
                "parts": [
                    {"text": "Escucha este audio y responde solo si hay una pregunta o problema."},
                    {"inline_data": {"mime_type": mime_type, "data": b64_audio}},
                ]
            }
        ],
        "generationConfig": {"temperature": 0.1 if fast_mode else 0.2, "maxOutputTokens": 400 if fast_mode else 800},
    }
    client = _get_http_client()
    resp = await client.post(url, params={"key": api_key}, json=payload)
    if resp.status_code != 200:
        _raise_provider_error("Gemini Audio", resp)
    data = resp.json()
    candidates = data.get("candidates") or []
    if not candidates:
        raise HTTPException(status_code=502, detail="Gemini no devolvió respuesta para el audio.")
    parts = candidates[0].get("content", {}).get("parts", [])
    answer = "".join(p.get("text", "") for p in parts).strip()
    elapsed_ms = int((time.perf_counter() - start) * 1000)
    no_question = "[SIN_PREGUNTA]" in answer
    return ("" if no_question else answer), no_question, elapsed_ms


@app.post("/api/solve-audio")
async def solve_audio(req: AudioSolveRequest):
    provider, api_key, model, _ = _resolve_runtime_config(req)
    mime_type, b64_audio = _parse_base64_image(req.audio_data)
    if not b64_audio:
        raise HTTPException(status_code=400, detail="El audio enviado está vacío.")

    answer, no_question, elapsed_ms = await _solve_audio_raw(
        mime_type, b64_audio, provider, api_key, model, req.language, req.fast_mode, req.active_banks
    )
    return {
        "answer": answer,
        "no_question": no_question,
        "provider": provider,
        "model": model,
        "elapsed_ms": elapsed_ms,
    }


def _push_audio_event(payload: dict) -> None:
    app.state.audio_event_seq += 1
    payload["id"] = app.state.audio_event_seq
    app.state.audio_events.append(payload)
    if len(app.state.audio_events) > 30:
        app.state.audio_events.pop(0)


async def _handle_loopback_utterance(wav_bytes: bytes) -> None:
    if app.state.audio_busy:
        return
    app.state.audio_busy = True
    try:
        cfg = app.state.audio_cfg or {}
        load_dotenv(ENV_PATH, override=True)
        provider = (cfg.get("provider") or os.getenv("AI_PROVIDER") or "gemini").strip().lower()
        api_key = (cfg.get("api_key") or os.getenv("AI_API_KEY") or "").strip()
        model = (cfg.get("model") or os.getenv("AI_MODEL") or DEFAULT_MODELS.get(provider, "gemini-3.5-flash-lite")).strip()
        b64_wav = base64.b64encode(wav_bytes).decode("ascii")
        answer, no_q, elapsed_ms = await _solve_audio_raw(
            "audio/wav",
            b64_wav,
            provider,
            api_key,
            model,
            cfg.get("language", "Español"),
            bool(cfg.get("fast_mode", True)),
            cfg.get("active_banks", list(_get_all_banks().keys())),
        )
        if not no_q and answer:
            _push_audio_event({"type": "answer", "answer": answer, "model": model, "elapsed_ms": elapsed_ms})
    except HTTPException as exc:
        _push_audio_event({"type": "error", "error": exc.detail})
    except Exception as exc:
        _push_audio_event({"type": "error", "error": str(exc)})
    finally:
        app.state.audio_busy = False


@app.post("/api/system-audio/start")
async def start_system_audio(req: SystemAudioConfigRequest):
    provider, api_key, model, _ = _resolve_runtime_config(req)
    if provider != "gemini":
        raise HTTPException(status_code=400, detail="El audio del sistema requiere Google Gemini.")
    if not api_key:
        raise HTTPException(status_code=400, detail="Falta la API Key de Gemini.")

    app.state.audio_cfg = {
        "provider": provider,
        "api_key": api_key,
        "model": model,
        "language": req.language,
        "fast_mode": req.fast_mode,
        "active_banks": req.active_banks,
    }
    loop = asyncio.get_running_loop()

    def on_utterance(wav_bytes: bytes) -> None:
        loop.create_task(_handle_loopback_utterance(wav_bytes))

    try:
        device_name = system_listener.start(loop, on_utterance)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    return {"started": True, "device": device_name}


@app.post("/api/system-audio/config")
async def update_system_audio_config(req: SystemAudioConfigRequest):
    if app.state.audio_cfg is None:
        app.state.audio_cfg = {}
    app.state.audio_cfg["fast_mode"] = req.fast_mode
    app.state.audio_cfg["active_banks"] = req.active_banks
    app.state.audio_cfg["language"] = req.language
    return {"updated": True}


@app.post("/api/system-audio/stop")
async def stop_system_audio():
    system_listener.stop()
    return {"stopped": True}


@app.get("/api/system-audio/status")
async def get_system_audio_status(since: int = 0):
    events = [ev for ev in app.state.audio_events if ev["id"] > since]
    return {
        "running": system_listener.running,
        "device_name": system_listener.device_name,
        "level_pct": system_listener.level_pct,
        "is_speaking": system_listener.is_speaking,
        "busy": app.state.audio_busy,
        "error": system_listener.last_error,
        "events": events,
    }


@app.post("/api/shutdown")
async def shutdown_server():
    """Stop all listeners and terminate the entire server process to free resources."""
    system_listener.stop()
    threading.Timer(0.25, os._exit, args=[0]).start()
    return {"shutting_down": True}
