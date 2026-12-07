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
const btnListenAudio = document.getElementById("btnListenAudio");
const btnPause = document.getElementById("btnPause");
const btnConfig = document.getElementById("btnConfig");
const btnShutdown = document.getElementById("btnShutdown");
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
const audioBar = document.getElementById("audioBar");
const audioValue = document.getElementById("audioValue");

const sensitivityInput = document.getElementById("sensitivityInput");
const sensitivityLabel = document.getElementById("sensitivityLabel");
const settleDelayInput = document.getElementById("settleDelayInput");
const settleDelayLabel = document.getElementById("settleDelayLabel");
const providerSummary = document.getElementById("providerSummary");
const fastModeToggle = document.getElementById("fastModeToggle");
const subjectBanksContainer = document.getElementById("subjectBanksContainer");
const btnOpenPdfModal = document.getElementById("btnOpenPdfModal");
const pdfModal = document.getElementById("pdfModal");
const btnClosePdfModal = document.getElementById("btnClosePdfModal");
const btnCancelPdf = document.getElementById("btnCancelPdf");
const btnUploadPdf = document.getElementById("btnUploadPdf");
const pdfFileInput = document.getElementById("pdfFileInput");
const pdfNameInput = document.getElementById("pdfNameInput");
const pdfUploadStatus = document.getElementById("pdfUploadStatus");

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
const cfgBankSelect = document.getElementById("cfgBankSelect");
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

const BANK_PREFS_KEY = "visionsolve_bank_prefs_v1";
let banksList = [];

function loadBankPrefs() {
  try {
    return JSON.parse(localStorage.getItem(BANK_PREFS_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveBankPrefs() {
  const prefs = {};
  banksList.forEach((b) => {
    prefs[b.id] = b.enabled;
  });
  localStorage.setItem(BANK_PREFS_KEY, JSON.stringify(prefs));
}

function renderBankButtons() {
  subjectBanksContainer.innerHTML = "";
  banksList.forEach((bank) => {
    const wrap = document.createElement("span");
    wrap.className = "bank-chip-wrap";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `toggle-chip bank-btn${bank.enabled ? "" : " off"}`;
    btn.title = bank.enabled
      ? `Clic para desactivar ${bank.name}`
      : `Clic para activar ${bank.name}`;
    const countLabel = bank.is_custom ? "PDF" : String(bank.count);
    btn.textContent = `${bank.enabled ? "✅" : "🚫"} ${bank.name} (${countLabel})`;
    btn.addEventListener("click", () => {
      bank.enabled = !bank.enabled;
      saveBankPrefs();
      renderBankButtons();
      syncSystemAudioConfig();
    });
    wrap.appendChild(btn);

    if (bank.is_custom) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "bank-del-btn";
      delBtn.title = `Eliminar PDF "${bank.name}"`;
      delBtn.textContent = "✕";
      delBtn.addEventListener("click", async () => {
        await fetch(`/api/banks/${bank.id}`, { method: "DELETE" });
        await refreshBanksFromServer();
        syncSystemAudioConfig();
      });
      wrap.appendChild(delBtn);
    }

    subjectBanksContainer.appendChild(wrap);
  });
}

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

function cleanModelOutput(rawText) {
  return rawText
    .replace(/\{(?:style|class|:)[^}]*\}/gi, "")
    .replace(/\)\s*\{[^}]*\}/g, ")")
    .trim();
}

function renderMarkdownWithMath(rawText) {
  const cleaned = cleanModelOutput(rawText);
  try {
    if (!window.marked) {
      const pre = document.createElement("pre");
      pre.textContent = cleaned;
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

    let protectedText = cleaned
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
  } catch {
    solutionBody.textContent = cleaned;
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
    if (dr + dg + db > 25) {
      diffPixels++;
    }
  }
  return (diffPixels / totalPixels) * 100;
}

function captureHighResDataUrl() {
  const vw = screenVideo.videoWidth;
  const vh = screenVideo.videoHeight;
  if (!vw || !vh) return null;

  // Keep crisp 1600px width & 0.85 quality so small text is read accurately without errors
  const maxWidth = 1600;
  const scale = vw > maxWidth ? maxWidth / vw : 1;
  captureCanvas.width = Math.round(vw * scale);
  captureCanvas.height = Math.round(vh * scale);
  captureCtx.drawImage(screenVideo, 0, 0, captureCanvas.width, captureCanvas.height);
  return captureCanvas.toDataURL("image/jpeg", 0.85);
}

let retrySolveTimer = null;

async function solveCurrentFrame(reason = "auto") {
  if (!mediaStream || isSolving) return;
  if (screenVideo.videoWidth === 0) return;

  if (retrySolveTimer) {
    clearTimeout(retrySolveTimer);
    retrySolveTimer = null;
  }

  const imageDataUrl = captureHighResDataUrl();
  if (!imageDataUrl) return;

  isSolving = true;
  scanOverlay.hidden = false;
  setStatus("solving", reason === "initial" ? "Analizando pantalla inicial..." : "Resolviendo al instante...");

  const previousHtml = solutionBody.innerHTML;
  let streamedText = "";
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), 35000);

  const requestPayload = {
    image_data: imageDataUrl,
    provider: config.provider,
    model: config.model || DEFAULT_MODELS[config.provider],
    api_key: config.apiKey || null,
    base_url: config.baseUrl || null,
    language: config.language || "Español",
    custom_instructions: config.customInstructions || "",
    fast_mode: fastModeToggle.checked,
    active_banks: banksList.filter((b) => b.enabled).map((b) => b.id),
  };

  try {
    const resp = await fetch("/api/solve-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify(requestPayload),
    });

    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.detail || `Error HTTP ${resp.status}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalMeta = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const raw = line[5] === " " ? line.slice(6).trim() : line.slice(5).trim();
        if (!raw) continue;
        let evt;
        try {
          evt = JSON.parse(raw);
        } catch {
          continue;
        }
        if (evt.error) {
          throw new Error(evt.error);
        }
        if (evt.chunk) {
          streamedText += evt.chunk;
          if (!streamedText.includes("[SIN_PREGUNTA]")) {
            renderMarkdownWithMath(streamedText);
          }
        }
        if (evt.done) {
          finalMeta = evt;
        }
      }
    }

    // Fallback to standard JSON /api/solve if stream yielded nothing (e.g., proxy buffered SSE)
    if (!streamedText.trim() && !(finalMeta && finalMeta.no_question)) {
      const fbResp = await fetch("/api/solve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify(requestPayload),
      });
      const fbData = await fbResp.json();
      if (!fbResp.ok) {
        throw new Error(fbData.detail || `Error HTTP ${fbResp.status}`);
      }
      streamedText = fbData.answer || "";
      finalMeta = {
        done: true,
        no_question: fbData.no_question,
        model: fbData.model,
        elapsed_ms: fbData.elapsed_ms,
      };
    }

    // Save snapshot of solved frame to avoid duplicate triggers
    diffCtx.drawImage(screenVideo, 0, 0, diffCanvas.width, diffCanvas.height);
    lastSolvedFrameData = new Uint8ClampedArray(
      diffCtx.getImageData(0, 0, diffCanvas.width, diffCanvas.height).data
    );

    const noQuestion = finalMeta ? finalMeta.no_question : streamedText.includes("[SIN_PREGUNTA]");
    if (noQuestion || !streamedText.trim()) {
      solutionBody.innerHTML = previousHtml;
      setStatus("watching", "Observando pantalla (sin preguntas nuevas)");
    } else {
      lastRawAnswer = cleanModelOutput(streamedText);
      renderMarkdownWithMath(lastRawAnswer);
      const modelUsed = (finalMeta && finalMeta.model) || config.model || DEFAULT_MODELS[config.provider];
      const elapsedMs = (finalMeta && finalMeta.elapsed_ms) || 0;
      metaBadge.textContent = `${modelUsed} · ${(elapsedMs / 1000).toFixed(2)}s`;
      metaBadge.hidden = false;
      btnCopy.hidden = false;
      addToHistory(lastRawAnswer, modelUsed, elapsedMs);
      setStatus("watching", "Resuelto — observando nuevos cambios");
    }
  } catch (err) {
    const msg = err.name === "AbortError" ? "Tiempo de espera agotado; reintentando..." : err.message;
    setStatus("error", `Error: ${msg}`);
    // Preserve previous useful answer if we already had one; only show error box if empty
    if (!lastRawAnswer) {
      solutionBody.innerHTML = `<div class="error-box"><strong>Error:</strong> ${escapeHtml(msg)}</div>`;
      metaBadge.hidden = true;
    } else {
      solutionBody.innerHTML = previousHtml;
    }
    // Auto-retry once after 3.5s on transient errors if still sharing and not paused
    if (mediaStream && !isPaused && !/API Key/i.test(msg)) {
      retrySolveTimer = setTimeout(() => {
        if (mediaStream && !isPaused && !isSolving) {
          solveCurrentFrame("retry");
        }
      }, 3500);
    }
  } finally {
    clearTimeout(abortTimer);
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

let watchWorker = null;

function watcherTick() {
  if (!mediaStream || isPaused || isSolving) return;
  if (screenVideo.paused && screenVideo.srcObject) {
    screenVideo.play().catch(() => {});
  }
  if (screenVideo.videoWidth === 0) return;

  diffCtx.drawImage(screenVideo, 0, 0, diffCanvas.width, diffCanvas.height);
  const current = new Uint8ClampedArray(
    diffCtx.getImageData(0, 0, diffCanvas.width, diffCanvas.height).data
  );

  if (!prevFrameData) {
    prevFrameData = current;
    solveCurrentFrame("initial");
    return;
  }

  const sensitivity = parseFloat(sensitivityInput.value);
  const settleDelay = parseInt(settleDelayInput.value, 10);

  const frameDiff = computeFrameDiffPercent(prevFrameData, current);
  prevFrameData = current;

  const diffFromSolved = lastSolvedFrameData
    ? computeFrameDiffPercent(lastSolvedFrameData, current)
    : 100;

  diffBar.style.width = `${Math.min(100, Math.max(frameDiff, diffFromSolved) * 5)}%`;
  diffValue.textContent = `${diffFromSolved.toFixed(1)}%`;

  const now = performance.now();

  if (frameDiff >= sensitivity) {
    // Active motion/change detected
    if (settleDelay === 0 && diffFromSolved >= sensitivity) {
      solveCurrentFrame("auto");
      return;
    }
    lastMotionAt = now;
    if (!changeDetectedAt) changeDetectedAt = now;
    pendingSolveAfterChange = true;
    setStatus("settling", "Cambio detectado, esperando estabilidad...");
    settleBar.style.width = "10%";
    settleValue.textContent = "Mov.";
  } else if (diffFromSolved >= sensitivity) {
    // Screen differs from last solved frame (catches slow scrolling or gradual updates)
    if (!pendingSolveAfterChange) {
      pendingSolveAfterChange = true;
      lastMotionAt = now;
      if (!changeDetectedAt) changeDetectedAt = now;
    }
    const settledFor = now - (lastMotionAt || now);
    const pct = settleDelay > 0 ? Math.min(100, (settledFor / settleDelay) * 100) : 100;
    settleBar.style.width = `${pct}%`;
    settleValue.textContent = `${(settledFor / 1000).toFixed(2)}s`;

    if (settledFor >= settleDelay) {
      solveCurrentFrame("auto");
    }
  } else if (pendingSolveAfterChange) {
    pendingSolveAfterChange = false;
    settleBar.style.width = "0%";
    settleValue.textContent = "—";
    setStatus("watching", "Observando pantalla...");
  }
}

function startWatcherLoop() {
  stopWatcherLoop();
  prevFrameData = null;
  lastSolvedFrameData = null;
  pendingSolveAfterChange = false;

  // Use a Web Worker timer so Chrome/Edge never throttles detection when tab is in background
  try {
    const workerBlob = new Blob(
      ["setInterval(() => postMessage(1), 120);"],
      { type: "application/javascript" }
    );
    const workerUrl = URL.createObjectURL(workerBlob);
    watchWorker = new Worker(workerUrl);
    watchWorker.onmessage = watcherTick;
    watchWorker.onerror = () => {
      if (watchWorker) {
        watchWorker.terminate();
        watchWorker = null;
      }
      if (!watchTimer) watchTimer = setInterval(watcherTick, 120);
    };
    setTimeout(() => URL.revokeObjectURL(workerUrl), 2000);
  } catch {
    watchTimer = setInterval(watcherTick, 120);
  }
}

function stopWatcherLoop() {
  if (watchWorker) {
    watchWorker.terminate();
    watchWorker = null;
  }
  if (watchTimer) {
    clearInterval(watchTimer);
    watchTimer = null;
  }
  if (retrySolveTimer) {
    clearTimeout(retrySolveTimer);
    retrySolveTimer = null;
  }
}

async function startScreenShare() {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { cursor: "always" },
      audio: true,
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

    // If user shared system/tab audio and audio listener isn't already running, start listening automatically!
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length > 0 && !isAudioListening) {
      startAudioListening(new MediaStream([audioTracks[0]]), false);
    }

    screenVideo.onloadedmetadata = () => {
      startWatcherLoop();
    };
    if (screenVideo.readyState >= 1) {
      startWatcherLoop();
    }
  } catch (err) {
    if (err.name !== "AbortError") {
      setStatus("error", "No se pudo compartir la pantalla");
    }
  }
}

// --- Live Computer / Mic Audio Question Listener ---
let isAudioListening = false;
let audioOnlyStream = null;
let ownMicStream = false;
let audioContext = null;
let audioAnalyser = null;
let audioMonitorTimer = null;
let mediaRecorder = null;
let audioChunks = [];
let speechDetected = false;
let speechStartedAt = 0;
let lastSpeechAt = 0;
let chunkStartedAt = 0;
let isSolvingAudio = false;

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function sendAudioChunkToSolve(blob) {
  if (isSolvingAudio || blob.size < 1500) return;
  isSolvingAudio = true;
  setStatus("solving", "🎧 Escuchando pregunta en audio...");
  try {
    const b64 = await blobToBase64(blob);
    const resp = await fetch("/api/solve-audio", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audio_data: b64,
        provider: config.provider,
        model: config.model || DEFAULT_MODELS[config.provider],
        api_key: config.apiKey || null,
        language: config.language || "Español",
        custom_instructions: config.customInstructions || "",
        fast_mode: fastModeToggle.checked,
        active_banks: banksList.filter((b) => b.enabled).map((b) => b.id),
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.detail || `Error HTTP ${resp.status}`);
    }
    if (!data.no_question && data.answer) {
      lastRawAnswer = data.answer;
      renderMarkdownWithMath(data.answer);
      metaBadge.textContent = `🎧 Audio · ${data.model} · ${(data.elapsed_ms / 1000).toFixed(2)}s`;
      metaBadge.hidden = false;
      btnCopy.hidden = false;
      addToHistory(data.answer, `Audio · ${data.model}`, data.elapsed_ms);
      setStatus("watching", "🎧 Pregunta de audio resuelta");
    } else {
      setStatus(mediaStream ? "watching" : "idle", mediaStream ? "Observando pantalla y audio..." : "🎧 Escuchando audio...");
    }
  } catch (err) {
    setStatus("error", `Audio: ${err.message}`);
  } finally {
    isSolvingAudio = false;
  }
}

function startNewAudioSegment() {
  if (!isAudioListening || !audioOnlyStream) return;
  audioChunks = [];
  speechDetected = false;
  speechStartedAt = 0;
  lastSpeechAt = 0;
  chunkStartedAt = performance.now();

  const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
    ? "audio/webm;codecs=opus"
    : MediaRecorder.isTypeSupported("audio/webm")
      ? "audio/webm"
      : "";

  mediaRecorder = mimeType
    ? new MediaRecorder(audioOnlyStream, { mimeType })
    : new MediaRecorder(audioOnlyStream);

  mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) audioChunks.push(e.data);
  };

  mediaRecorder.onstop = () => {
    const hadSpeech = speechDetected;
    const chunks = audioChunks.slice();
    const recMime = mediaRecorder ? mediaRecorder.mimeType || "audio/webm" : "audio/webm";
    if (isAudioListening) {
      startNewAudioSegment();
    }
    if (hadSpeech && chunks.length > 0) {
      const blob = new Blob(chunks, { type: recMime });
      sendAudioChunkToSolve(blob);
    }
  };

  mediaRecorder.start(250);
}

function startAudioListening(stream, isMic) {
  stopAudioListening();
  audioOnlyStream = stream;
  ownMicStream = isMic;
  isAudioListening = true;

  btnListenAudio.classList.add("btn-listening");
  btnListenAudio.textContent = isMic ? "🎤 Escuchando Mic: ON" : "🎧 Audio PC: ON";
  audioValue.textContent = "0%";

  audioContext = new (window.AudioContext || window.webkitAudioContext)();
  const source = audioContext.createMediaStreamSource(stream);
  audioAnalyser = audioContext.createAnalyser();
  audioAnalyser.fftSize = 512;
  source.connect(audioAnalyser);

  const dataArr = new Uint8Array(audioAnalyser.frequencyBinCount);
  startNewAudioSegment();

  audioMonitorTimer = setInterval(() => {
    if (!isAudioListening || !audioAnalyser) return;
    audioAnalyser.getByteTimeDomainData(dataArr);
    let sumSq = 0;
    for (let i = 0; i < dataArr.length; i++) {
      const v = (dataArr[i] - 128) / 128;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / dataArr.length);
    const pct = Math.min(100, Math.round(rms * 400));
    audioBar.style.width = `${pct}%`;
    audioValue.textContent = speechDetected ? "🗣️" : `${pct}%`;

    const now = performance.now();
    if (rms > 0.022) {
      if (!speechDetected) speechStartedAt = now;
      speechDetected = true;
      lastSpeechAt = now;
    }

    if (mediaRecorder && mediaRecorder.state === "recording") {
      if (speechDetected) {
        const silenceMs = now - lastSpeechAt;
        const speechMs = now - speechStartedAt;
        if (silenceMs >= 950 || speechMs >= 12000) {
          mediaRecorder.stop();
        }
      } else if (now - chunkStartedAt >= 12000) {
        // Recycle silent buffer every 12s so it stays lightweight
        mediaRecorder.stop();
      }
    }
  }, 100);
}

function stopAudioListening() {
  isAudioListening = false;
  if (audioMonitorTimer) {
    clearInterval(audioMonitorTimer);
    audioMonitorTimer = null;
  }
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    speechDetected = false;
    mediaRecorder.stop();
  }
  mediaRecorder = null;
  if (audioContext) {
    audioContext.close().catch(() => {});
    audioContext = null;
  }
  if (ownMicStream && audioOnlyStream) {
    audioOnlyStream.getTracks().forEach((t) => t.stop());
  }
  audioOnlyStream = null;
  ownMicStream = false;
  btnListenAudio.classList.remove("btn-listening");
  btnListenAudio.textContent = "🔊 Audio Reunión (PC): OFF";
  audioBar.style.width = "0%";
  audioValue.textContent = "OFF";
}

// --- Windows PC System Audio Loopback (Zoom / Meet / Discord / Videos) ---
let isSystemLoopbackActive = false;
let systemAudioPollTimer = null;
let lastAudioEventId = 0;

async function syncSystemAudioConfig() {
  if (!isSystemLoopbackActive) return;
  try {
    await fetch("/api/system-audio/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        language: config.language || "Español",
        fast_mode: fastModeToggle.checked,
        active_banks: banksList.filter((b) => b.enabled).map((b) => b.id),
      }),
    });
  } catch {
    // Ignore
  }
}

fastModeToggle.addEventListener("change", syncSystemAudioConfig);

async function startSystemLoopback() {
  try {
    const resp = await fetch("/api/system-audio/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: config.provider,
        model: config.model || DEFAULT_MODELS[config.provider],
        api_key: config.apiKey || null,
        language: config.language || "Español",
        fast_mode: fastModeToggle.checked,
        active_banks: banksList.filter((b) => b.enabled).map((b) => b.id),
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.detail || `Error HTTP ${resp.status}`);
    }

    isSystemLoopbackActive = true;
    btnListenAudio.classList.add("btn-listening");
    btnListenAudio.textContent = "🔊 Audio Reunión (PC): ON";
    setStatus("watching", `🔊 Escuchando audio de PC (${data.device || "Altavoces"})`);

    systemAudioPollTimer = setInterval(async () => {
      if (!isSystemLoopbackActive) return;
      try {
        const stResp = await fetch(`/api/system-audio/status?since=${lastAudioEventId}`);
        if (!stResp.ok) return;
        const st = await stResp.json();
        audioBar.style.width = `${st.level_pct || 0}%`;
        audioValue.textContent = st.busy ? "🤖" : st.is_speaking ? "🗣️" : `${st.level_pct || 0}%`;

        for (const ev of st.events || []) {
          lastAudioEventId = Math.max(lastAudioEventId, ev.id || 0);
          if (ev.type === "answer" && ev.answer) {
            lastRawAnswer = ev.answer;
            renderMarkdownWithMath(ev.answer);
            metaBadge.textContent = `🔊 Audio PC · ${ev.model} · ${(ev.elapsed_ms / 1000).toFixed(2)}s`;
            metaBadge.hidden = false;
            btnCopy.hidden = false;
            addToHistory(ev.answer, `Audio PC · ${ev.model}`, ev.elapsed_ms);
            setStatus("watching", "🔊 Pregunta de reunión resuelta");
          } else if (ev.type === "error" && ev.error) {
            setStatus("error", `Audio PC: ${ev.error}`);
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 450);
  } catch (err) {
    setStatus("error", `No se pudo iniciar audio PC: ${err.message}`);
  }
}

async function stopSystemLoopback() {
  isSystemLoopbackActive = false;
  if (systemAudioPollTimer) {
    clearInterval(systemAudioPollTimer);
    systemAudioPollTimer = null;
  }
  try {
    await fetch("/api/system-audio/stop", { method: "POST" });
  } catch {
    // Ignore
  }
  btnListenAudio.classList.remove("btn-listening");
  btnListenAudio.textContent = "🔊 Audio Reunión (PC): OFF";
  audioBar.style.width = "0%";
  audioValue.textContent = "OFF";
  if (!mediaStream) {
    setStatus("idle", "Listo para compartir pantalla");
  }
}

btnListenAudio.addEventListener("click", async () => {
  if (isSystemLoopbackActive) {
    await stopSystemLoopback();
    return;
  }
  if (isAudioListening) {
    stopAudioListening();
    return;
  }
  await startSystemLoopback();
});

// --- PDF Upload Modal ---
function closePdfModal() {
  pdfModal.hidden = true;
  pdfUploadStatus.textContent = "";
}

btnOpenPdfModal.addEventListener("click", () => {
  pdfFileInput.value = "";
  pdfNameInput.value = "";
  pdfUploadStatus.textContent = "";
  pdfModal.hidden = false;
});

btnClosePdfModal.addEventListener("click", closePdfModal);
btnCancelPdf.addEventListener("click", closePdfModal);
pdfModal.addEventListener("click", (e) => {
  if (e.target === pdfModal) closePdfModal();
});

pdfFileInput.addEventListener("change", () => {
  const f = pdfFileInput.files[0];
  if (f && !pdfNameInput.value.trim()) {
    pdfNameInput.value = f.name.replace(/\.pdf$/i, "");
  }
});

btnUploadPdf.addEventListener("click", async () => {
  const file = pdfFileInput.files[0];
  if (!file) {
    pdfUploadStatus.textContent = "Selecciona un archivo .pdf primero.";
    return;
  }
  btnUploadPdf.disabled = true;
  pdfUploadStatus.textContent = "Extrayendo texto del PDF...";
  try {
    const form = new FormData();
    form.append("file", file);
    form.append("name", pdfNameInput.value.trim());
    const resp = await fetch("/api/upload-pdf", { method: "POST", body: form });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.detail || "No se pudo procesar el PDF.");
    }
    await refreshBanksFromServer();
    syncSystemAudioConfig();
    closePdfModal();
  } catch (err) {
    pdfUploadStatus.textContent = `Error: ${err.message}`;
  } finally {
    btnUploadPdf.disabled = false;
  }
});

function stopScreenShare() {
  stopWatcherLoop();
  if (!ownMicStream && isAudioListening) {
    stopAudioListening();
  }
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
  try {
    await navigator.clipboard.writeText(lastRawAnswer);
    const old = btnCopy.textContent;
    btnCopy.textContent = "✅ Copiado";
    setTimeout(() => (btnCopy.textContent = old), 1400);
  } catch {
    // Fallback ignored if clipboard API is unavailable
  }
});

btnClearHistory.addEventListener("click", () => {
  historyItems = [];
  renderHistory();
});

btnShutdown.addEventListener("click", async () => {
  btnShutdown.disabled = true;
  btnShutdown.textContent = "Apagando...";
  stopScreenShare();
  if (isAudioListening) stopAudioListening();
  if (isSystemLoopbackActive) {
    isSystemLoopbackActive = false;
    if (systemAudioPollTimer) {
      clearInterval(systemAudioPollTimer);
      systemAudioPollTimer = null;
    }
  }
  try {
    await fetch("/api/shutdown", { method: "POST" });
  } catch {
    // Expected if connection closes during shutdown
  }
  setStatus("error", "⏻ Servicio completamente detenido");
  btnShare.disabled = true;
  btnListenAudio.disabled = true;
  btnPause.disabled = true;
  btnSolveNow.disabled = true;
  solutionBody.innerHTML =
    `<div class="empty-solution"><div class="empty-icon">⏻</div><p><strong>Todo el servicio ha sido detenido.</strong><br>Se liberó toda la memoria y CPU. Ya puedes cerrar esta pestaña (o volver a abrir <code>iniciar.bat</code> cuando quieras usarlo).</p></div>`;
});

sensitivityInput.addEventListener("input", () => {
  sensitivityLabel.textContent = `${parseFloat(sensitivityInput.value).toFixed(1)}%`;
});

settleDelayInput.addEventListener("input", () => {
  const ms = parseInt(settleDelayInput.value, 10);
  settleDelayLabel.textContent = ms === 0 ? "0ms (Instantáneo)" : `${(ms / 1000).toFixed(2)}s`;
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

async function refreshBanksFromServer() {
  try {
    const r = await fetch("/api/banks");
    if (!r.ok) return;
    const data = await r.json();
    const prefs = loadBankPrefs();
    banksList = (data.banks || []).map((b) => ({
      ...b,
      enabled: prefs[b.id] !== undefined ? Boolean(prefs[b.id]) : true,
    }));
    renderBankButtons();
  } catch {
    // Ignore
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
  await refreshBanksFromServer();
  cfgBankSelect.innerHTML = "";
  banksList.forEach((b) => {
    const opt = document.createElement("option");
    opt.value = b.id;
    opt.textContent = `${b.name} (${b.count})`;
    cfgBankSelect.appendChild(opt);
  });
  if (banksList.length > 0) {
    cfgBankSelect.value = banksList[0].id;
    cfgBankContent.value = banksList[0].content || "";
  }
});

cfgBankSelect.addEventListener("change", () => {
  const found = banksList.find((b) => b.id === cfgBankSelect.value);
  cfgBankContent.value = found ? found.content || "" : "";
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
  const selectedBankId = cfgBankSelect.value;
  if (selectedBankId) {
    try {
      const bankResp = await fetch(`/api/banks/${selectedBankId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: cfgBankContent.value }),
      });
      if (bankResp.ok) {
        await refreshBanksFromServer();
      }
    } catch {
      // Ignore
    }
  }
  closeModal();
});

// Initial health check
async function init() {
  updateProviderSummary();
  try {
    const resp = await fetch("/api/health");
    const health = await resp.json();
    await refreshBanksFromServer();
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
