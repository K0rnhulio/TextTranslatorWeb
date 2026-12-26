const VERTEX_BASE = "https://aiplatform.googleapis.com/v1/publishers/google";
const CLOUD_TTS_URL = "https://texttospeech.googleapis.com/v1/text:synthesize";

async function safeFetch(url, options, label) {
  try {
    return await fetch(url, {
      ...options,
      signal: options?.signal ?? AbortSignal.timeout(25_000),
    });
  } catch (err) {
    const cause = err?.cause;
    const detail = [cause?.code, cause?.syscall, cause?.hostname, cause?.message]
      .filter(Boolean)
      .join(" ");
    const msg = detail ? `${label} network error: ${detail}` : `${label}: ${err?.message || "fetch failed"}`;
    const wrapped = new Error(msg);
    wrapped.status = 502;
    wrapped.cause = cause || err;
    throw wrapped;
  }
}

export const TONE_PROMPTS = {
  auto: "Choose natural Vietnamese pronouns and honorifics (bạn, mình, tôi, anh, chị, em) from context.",
  casual: "Use friendly, casual peer Vietnamese pronouns (bạn / mình) suitable for friends or peers.",
  respectful: "Use warm, respectful Vietnamese pronouns and polite particles (anh / chị / em / dạ / ạ) suitable for polite everyday conversation.",
  formal: "Use polite, formal Vietnamese (tôi / anh / chị / ạ) suitable for elders, strangers, or business settings.",
};

export const MODELS = {
  fast: "gemini-3.1-flash-lite",
  quality: "gemini-3.5-flash",
};

export function selectCloudVoice(lang, gender = "female", quality = "fast") {
  const isVi = lang === "vi";
  const isMale = gender === "male";
  if (quality === "hd") {
    if (isVi) return { languageCode: "vi-VN", name: isMale ? "vi-VN-Chirp3-HD-Schedar" : "vi-VN-Chirp3-HD-Aoede" };
    return { languageCode: "en-US", name: isMale ? "en-US-Chirp3-HD-Charon" : "en-US-Chirp3-HD-Aoede" };
  }
  if (isVi) return { languageCode: "vi-VN", name: isMale ? "vi-VN-Neural2-D" : "vi-VN-Neural2-A" };
  return { languageCode: "en-US", name: isMale ? "en-US-Neural2-D" : "en-US-Neural2-F" };
}

export async function translateText({
  apiKey,
  text,
  direction = "auto",
  tone = "auto",
  model = "fast",
  includeNote = false,
}) {
  if (!apiKey) throw new Error("VERTEX_API_KEY is not configured on the server.");
  const modelId = MODELS[model] || MODELS.fast;
  const toneHint = TONE_PROMPTS[tone] || TONE_PROMPTS.auto;

  const dirInstruction =
    direction === "en-vi"
      ? "Source language is English (en). Target language is Vietnamese (vi)."
      : direction === "vi-en"
        ? "Source language is Vietnamese (vi). Target language is English (en)."
        : "Auto-detect whether the text is English (en) or Vietnamese (vi), and translate it into the other language.";

  const systemText = [
    "You are an expert English-Vietnamese translator.",
    dirInstruction,
    toneHint,
    "Preserve exact meaning, line breaks, formatting, tone, and handle English-Vietnamese code-switching naturally.",
    "Do not add extra explanations inside the translation field.",
    includeNote
      ? 'If helpful, put a very brief (<= 14 words) English note in "note" explaining a key Vietnamese pronoun or nuance; otherwise set "note" to "".'
      : 'Always set "note" to "".',
    'Return ONLY valid JSON matching the schema.',
  ].join("\n");

  const payload = {
    systemInstruction: { parts: [{ text: systemText }] },
    contents: [{ role: "user", parts: [{ text }] }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          detectedSourceLang: { type: "STRING", enum: ["en", "vi"] },
          translation: { type: "STRING" },
          note: { type: "STRING" },
        },
        propertyOrdering: ["detectedSourceLang", "translation", "note"],
        required: ["detectedSourceLang", "translation", "note"],
      },
      thinkingConfig: { thinkingLevel: "MINIMAL" },
    },
  };

  const t0 = Date.now();
  const res = await safeFetch(
    `${VERTEX_BASE}/models/${modelId}:generateContent`,
    {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey.trim(),
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
    },
    "Vertex AI",
  );

  const raw = await res.text();
  if (!res.ok) {
    let msg = `Vertex AI HTTP ${res.status}`;
    try {
      const errJson = JSON.parse(raw);
      if (errJson?.error?.message) msg = errJson.error.message;
    } catch {}
    const err = new Error(msg);
    err.status = res.status >= 400 && res.status < 600 ? res.status : 502;
    throw err;
  }

  const json = JSON.parse(raw);
  const contentText = json?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  if (!contentText.trim()) throw new Error("Empty translation returned by Vertex AI.");

  const parsed = JSON.parse(contentText);
  const detectedSourceLang =
    direction === "en-vi"
      ? "en"
      : direction === "vi-en"
        ? "vi"
        : parsed.detectedSourceLang === "vi"
          ? "vi"
          : "en";
  const targetLang = detectedSourceLang === "en" ? "vi" : "en";

  return {
    detectedSourceLang,
    targetLang,
    translation: (parsed.translation || "").trim(),
    note: (parsed.note || "").trim(),
    model: modelId,
    latencyMs: Date.now() - t0,
  };
}

export async function synthesizeSpeech({
  cloudTtsKey,
  vertexApiKey,
  text,
  lang = "vi",
  gender = "female",
  quality = "fast",
  speed = 1.0,
}) {
  const safeSpeed = Math.min(1.5, Math.max(0.7, Number(speed) || 1.0));

  if (cloudTtsKey) {
    try {
      const voice = selectCloudVoice(lang, gender, quality);
      const res = await safeFetch(
        `${CLOUD_TTS_URL}?key=${encodeURIComponent(cloudTtsKey.trim())}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({
            input: { text },
            voice,
            audioConfig: {
              audioEncoding: "MP3",
              speakingRate: safeSpeed,
            },
          }),
        },
        "Cloud TTS",
      );
      if (res.ok) {
        const j = await res.json();
        if (j?.audioContent) {
          return {
            buffer: Buffer.from(j.audioContent, "base64"),
            contentType: "audio/mpeg",
            voice: voice.name,
          };
        }
      } else {
        const errBody = await res.text();
        console.warn(`[TTS] Cloud TTS HTTP ${res.status}, falling back to Vertex TTS:`, errBody.slice(0, 180));
      }
    } catch (e) {
      console.warn("[TTS] Cloud TTS error, falling back to Vertex TTS:", e.message);
    }
  }

  if (!vertexApiKey) {
    throw new Error("Neither GOOGLE_CLOUD_TTS_KEY nor VERTEX_API_KEY is configured for TTS.");
  }

  const voiceName = gender === "male" ? "Charon" : "Aoede";
  const res = await safeFetch(
    `${VERTEX_BASE}/models/gemini-3.8-flash-lite-tts:generateContent`,
    {
      method: "POST",
      headers: {
        "x-goog-api-key": vertexApiKey.trim(),
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      }),
    },
    "Vertex TTS",
  );
  const raw = await res.text();
  if (!res.ok) {
    throw new Error(`Vertex TTS HTTP ${res.status}: ${raw.slice(0, 200)}`);
  }
  const j = JSON.parse(raw);
  const inline = j?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inline?.data) throw new Error("Empty audio returned by Vertex TTS.");
  return {
    buffer: Buffer.from(inline.data, "base64"),
    contentType: inline.mimeType || "audio/wav",
    voice: `gemini-3.8-flash-lite-tts/${voiceName}`,
  };
}
