import asyncio
import io
import math
import struct
import threading
import time
import wave
from typing import Callable, Optional


def _compute_rms_int16(raw_bytes: bytes) -> float:
    """Compute normalized RMS (0.0 - 1.0) from 16-bit signed PCM bytes."""
    count = len(raw_bytes) // 2
    if count == 0:
        return 0.0
    samples = struct.unpack(f"<{count}h", raw_bytes[: count * 2])
    sum_sq = sum(s * s for s in samples)
    return math.sqrt(sum_sq / count) / 32768.0


def _pcm_to_wav_bytes(frames: list[bytes], channels: int, sample_rate: int, sample_width: int = 2) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(sample_width)
        wf.setframerate(sample_rate)
        wf.writeframes(b"".join(frames))
    return buf.getvalue()


class SystemAudioListener:
    """Captures Windows speaker/headphone audio via WASAPI loopback with VAD."""

    def __init__(self) -> None:
        self._thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()
        self.running = False
        self.device_name = ""
        self.level_pct = 0
        self.is_speaking = False
        self.last_error = ""
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._on_utterance: Optional[Callable[[bytes], None]] = None

    def start(self, loop: asyncio.AbstractEventLoop, on_utterance: Callable[[bytes], None]) -> str:
        if self.running:
            return self.device_name
        try:
            import pyaudiowpatch as pyaudio  # noqa: F401
        except ImportError as exc:
            raise RuntimeError("Falta la librería pyaudiowpatch para capturar audio del sistema.") from exc

        self._loop = loop
        self._on_utterance = on_utterance
        self._stop_event.clear()
        self.last_error = ""
        ready_event = threading.Event()

        self._thread = threading.Thread(target=self._run_loop, args=(ready_event,), daemon=True)
        self._thread.start()
        ready_event.wait(timeout=4.0)

        if self.last_error:
            self.stop()
            raise RuntimeError(self.last_error)
        return self.device_name

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)
        self._thread = None
        self.running = False
        self.level_pct = 0
        self.is_speaking = False

    def _run_loop(self, ready_event: threading.Event) -> None:
        import pyaudiowpatch as pyaudio

        p = None
        stream = None
        try:
            p = pyaudio.PyAudio()
            wasapi_info = p.get_host_api_info_by_type(pyaudio.paWASAPI)
            default_speakers = p.get_device_info_by_index(wasapi_info["defaultOutputDevice"])

            if not default_speakers.get("isLoopbackDevice"):
                loopback = None
                for dev in p.get_loopback_device_info_generator():
                    if default_speakers["name"] in dev["name"]:
                        loopback = dev
                        break
                if loopback is None:
                    raise RuntimeError("No se encontró un dispositivo de audio loopback WASAPI.")
            else:
                loopback = default_speakers

            self.device_name = loopback["name"]
            channels = int(loopback["maxInputChannels"])
            rate = int(loopback["defaultSampleRate"])
            chunk_size = 1024

            stream = p.open(
                format=pyaudio.paInt16,
                channels=channels,
                rate=rate,
                frames_per_buffer=chunk_size,
                input=True,
                input_device_index=loopback["index"],
            )
            self.running = True
            ready_event.set()

            ring_prebuffer: list[bytes] = []
            max_prebuffer = max(1, int(0.35 * rate / chunk_size))
            speech_frames: list[bytes] = []
            speaking = False
            speech_started_at = 0.0
            last_speech_at = 0.0
            rms_threshold = 0.012

            while not self._stop_event.is_set():
                data = stream.read(chunk_size, exception_on_overflow=False)
                rms = _compute_rms_int16(data)
                self.level_pct = min(100, int(rms * 450))
                now = time.monotonic()

                if rms >= rms_threshold:
                    if not speaking:
                        speaking = True
                        self.is_speaking = True
                        speech_started_at = now
                        speech_frames = list(ring_prebuffer)
                    last_speech_at = now
                    speech_frames.append(data)
                elif speaking:
                    speech_frames.append(data)
                    silence_elapsed = now - last_speech_at
                    speech_elapsed = now - speech_started_at
                    if silence_elapsed >= 0.95 or speech_elapsed >= 12.0:
                        if speech_elapsed >= 0.45 and self._loop and self._on_utterance:
                            wav_bytes = _pcm_to_wav_bytes(speech_frames, channels, rate)
                            self._loop.call_soon_threadsafe(self._on_utterance, wav_bytes)
                        speaking = False
                        self.is_speaking = False
                        speech_frames = []
                else:
                    ring_prebuffer.append(data)
                    if len(ring_prebuffer) > max_prebuffer:
                        ring_prebuffer.pop(0)

        except Exception as exc:
            self.last_error = str(exc)
            ready_event.set()
        finally:
            self.running = False
            self.is_speaking = False
            self.level_pct = 0
            if stream is not None:
                try:
                    stream.stop_stream()
                    stream.close()
                except Exception:
                    pass
            if p is not None:
                try:
                    p.terminate()
                except Exception:
                    pass
