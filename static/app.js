// VisionSolve AI — Hands-free screen reading & solving client

const DEFAULT_MODELS = {
  gemini: "gemini-3.5-flash-lite",
  openai: "gpt-4o-mini",
  ollama: "qwen2.5vl",
};

const STORAGE_KEY = "visionsolve_config_v1";

// DOM Elements
const btnShare = document.getElementById("btnShare");
const btnShareIcon = document.getElementById("btnShareIcon");
const btnShareText = document.getElementById("btnShareText");
const btnPause = document.getElementById("btnPause");
const btnConfig = document.getElementById("btnConfig");
const btnSolveNow = document.getElementById("btnSolveNow");
const btnCopy = document.getElementById("btnCopy");
const btnClearHistory = document.getElementById("btnClearHistory");

const statusPill = document.getElementById("statusPill");
const statusText = document.getElementById("statusText");
const autoBadge = document.getElementById("autoBadge");
const scanOverlay = document.getElementById("scanOverlay");

const screenVideo = document.getElementById("screenVideo");
const videoPlaceholder = document.getElementById("videoPlaceholder");
const diffBar = document.getElementById("diffBar");
const diffValue = document.getElementById("diffValue");
const settleBar = document.getElementById("settleBar");
const settleValue = document.getElementById("settleValue");

const sensitivityInput = document.getElementById("sensitivityInput");
const sensitivityLabel = document.getElementById("sensitivityLabel");
const settleDelayInput = document.getElementById("settleDelayInput");
const settleDelayLabel = document.getElementById("settleDelayLabel");
const providerSummary = document.getElementById("providerSummary");
const fastModeToggle = document.getElementById("fastModeToggle");
const useBankToggle = document.getElementById("useBankToggle");
const bankToggleLabel = document.getElementById("bankToggleLabel");

const solutionBody = document.getElementById("solutionBody");
const metaBadge = document.getElementById("metaBadge");
const historyList = document.getElementById("historyList");
const historyCount = document.getElementById("historyCount");

// Modal Elements
const configModal = document.getElementById("configModal");
const btnCloseModal = document.getElementById("btnCloseModal");
const btnCancelConfig = document.getElementById("btnCancelConfig");
const btnSaveConfig = document.getElementById("btnSaveConfig");
const cfgProvider = document.getElementById("cfgProvider");
const cfgApiKey = document.getElementById("cfgApiKey");
const cfgModel = document.getElementById("cfgModel");
const cfgBaseUrl = document.getElementById("cfgBaseUrl");
const cfgLanguage = document.getElementById("cfgLanguage");
const cfgCustom = document.getElementById("cfgCustom");
const cfgBankContent = document.getElementById("cfgBankContent");
const cfgSaveEnv = document.getElementById("cfgSaveEnv");
const apiKeyGroup = document.getElementById("apiKeyGroup");
const baseUrlGroup = document.getElementById("baseUrlGroup");

// State
let mediaStream = null;
let watchTimer = null;
let isPaused = false;
let isSolving = false;
let lastRawAnswer = "";
let historyItems = [];

// Frame comparison state
const diffCanvas = document.createElement("canvas");
diffCanvas.width = 160;
diffCanvas.height = 90;
const diffCtx = diffCanvas.getContext("2d", { willReadFrequently: true });

const captureCanvas = document.createElement("canvas");
const captureCtx = captureCanvas.getContext("2d");

let prevFrameData = null;
let lastSolvedFrameData = null;
let changeDetectedAt = null;
let lastMotionAt = null;
let pendingSolveAfterChange = false;

let config = loadLocalConfig();

function loadLocalConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = {
        provider: "gemini",
        apiKey: "",
        model: "gemini-3.5-flash-lite",
        baseUrl: "",
        language: "Español",
        customInstructions: "",
        ...JSON.parse(raw),
      };
      if (parsed.model === "gemini-2.5-flash") {
        parsed.model = "gemini-3.5-flash-lite";
      }
      return parsed;
    }
  } catch {
    // Ignore malformed localStorage
  }
  return {
    provider: "gemini",
    apiKey: "",
    model: "gemini-3.5-flash-lite",
    baseUrl: "",
    language: "Español",
    customInstructions: "",
  };
}

function saveLocalConfig() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  updateProviderSummary();
}

function updateProviderSummary() {
  const names = {
    gemini: "Gemini",
    openai: "OpenAI / Compatible",
    ollama: "Ollama Local",
  };
  const label = names[config.provider] || config.provider;
  const model = config.model || DEFAULT_MODELS[config.provider] || "";
  providerSummary.textContent = `Proveedor: ${label} (${model})`;
}

function setStatus(state, text) {
  statusPill.dataset.state = state;
  statusText.textContent = text;
}

// Configure Marked + Highlight.js
if (window.marked) {
  window.marked.setOptions({
    breaks: true,
    gfm: true,
    highlight: function (code, lang) {
      if (window.hljs) {
        if (lang && window.hljs.getLanguage(lang)) {
          return window.hljs.highlight(code, { language: lang }).value;
        }
        return window.hljs.highlightAuto(code).value;
      }
      return code;
    },
  });
}

function renderMarkdownWithMath(rawText) {
  if (!window.marked) {
    const pre = document.createElement("pre");
    pre.textContent = rawText;
    solutionBody.innerHTML = "";
    solutionBody.appendChild(pre);
    return;
  }

  // Protect LaTeX blocks from Marked's underscore/asterisk parsing
  const mathBlocks = [];
  const protect = (match) => {
    const idx = mathBlocks.length;
    mathBlocks.push(match);
    return `@@MATH_BLOCK_${idx}@@`;
  };

  let protectedText = rawText
    .replace(/\$\$[\s\S]+?\$\$/g, protect)
    .replace(/\\\[[\s\S]+?\\\]/g, protect)
    .replace(/\\\([\s\S]+?\\\)/g, protect)
    .replace(/(?<!\$)\$(?!\$)([^\n$]+?)\$(?!\$)/g, protect);

  let html = window.marked.parse(protectedText);
  html = html.replace(/@@MATH_BLOCK_(\d+)@@/g, (_, idx) => mathBlocks[Number(idx)]);

  solutionBody.innerHTML = html;

  if (window.renderMathInElement) {
    window.renderMathInElement(solutionBody, {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "$", right: "$", display: false },
        { left: "\\[", right: "\\]", display: true },
        { left: "\\(", right: "\\)", display: false },
      ],
      throwOnError: false,
    });
  }
}

function computeFrameDiffPercent(frameA, frameB) {
  if (!frameA || !frameB || frameA.length !== frameB.length) return 100;
  let diffPixels = 0;
  const totalPixels = frameA.length / 4;
  // Compare RGB channels per pixel; count pixel as changed if average channel diff > 14
  for (let i = 0; i < frameA.length; i += 4) {
    const dr = Math.abs(frameA[i] - frameB[i]);
    const dg = Math.abs(frameA[i + 1] - frameB[i + 1]);
    const db = Math.abs(frameA[i + 2] - frameB[i + 2]);
    if (dr + dg + db > 42) {
      diffPixels++;
    }
  }
  return (diffPixels / totalPixels) * 100;
}

function captureHighResDataUrl() {
  const vw = screenVideo.videoWidth;
  const vh = screenVideo.videoHeight;
  if (!vw || !vh) return null;

  // Scale down to max 1280px wide for faster upload & inference while keeping text crisp
  const maxWidth = 1280;
  const scale = vw > maxWidth ? maxWidth / vw : 1;
  captureCanvas.width = Math.round(vw * scale);
  captureCanvas.height = Math.round(vh * scale);
  captureCtx.drawImage(screenVideo, 0, 0, captureCanvas.width, captureCanvas.height);
  return captureCanvas.toDataURL("image/jpeg", 0.75);
}

async function solveCurrentFrame(reason = "auto") {
  if (!mediaStream || isSolving) return;
  if (screenVideo.videoWidth === 0) return;

  const imageDataUrl = captureHighResDataUrl();
  if (!imageDataUrl) return;

  isSolving = true;
  scanOverlay.hidden = false;
  setStatus("solving", reason === "initial" ? "Analizando pantalla inicial..." : "Cambio detectado — resolviendo...");

  try {
    const resp = await fetch("/api/solve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image_data: imageDataUrl,
        provider: config.provider,
        model: config.model || DEFAULT_MODELS[config.provider],
        api_key: config.apiKey || null,
        base_url: config.baseUrl || null,
        language: config.language || "Español",
        custom_instructions: config.customInstructions || "",
        fast_mode: fastModeToggle.checked,
        use_bank: useBankToggle.checked,
      }),
    });

    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.detail || `Error HTTP ${resp.status}`);
    }

    // Save snapshot of solved frame to avoid duplicate triggers
    diffCtx.drawImage(screenVideo, 0, 0, diffCanvas.width, diffCanvas.height);
    lastSolvedFrameData = new Uint8ClampedArray(
      diffCtx.getImageData(0, 0, diffCanvas.width, diffCanvas.height).data
    );

    if (data.no_question) {
      setStatus("watching", "Observando pantalla (sin preguntas nuevas)");
    } else {
      lastRawAnswer = data.answer;
      renderMarkdownWithMath(data.answer);
      metaBadge.textContent = `${data.model} · ${(data.elapsed_ms / 1000).toFixed(1)}s`;
      metaBadge.hidden = false;
      btnCopy.hidden = false;
      addToHistory(data.answer, data.model, data.elapsed_ms);
      setStatus("watching", "Resuelto — observando nuevos cambios");
    }
  } catch (err) {
    setStatus("error", "Error al analizar");
    solutionBody.innerHTML = `<div class="error-box"><strong>Error:</strong> ${escapeHtml(err.message)}</div>`;
    metaBadge.hidden = true;
  } finally {
    isSolving = false;
    scanOverlay.hidden = true;
    pendingSolveAfterChange = false;
    changeDetectedAt = null;
    settleBar.style.width = "0%";
    settleValue.textContent = "—";
  }
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function addToHistory(answer, model, elapsedMs) {
  const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const preview = answer.replace(/[#*`$\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 90);
  historyItems.unshift({ answer, model, elapsedMs, time, preview });
  if (historyItems.length > 25) historyItems.pop();
  renderHistory();
}

function renderHistory() {
  historyCount.textContent = String(historyItems.length);
  historyList.innerHTML = "";
  historyItems.forEach((item) => {
    const el = document.createElement("div");
    el.className = "history-item";
    el.innerHTML = `
      <span class="history-preview">${escapeHtml(item.preview || "Respuesta")}</span>
      <span class="history-time">${item.time}</span>
    `;
    el.addEventListener("click", () => {
      lastRawAnswer = item.answer;
      renderMarkdownWithMath(item.answer);
      metaBadge.textContent = `${item.model} · ${(item.elapsedMs / 1000).toFixed(1)}s`;
      metaBadge.hidden = false;
      btnCopy.hidden = false;
    });
    historyList.appendChild(el);
  });
}

function startWatcherLoop() {
  stopWatcherLoop();
  prevFrameData = null;
  lastSolvedFrameData = null;
  pendingSolveAfterChange = false;

  watchTimer = setInterval(() => {
    if (!mediaStream || isPaused || isSolving) return;
    if (screenVideo.videoWidth === 0) return;

    diffCtx.drawImage(screenVideo, 0, 0, diffCanvas.width, diffCanvas.height);
    const current = new Uint8ClampedArray(
      diffCtx.getImageData(0, 0, diffCanvas.width, diffCanvas.height).data
    );

    if (!prevFrameData) {
      prevFrameData = current;
      // Solve initial screen automatically right after sharing starts
      solveCurrentFrame("initial");
      return;
    }

    const sensitivity = parseFloat(sensitivityInput.value);
    const settleDelay = parseInt(settleDelayInput.value, 10);

    const frameDiff = computeFrameDiffPercent(prevFrameData, current);
    prevFrameData = current;

    diffBar.style.width = `${Math.min(100, frameDiff * 5)}%`;
    diffValue.textContent = `${frameDiff.toFixed(1)}%`;

    const now = performance.now();

    if (frameDiff >= sensitivity) {
      // Screen is actively changing (e.g., scrolling, switching tabs, new question)
      lastMotionAt = now;
      if (!changeDetectedAt) changeDetectedAt = now;
      pendingSolveAfterChange = true;
      setStatus("settling", "Cambio detectado, esperando estabilidad...");
      settleBar.style.width = "10%";
      settleValue.textContent = "Mov.";
    } else if (pendingSolveAfterChange && lastMotionAt) {
      const settledFor = now - lastMotionAt;
      const pct = Math.min(100, (settledFor / settleDelay) * 100);
      settleBar.style.width = `${pct}%`;
      settleValue.textContent = `${(settledFor / 1000).toFixed(1)}s`;

      if (settledFor >= settleDelay) {
        // Verify this settled frame is actually different from the last solved frame
        const diffFromSolved = lastSolvedFrameData
          ? computeFrameDiffPercent(lastSolvedFrameData, current)
          : 100;

        if (diffFromSolved >= sensitivity) {
          solveCurrentFrame("auto");
        } else {
          pendingSolveAfterChange = false;
          settleBar.style.width = "0%";
          settleValue.textContent = "—";
          setStatus("watching", "Observando pantalla...");
        }
      }
    }
  }, 350);
}

function stopWatcherLoop() {
  if (watchTimer) {
    clearInterval(watchTimer);
    watchTimer = null;
  }
}

async function startScreenShare() {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { cursor: "always" },
      audio: false,
    });

    mediaStream = stream;
    screenVideo.srcObject = stream;
    screenVideo.classList.add("active");
    videoPlaceholder.hidden = true;

    btnShare.classList.remove("btn-primary");
    btnShare.classList.add("btn-danger");
    btnShareIcon.textContent = "⏹️";
    btnShareText.textContent = "Detener";
    btnPause.disabled = false;
    btnSolveNow.disabled = false;
    isPaused = false;
    btnPause.textContent = "⏸️ Pausar";
    autoBadge.classList.remove("paused");
    autoBadge.innerHTML = `<span class="badge-dot"></span> Auto-detección ACTIVA`;

    setStatus("watching", "Observando pantalla...");

    const [videoTrack] = stream.getVideoTracks();
    videoTrack.addEventListener("ended", stopScreenShare);

    screenVideo.onloadedmetadata = () => {
      startWatcherLoop();
    };
  } catch (err) {
    if (err.name !== "AbortError") {
      setStatus("error", "No se pudo compartir la pantalla");
    }
  }
}

function stopScreenShare() {
  stopWatcherLoop();
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  screenVideo.srcObject = null;
  screenVideo.classList.remove("active");
  videoPlaceholder.hidden = false;
  scanOverlay.hidden = true;

  btnShare.classList.add("btn-primary");
  btnShare.classList.remove("btn-danger");
  btnShareIcon.textContent = "🖥️";
  btnShareText.textContent = "Compartir Pantalla";
  btnPause.disabled = true;
  btnSolveNow.disabled = true;

  diffBar.style.width = "0%";
  diffValue.textContent = "0.0%";
  settleBar.style.width = "0%";
  settleValue.textContent = "—";
  setStatus("idle", "Listo para compartir pantalla");
}

// Event Listeners
btnShare.addEventListener("click", () => {
  if (mediaStream) {
    stopScreenShare();
  } else {
    startScreenShare();
  }
});

btnPause.addEventListener("click", () => {
  isPaused = !isPaused;
  if (isPaused) {
    btnPause.textContent = "▶️ Reanudar";
    autoBadge.classList.add("paused");
    autoBadge.innerHTML = `<span class="badge-dot"></span> Auto-detección PAUSADA`;
    setStatus("paused", "Detección pausada");
  } else {
    btnPause.textContent = "⏸️ Pausar";
    autoBadge.classList.remove("paused");
    autoBadge.innerHTML = `<span class="badge-dot"></span> Auto-detección ACTIVA`;
    setStatus("watching", "Observando pantalla...");
  }
});

btnSolveNow.addEventListener("click", () => solveCurrentFrame("manual"));

btnCopy.addEventListener("click", async () => {
  if (!lastRawAnswer) return;
  await navigator.clipboard.writeText(lastRawAnswer);
  const old = btnCopy.textContent;
  btnCopy.textContent = "✅ Copiado";
  setTimeout(() => (btnCopy.textContent = old), 1400);
});

btnClearHistory.addEventListener("click", () => {
  historyItems = [];
  renderHistory();
});

sensitivityInput.addEventListener("input", () => {
  sensitivityLabel.textContent = `${parseFloat(sensitivityInput.value).toFixed(1)}%`;
});

settleDelayInput.addEventListener("input", () => {
  settleDelayLabel.textContent = `${(parseInt(settleDelayInput.value, 10) / 1000).toFixed(1)}s`;
});

// Modal logic
function syncModalProviderFields() {
  const p = cfgProvider.value;
  apiKeyGroup.hidden = p === "ollama";
  baseUrlGroup.hidden = p === "gemini";
  if (!cfgModel.value || Object.values(DEFAULT_MODELS).includes(cfgModel.value)) {
    cfgModel.value = DEFAULT_MODELS[p] || "";
  }
}

btnConfig.addEventListener("click", async () => {
  cfgProvider.value = config.provider;
  cfgApiKey.value = config.apiKey;
  cfgModel.value = config.model || DEFAULT_MODELS[config.provider];
  cfgBaseUrl.value = config.baseUrl;
  cfgLanguage.value = config.language;
  cfgCustom.value = config.customInstructions;
  syncModalProviderFields();
  configModal.hidden = false;
  try {
    const r = await fetch("/api/bank");
    if (r.ok) {
      const b = await r.json();
      cfgBankContent.value = b.content || "";
    }
  } catch {
    // Ignore
  }
});

cfgProvider.addEventListener("change", () => {
  cfgModel.value = DEFAULT_MODELS[cfgProvider.value] || "";
  syncModalProviderFields();
});

function closeModal() {
  configModal.hidden = true;
}

btnCloseModal.addEventListener("click", closeModal);
btnCancelConfig.addEventListener("click", closeModal);
configModal.addEventListener("click", (e) => {
  if (e.target === configModal) closeModal();
});

btnSaveConfig.addEventListener("click", async () => {
  config = {
    provider: cfgProvider.value,
    apiKey: cfgApiKey.value.trim(),
    model: cfgModel.value.trim() || DEFAULT_MODELS[cfgProvider.value],
    baseUrl: cfgBaseUrl.value.trim(),
    language: cfgLanguage.value,
    customInstructions: cfgCustom.value.trim(),
  };
  saveLocalConfig();

  if (cfgSaveEnv.checked) {
    try {
      await fetch("/api/save-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: config.provider,
          api_key: config.apiKey,
          model: config.model,
          base_url: config.baseUrl,
        }),
      });
    } catch {
      // Ignore network error on optional .env save
    }
  }
  try {
    const bankResp = await fetch("/api/bank", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: cfgBankContent.value }),
    });
    if (bankResp.ok) {
      const b = await bankResp.json();
      bankToggleLabel.textContent = b.count > 0 ? `📚 Banco (${b.count})` : "📚 Banco";
    }
  } catch {
    // Ignore
  }
  closeModal();
});

// Initial health check
async function init() {
  updateProviderSummary();
  try {
    const resp = await fetch("/api/health");
    const health = await resp.json();
    if (health.has_bank) {
      const bResp = await fetch("/api/bank");
      if (bResp.ok) {
        const b = await bResp.json();
        bankToggleLabel.textContent = b.count > 0 ? `📚 Banco (${b.count})` : "📚 Banco";
      }
    }
    if (health.has_env_key && !config.apiKey) {
      config.provider = health.env_provider || config.provider;
      config.model = health.env_model || config.model;
      config.baseUrl = health.env_base_url || config.baseUrl;
      updateProviderSummary();
    } else if (!health.has_env_key && !config.apiKey && config.provider !== "ollama") {
      setStatus("idle", "Configura tu API Key en ⚙️ Configurar");
    }
  } catch {
    setStatus("error", "Servidor no conectado");
  }
}

init();
