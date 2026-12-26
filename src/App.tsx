import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Check,
  Copy,
  Download,
  History,
  Loader2,
  Lock,
  SlidersHorizontal,
  Square,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { AuthError, fetchAuthStatus, loginWithPassword, logout, synthesizeTtsApi, translateApi } from "./api";
import type { AuthStatus, Direction, HistoryItem, Tone, TranslateResult, UserPrefs } from "./types";

const PREFS_KEY = "translator_web_prefs_v1";
const HISTORY_KEY = "translator_web_history_v1";
const MAX_HISTORY = 25;

const DEFAULT_PREFS: UserPrefs = {
  direction: "auto",
  tone: "auto",
  model: "fast",
  voiceGender: "female",
  voiceQuality: "fast",
  speechSpeed: 1.0,
  autoTranslate: true,
  includeNote: false,
};

const TONES: { id: Tone; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "casual", label: "Casual (bạn–mình)" },
  { id: "respectful", label: "Respectful (anh/chị–em)" },
  { id: "formal", label: "Formal" },
];

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function loadPrefs(): UserPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PREFS;
  }
}

function loadHistory(): HistoryItem[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [authError, setAuthError] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  const [prefs, setPrefs] = useState<UserPrefs>(loadPrefs);
  const [sourceText, setSourceText] = useState("");
  const [result, setResult] = useState<TranslateResult | null>(null);
  const [translating, setTranslating] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>(loadHistory);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  // Audio playback state + in-memory TTS cache (never hits disk)
  const [speakingSide, setSpeakingSide] = useState<"source" | "target" | null>(null);
  const [loadingAudioSide, setLoadingAudioSide] = useState<"source" | "target" | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    fetchAuthStatus()
      .then(setAuth)
      .catch((e) => setError(e.message));

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => setInstallPrompt(null);
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onAppInstalled);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
  }, [prefs]);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    } catch {}
  }, [history]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      for (const url of audioCacheRef.current.values()) URL.revokeObjectURL(url);
    };
  }, []);

  const stopAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setSpeakingSide(null);
  }, []);

  const runTranslate = useCallback(
    async (textToTranslate: string, overridePrefs?: Partial<UserPrefs>) => {
      const trimmed = textToTranslate.trim();
      if (!trimmed) {
        setResult(null);
        setError("");
        return;
      }
      const p = { ...prefs, ...overridePrefs };
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setTranslating(true);
      setError("");
      try {
        const res = await translateApi(
          {
            text: trimmed,
            direction: p.direction,
            tone: p.tone,
            model: p.model,
            includeNote: p.includeNote,
          },
          ctrl.signal,
        );
        if (ctrl.signal.aborted) return;
        setResult(res);
        setHistory((prev) => {
          if (prev[0]?.sourceText === trimmed && prev[0]?.translatedText === res.translation) {
            return prev;
          }
          const entry: HistoryItem = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            timestamp: Date.now(),
            sourceLang: res.detectedSourceLang,
            targetLang: res.targetLang,
            sourceText: trimmed,
            translatedText: res.translation,
            tone: p.tone,
            latencyMs: res.latencyMs,
          };
          return [entry, ...prev].slice(0, MAX_HISTORY);
        });
      } catch (e: unknown) {
        if ((e as Error)?.name === "AbortError") return;
        if (e instanceof AuthError) {
          setAuth((prev) => (prev ? { ...prev, authenticated: false } : prev));
          return;
        }
        setError((e as Error)?.message || "Translation failed");
      } finally {
        if (!ctrl.signal.aborted) setTranslating(false);
      }
    },
    [prefs],
  );

  // Debounced auto-translate as you type
  useEffect(() => {
    if (!auth?.authenticated || !prefs.autoTranslate) return;
    if (!sourceText.trim()) {
      setResult(null);
      setError("");
      return;
    }
    const timer = window.setTimeout(() => {
      runTranslate(sourceText);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [sourceText, prefs.autoTranslate, prefs.direction, prefs.tone, prefs.model, prefs.includeNote, auth?.authenticated, runTranslate]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput.trim()) return;
    setLoggingIn(true);
    setAuthError("");
    try {
      await loginWithPassword(passwordInput);
      setPasswordInput("");
      const updated = await fetchAuthStatus();
      setAuth(updated);
    } catch (err: unknown) {
      setAuthError((err as Error)?.message || "Login failed");
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    stopAudio();
    await logout();
    const updated = await fetchAuthStatus();
    setAuth(updated);
  };

  const handleSwap = () => {
    stopAudio();
    const nextDir: Direction =
      prefs.direction === "en-vi"
        ? "vi-en"
        : prefs.direction === "vi-en"
          ? "en-vi"
          : result?.targetLang === "vi"
            ? "vi-en"
            : result?.targetLang === "en"
              ? "en-vi"
              : "auto";
    setPrefs((p) => ({ ...p, direction: nextDir }));
    if (result?.translation) {
      const nextSource = result.translation;
      setSourceText(nextSource);
      setResult(null);
      if (!prefs.autoTranslate) {
        runTranslate(nextSource, { direction: nextDir });
      }
    }
  };

  const handleCopy = async () => {
    if (!result?.translation) return;
    await navigator.clipboard.writeText(result.translation);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const handleSpeak = async (side: "source" | "target") => {
    if (speakingSide === side) {
      stopAudio();
      return;
    }
    const text = side === "source" ? sourceText.trim() : result?.translation?.trim() || "";
    if (!text) return;

    const lang: "en" | "vi" =
      side === "source"
        ? result?.detectedSourceLang || (prefs.direction === "vi-en" ? "vi" : "en")
        : result?.targetLang || (prefs.direction === "vi-en" ? "en" : "vi");

    stopAudio();
    const cacheKey = `${lang}|${prefs.voiceGender}|${prefs.voiceQuality}|${prefs.speechSpeed}|${text}`;
    let objectUrl = audioCacheRef.current.get(cacheKey);

    if (!objectUrl) {
      setLoadingAudioSide(side);
      setError("");
      try {
        const blob = await synthesizeTtsApi({
          text,
          lang,
          gender: prefs.voiceGender,
          quality: prefs.voiceQuality,
          speed: prefs.speechSpeed,
        });
        objectUrl = URL.createObjectURL(blob);
        if (audioCacheRef.current.size >= 24) {
          const oldestKey = audioCacheRef.current.keys().next().value;
          if (oldestKey) {
            URL.revokeObjectURL(audioCacheRef.current.get(oldestKey)!);
            audioCacheRef.current.delete(oldestKey);
          }
        }
        audioCacheRef.current.set(cacheKey, objectUrl);
      } catch (e: unknown) {
        if (e instanceof AuthError) {
          setAuth((prev) => (prev ? { ...prev, authenticated: false } : prev));
        } else {
          setError((e as Error)?.message || "Could not generate speech");
        }
        setLoadingAudioSide(null);
        return;
      } finally {
        setLoadingAudioSide(null);
      }
    }

    const audio = new Audio(objectUrl);
    audioRef.current = audio;
    setSpeakingSide(side);
    audio.onended = () => setSpeakingSide(null);
    audio.onerror = () => setSpeakingSide(null);
    audio.play().catch(() => setSpeakingSide(null));
  };

  if (!auth) {
    return (
      <div className="auth-screen">
        <Loader2 className="spin" size={28} color="#7eb6ff" />
      </div>
    );
  }

  if (auth.required && !auth.authenticated) {
    return (
      <div className="auth-screen">
        <form className="auth-card" onSubmit={handleLogin}>
          <div className="brand">
            <div className="brand-mark">EN·VI</div>
            <div>
              <h2>TranslatorWeb</h2>
              <p>Enter your access PIN or password</p>
            </div>
          </div>
          <input
            type="password"
            className="auth-input"
            placeholder="Password / PIN"
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            autoFocus
          />
          {authError && <div className="error-banner">{authError}</div>}
          <button type="submit" className="btn btn-primary" disabled={loggingIn || !passwordInput.trim()}>
            {loggingIn ? <Loader2 size={16} className="spin" /> : <Lock size={16} />}
            Unlock
          </button>
        </form>
      </div>
    );
  }

  const effectiveSourceLang: "en" | "vi" =
    prefs.direction === "en-vi"
      ? "en"
      : prefs.direction === "vi-en"
        ? "vi"
        : result?.detectedSourceLang || "en";
  const effectiveTargetLang: "en" | "vi" = effectiveSourceLang === "en" ? "vi" : "en";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">EN·VI</div>
          <div>
            <h1>EN ↔ VI Translator</h1>
            <div className="brand-sub">Vertex AI • Cloud TTS</div>
          </div>
        </div>

        <div className="topbar-actions">
          <div className="segmented" title="Translation speed vs nuance">
            <button
              className={`seg-btn ${prefs.model === "fast" ? "active-teal" : ""}`}
              onClick={() => setPrefs((p) => ({ ...p, model: "fast" }))}
            >
              Fast 3.1
            </button>
            <button
              className={`seg-btn ${prefs.model === "quality" ? "active-teal" : ""}`}
              onClick={() => setPrefs((p) => ({ ...p, model: "quality" }))}
            >
              Quality 3.5
            </button>
          </div>

          <button
            className={`btn ${showSettings ? "btn-active" : ""}`}
            onClick={() => {
              setShowSettings((s) => !s);
              setShowHistory(false);
            }}
          >
            <SlidersHorizontal size={15} />
            Voice & Options
          </button>

          <button
            className={`btn ${showHistory ? "btn-active" : ""}`}
            onClick={() => {
              setShowHistory((h) => !h);
              setShowSettings(false);
            }}
          >
            <History size={15} />
            History{history.length > 0 ? ` (${history.length})` : ""}
          </button>

          {installPrompt && (
            <button
              className="btn btn-primary"
              onClick={async () => {
                await installPrompt.prompt();
                const choice = await installPrompt.userChoice;
                if (choice.outcome === "accepted") setInstallPrompt(null);
              }}
              title="Install as desktop app for Windows Taskbar"
            >
              <Download size={15} />
              Install App
            </button>
          )}

          {auth.required && (
            <button className="btn btn-icon" onClick={handleLogout} title="Lock">
              <Lock size={15} />
            </button>
          )}
        </div>
      </header>

      {!auth.vertexConfigured && (
        <div className="error-banner">
          Server is missing <code>VERTEX_API_KEY</code>. Add it in Coolify Environment Variables and restart.
        </div>
      )}

      {showSettings && (
        <section className="drawer-panel">
          <div className="settings-grid">
            <div className="setting-item">
              <span className="setting-label">Voice Quality</span>
              <div className="segmented">
                <button
                  className={`seg-btn ${prefs.voiceQuality === "fast" ? "active-teal" : ""}`}
                  onClick={() => setPrefs((p) => ({ ...p, voiceQuality: "fast" }))}
                >
                  Fast (Neural2)
                </button>
                <button
                  className={`seg-btn ${prefs.voiceQuality === "hd" ? "active-teal" : ""}`}
                  onClick={() => setPrefs((p) => ({ ...p, voiceQuality: "hd" }))}
                >
                  HD (Chirp 3)
                </button>
              </div>
            </div>

            <div className="setting-item">
              <span className="setting-label">Voice Gender</span>
              <div className="segmented">
                <button
                  className={`seg-btn ${prefs.voiceGender === "female" ? "active" : ""}`}
                  onClick={() => setPrefs((p) => ({ ...p, voiceGender: "female" }))}
                >
                  Female
                </button>
                <button
                  className={`seg-btn ${prefs.voiceGender === "male" ? "active" : ""}`}
                  onClick={() => setPrefs((p) => ({ ...p, voiceGender: "male" }))}
                >
                  Male
                </button>
              </div>
            </div>

            <div className="setting-item">
              <span className="setting-label">Speech Speed</span>
              <div className="segmented">
                {[0.9, 1.0, 1.15].map((sp) => (
                  <button
                    key={sp}
                    className={`seg-btn ${Math.abs(prefs.speechSpeed - sp) < 0.02 ? "active" : ""}`}
                    onClick={() => setPrefs((p) => ({ ...p, speechSpeed: sp }))}
                  >
                    {sp}x
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-item">
              <span className="setting-label">Behavior</span>
              <div className="control-group">
                <button
                  className={`btn ${prefs.autoTranslate ? "btn-active" : ""}`}
                  onClick={() => setPrefs((p) => ({ ...p, autoTranslate: !p.autoTranslate }))}
                >
                  Auto-translate: {prefs.autoTranslate ? "On" : "Off"}
                </button>
                <button
                  className={`btn ${prefs.includeNote ? "btn-active" : ""}`}
                  onClick={() => setPrefs((p) => ({ ...p, includeNote: !p.includeNote }))}
                >
                  Nuance Note: {prefs.includeNote ? "On" : "Off"}
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {showHistory && (
        <section className="drawer-panel">
          <div className="topbar">
            <span className="setting-label">Recent Translations (Saved Locally)</span>
            {history.length > 0 && (
              <button className="btn" onClick={() => setHistory([])}>
                <Trash2 size={14} /> Clear all
              </button>
            )}
          </div>
          {history.length === 0 ? (
            <div className="meta-pill">No translations yet.</div>
          ) : (
            <div className="history-list">
              {history.map((item) => (
                <button
                  key={item.id}
                  className="history-item"
                  onClick={() => {
                    setSourceText(item.sourceText);
                    setResult({
                      detectedSourceLang: item.sourceLang,
                      targetLang: item.targetLang,
                      translation: item.translatedText,
                      note: "",
                      model: prefs.model === "fast" ? "gemini-3.1-flash-lite" : "gemini-3.5-flash",
                      latencyMs: item.latencyMs,
                    });
                    setShowHistory(false);
                  }}
                >
                  <span className="history-src">
                    [{item.sourceLang.toUpperCase()} → {item.targetLang.toUpperCase()}] {item.sourceText}
                  </span>
                  <span className="history-tr">{item.translatedText}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="control-bar">
        <div className="control-group">
          <div className="segmented">
            <button
              className={`seg-btn ${prefs.direction === "auto" ? "active" : ""}`}
              onClick={() => setPrefs((p) => ({ ...p, direction: "auto" }))}
            >
              Auto (EN ↔ VI)
            </button>
            <button
              className={`seg-btn ${prefs.direction === "en-vi" ? "active" : ""}`}
              onClick={() => setPrefs((p) => ({ ...p, direction: "en-vi" }))}
            >
              EN → VI
            </button>
            <button
              className={`seg-btn ${prefs.direction === "vi-en" ? "active" : ""}`}
              onClick={() => setPrefs((p) => ({ ...p, direction: "vi-en" }))}
            >
              VI → EN
            </button>
          </div>
          <button className="btn btn-icon" onClick={handleSwap} title="Swap languages & text">
            <ArrowLeftRight size={16} />
          </button>
        </div>

        <div className="control-group">
          <span className="tone-label">VI Tone</span>
          <div className="segmented">
            {TONES.map((t) => (
              <button
                key={t.id}
                className={`seg-btn ${prefs.tone === t.id ? "active-vi" : ""}`}
                onClick={() => setPrefs((p) => ({ ...p, tone: t.id }))}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <main className="panes">
        {/* Source Pane */}
        <section className={`pane ${effectiveSourceLang === "en" ? "pane-en" : "pane-vi"}`}>
          <div className="pane-header">
            <span className={`lang-tag ${effectiveSourceLang === "en" ? "lang-en" : "lang-vi"}`}>
              {effectiveSourceLang === "en" ? "English" : "Tiếng Việt"}
              {prefs.direction === "auto" ? " (Auto)" : ""}
            </span>
            {sourceText && (
              <button
                className="btn btn-icon"
                onClick={() => {
                  stopAudio();
                  setSourceText("");
                  setResult(null);
                  setError("");
                }}
                title="Clear"
              >
                <X size={15} />
              </button>
            )}
          </div>
          <div className="pane-body">
            <textarea
              className="source-input"
              placeholder="Type or paste English or Vietnamese… (Ctrl+Enter to translate)"
              value={sourceText}
              onChange={(e) => setSourceText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  runTranslate(sourceText);
                }
              }}
              maxLength={6000}
            />
          </div>
          <div className="pane-footer">
            <span className="meta-pill">{sourceText.length} / 6000</span>
            <div className="control-group">
              <button
                className="btn"
                disabled={!sourceText.trim() || loadingAudioSide === "source"}
                onClick={() => handleSpeak("source")}
              >
                {loadingAudioSide === "source" ? (
                  <Loader2 size={15} className="spin" />
                ) : speakingSide === "source" ? (
                  <Square size={14} />
                ) : (
                  <Volume2 size={15} />
                )}
                {speakingSide === "source" ? "Stop" : "Listen"}
              </button>
              <button
                className="btn btn-primary"
                disabled={!sourceText.trim() || translating}
                onClick={() => runTranslate(sourceText)}
              >
                {translating && <Loader2 size={15} className="spin" />}
                Translate
              </button>
            </div>
          </div>
        </section>

        {/* Translation Pane */}
        <section className={`pane ${effectiveTargetLang === "en" ? "pane-en" : "pane-vi"}`}>
          <div className="pane-header">
            <span className={`lang-tag ${effectiveTargetLang === "en" ? "lang-en" : "lang-vi"}`}>
              {effectiveTargetLang === "en" ? "English" : "Tiếng Việt"}
            </span>
            {translating && <Loader2 size={16} className="spin" color="#3ddc97" />}
          </div>
          <div className="pane-body">
            <div className={`output-text ${!result?.translation ? "output-placeholder" : ""}`}>
              {result?.translation || (translating ? "Translating…" : "Translation appears here")}
            </div>
            {result?.note && <div className="nuance-note">Note: {result.note}</div>}
          </div>
          <div className="pane-footer">
            <span className="meta-pill">
              {result ? `${result.latencyMs} ms • ${result.model}` : "Ready"}
            </span>
            <div className="control-group">
              <button
                className="btn"
                disabled={!result?.translation || loadingAudioSide === "target"}
                onClick={() => handleSpeak("target")}
              >
                {loadingAudioSide === "target" ? (
                  <Loader2 size={15} className="spin" />
                ) : speakingSide === "target" ? (
                  <Square size={14} />
                ) : (
                  <Volume2 size={15} />
                )}
                {speakingSide === "target" ? "Stop" : "Listen"}
              </button>
              <button className="btn" disabled={!result?.translation} onClick={handleCopy}>
                {copied ? <Check size={15} color="#3ddc97" /> : <Copy size={15} />}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
