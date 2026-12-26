export type Direction = "auto" | "en-vi" | "vi-en";
export type Tone = "auto" | "casual" | "respectful" | "formal";
export type ModelSpeed = "fast" | "quality";
export type VoiceGender = "female" | "male";
export type VoiceQuality = "fast" | "hd";

export interface AuthStatus {
  required: boolean;
  authenticated: boolean;
  vertexConfigured: boolean;
  cloudTtsConfigured: boolean;
}

export interface TranslateResult {
  detectedSourceLang: "en" | "vi";
  targetLang: "en" | "vi";
  translation: string;
  note: string;
  model: string;
  latencyMs: number;
}

export interface HistoryItem {
  id: string;
  timestamp: number;
  sourceLang: "en" | "vi";
  targetLang: "en" | "vi";
  sourceText: string;
  translatedText: string;
  tone: Tone;
  latencyMs: number;
}

export interface UserPrefs {
  direction: Direction;
  tone: Tone;
  model: ModelSpeed;
  voiceGender: VoiceGender;
  voiceQuality: VoiceQuality;
  speechSpeed: number;
  autoTranslate: boolean;
  includeNote: boolean;
}
