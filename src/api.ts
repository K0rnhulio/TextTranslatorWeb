import type { AuthStatus, Direction, ModelSpeed, Tone, TranslateResult, VoiceGender, VoiceQuality } from "./types";

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

export async function fetchAuthStatus(): Promise<AuthStatus> {
  const res = await fetch("/api/auth/status", { credentials: "same-origin" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function loginWithPassword(password: string): Promise<void> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Incorrect password");
  }
}

export async function logout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
}

export async function translateApi(
  params: {
    text: string;
    direction: Direction;
    tone: Tone;
    model: ModelSpeed;
    includeNote: boolean;
  },
  signal?: AbortSignal,
): Promise<TranslateResult> {
  const res = await fetch("/api/translate", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
    signal,
  });
  if (res.status === 401) throw new AuthError("Session expired — please unlock again.");
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Translation failed (HTTP ${res.status})`);
  return data;
}

export async function synthesizeTtsApi(params: {
  text: string;
  lang: "en" | "vi";
  gender: VoiceGender;
  quality: VoiceQuality;
  speed: number;
}): Promise<Blob> {
  const res = await fetch("/api/tts", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (res.status === 401) throw new AuthError("Session expired — please unlock again.");
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `TTS failed (HTTP ${res.status})`);
  }
  return res.blob();
}
