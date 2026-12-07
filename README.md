# VisionSolve AI — Lector y Resolvedor Automático de Pantalla

Programa web local que comparte tu pantalla, detecta automáticamente cuando aparece contenido nuevo y resuelve cualquier pregunta, ejercicio matemático, código, formulario o texto **sin necesidad de presionar botones**.

## Características principales

- **100% Automático (sin botones)**: Una vez que eliges la pantalla o ventana a compartir, detecta cambios en tiempo real, espera a que la pantalla se estabilice (para no dispararse mientras haces scroll) y resuelve automáticamente.
- **Cualquier formato**:
  - Preguntas de opción múltiple, verdadero/falso o abiertas.
  - Matemáticas, física y química (con renderizado de fórmulas en LaTeX).
  - Código, errores de consola y ejercicios de programación.
  - Tablas, gráficos y lectura de texto en cualquier idioma.
- **Múltiples proveedores de IA**:
  - **Google Gemini** (`gemini-3.5-flash-lite` por defecto, rápido y con capa gratuita en Google AI Studio).
  - **OpenAI / OpenRouter / Groq** (`gpt-4o-mini` u otro modelo compatible con visión).
  - **Ollama Local** (`qwen2.5vl`, `llama3.2-vision`, etc., 100% gratis y sin internet).
- **Historial de sesión**: Guarda las respuestas recientes para consultarlas en cualquier momento.

## Requisitos previos

- **Python 3.10 o superior** ([python.org/downloads](https://www.python.org/downloads/) — al instalar en Windows, marca **"Add Python to PATH"**).

## Cómo iniciar

1. Haz doble clic en `iniciar.bat` (la primera vez instalará automáticamente las dependencias y abrirá el navegador en `http://localhost:8765` en cuanto el servidor esté listo).
   También puedes iniciarlo manualmente en terminal:
   ```powershell
   .\.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8765
   ```
3. Haz clic en **⚙️ Configurar** para pegar tu API Key (por ejemplo de [Google AI Studio](https://aistudio.google.com/apikey)) o seleccionar **Ollama Local**.
4. Haz clic en **🖥️ Compartir Pantalla**, selecciona la ventana, pestaña o monitor donde están tus preguntas y listo: el programa leerá y resolverá todo automáticamente conforme cambie la pantalla.

> **Consejo:** Comparte una ventana específica o un segundo monitor para evitar que el programa capture su propia ventana de respuestas.
