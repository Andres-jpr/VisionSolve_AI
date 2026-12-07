import os
import time
from pathlib import Path
from typing import Optional

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
ENV_PATH = BASE_DIR / ".env"
KNOWLEDGE_DIR = BASE_DIR / "knowledge"

SUBJECT_BANKS = {
    "hci": {"name": "Hombre Máquina (HCI)", "file": "hci.txt"},
    "funcional": {"name": "Prog. Funcional", "file": "funcional.txt"},
}

load_dotenv(ENV_PATH)

app = FastAPI(title="VisionSolve AI", version="1.0.0")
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


def _load_bank_text(bank_id: str) -> str:
    meta = SUBJECT_BANKS.get(bank_id)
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
            "MODO ULTRA-RÁPIDO ACTIVO: Para cada pregunta visible en pantalla, responde ÚNICAMENTE en el formato:\n"
            "**Pregunta X:** **[Letra visible]) [Texto exacto de la respuesta]**\n"
            "En máximo 1 o 2 líneas por pregunta. NO agregues explicaciones ni texto extra. "
            "Asegúrate de leer bien la letra (A/B/C/D) que aparece en pantalla para esa respuesta."
        )

    bank_sections = []
    for bank_id in active_banks:
        meta = SUBJECT_BANKS.get(bank_id)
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
        "has_bank": any(_load_bank_text(bid) for bid in SUBJECT_BANKS),
    }


@app.get("/api/banks")
async def get_banks():
    banks = []
    for bank_id, meta in SUBJECT_BANKS.items():
        text = _load_bank_text(bank_id)
        banks.append({
            "id": bank_id,
            "name": meta["name"],
            "count": _count_bank_questions(text),
            "content": text,
        })
    return {"banks": banks}


@app.post("/api/banks/{bank_id}")
async def save_bank(bank_id: str, req: BankRequest):
    meta = SUBJECT_BANKS.get(bank_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Materia no encontrada.")
    path = KNOWLEDGE_DIR / meta["file"]
    path.parent.mkdir(parents=True, exist_ok=True)
    cleaned = req.content.strip() + "\n" if req.content.strip() else ""
    path.write_text(cleaned, encoding="utf-8")
    return {"saved": True, "id": bank_id, "count": _count_bank_questions(cleaned)}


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


@app.post("/api/solve")
async def solve(req: SolveRequest):
    start = time.perf_counter()
    load_dotenv(ENV_PATH, override=True)

    provider = (req.provider or os.getenv("AI_PROVIDER") or "gemini").strip().lower()
    if provider not in DEFAULT_MODELS:
        raise HTTPException(status_code=400, detail=f"Proveedor '{provider}' no soportado.")

    api_key = (req.api_key or os.getenv("AI_API_KEY") or "").strip()
    model = (req.model or os.getenv("AI_MODEL") or DEFAULT_MODELS[provider]).strip()
    base_url = (req.base_url or os.getenv("AI_BASE_URL") or DEFAULT_BASE_URLS.get(provider, "")).strip()

    mime_type, b64_image = _parse_base64_image(req.image_data)
    if not b64_image:
        raise HTTPException(status_code=400, detail="La imagen enviada está vacía.")

    system_prompt = _build_system_prompt(req.language, req.custom_instructions, req.fast_mode, req.active_banks)

    async with httpx.AsyncClient(timeout=60.0) as client:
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
