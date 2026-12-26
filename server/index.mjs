import crypto from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { synthesizeSpeech, translateText } from "./google.mjs";

// Prefer IPv4 first inside Docker/Coolify containers where IPv6 egress is often disabled.
dns.setDefaultResultOrder("ipv4first");
if (typeof net.setDefaultAutoSelectFamily === "function") {
  net.setDefaultAutoSelectFamily(true);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

// Lightweight .env loader for local development (Coolify injects env vars directly)
function loadDotEnv() {
  const envFile = path.join(ROOT_DIR, ".env");
  if (!fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadDotEnv();

function cleanEnv(val) {
  return String(val || "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/[\r\n]+/g, "")
    .trim();
}

const PORT = Number(process.env.PORT || 3000);
const VERTEX_API_KEY = cleanEnv(process.env.VERTEX_API_KEY || process.env.GEMINI_API_KEY);
const GOOGLE_CLOUD_TTS_KEY = cleanEnv(process.env.GOOGLE_CLOUD_TTS_KEY);
const APP_PASSWORD = cleanEnv(process.env.APP_PASSWORD);
const COOKIE_NAME = "tw_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_TRANSLATE_CHARS = 6000;
const MAX_TTS_CHARS = 1500;

const SIGNING_KEY = crypto
  .createHash("sha256")
  .update(process.env.SESSION_SECRET || `translator-web:${APP_PASSWORD}`)
  .digest();

// Simple per-IP failed login limiter (max 10 failures per 15 min)
const failedLogins = new Map();
function isRateLimited(ip) {
  const now = Date.now();
  const entry = failedLogins.get(ip);
  if (!entry || now > entry.resetAt) return false;
  return entry.count >= 10;
}
function recordLoginFailure(ip) {
  const now = Date.now();
  const entry = failedLogins.get(ip);
  if (!entry || now > entry.resetAt) {
    failedLogins.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
  } else {
    entry.count += 1;
  }
}

function timingSafeEquals(a, b) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function createSessionToken() {
  const expires = String(Date.now() + SESSION_TTL_MS);
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(expires).digest("base64url");
  return `${expires}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [expires, sig] = parts;
  if (Number(expires) < Date.now()) return false;
  const expected = crypto.createHmac("sha256", SIGNING_KEY).update(expires).digest("base64url");
  return timingSafeEquals(sig, expected);
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function isAuthenticated(req) {
  if (!APP_PASSWORD) return true;
  const cookies = parseCookies(req.headers.cookie);
  return verifySessionToken(cookies[COOKIE_NAME]);
}

function requireAuth(req, res, next) {
  if (isAuthenticated(req)) return next();
  return res.status(401).json({ error: "Authentication required" });
}

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "64kb" }));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    vertexConfigured: Boolean(VERTEX_API_KEY),
    cloudTtsConfigured: Boolean(GOOGLE_CLOUD_TTS_KEY),
    authRequired: Boolean(APP_PASSWORD),
  });
});

app.get("/api/auth/status", (req, res) => {
  res.json({
    required: Boolean(APP_PASSWORD),
    authenticated: isAuthenticated(req),
    vertexConfigured: Boolean(VERTEX_API_KEY),
    cloudTtsConfigured: Boolean(GOOGLE_CLOUD_TTS_KEY),
  });
});

app.post("/api/auth/login", (req, res) => {
  if (!APP_PASSWORD) {
    return res.json({ ok: true, authenticated: true });
  }
  const ip = req.ip || "unknown";
  if (isRateLimited(ip)) {
    return res.status(429).json({ error: "Too many failed attempts. Please wait 15 minutes." });
  }
  const password = String(req.body?.password || "");
  if (!timingSafeEquals(password, APP_PASSWORD)) {
    recordLoginFailure(ip);
    return res.status(401).json({ error: "Incorrect password or PIN." });
  }
  failedLogins.delete(ip);
  const token = createSessionToken();
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
  const cookieParts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttps) cookieParts.push("Secure");
  res.setHeader("Set-Cookie", cookieParts.join("; "));
  return res.json({ ok: true, authenticated: true });
});

app.post("/api/auth/logout", (_req, res) => {
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});

app.post("/api/translate", requireAuth, async (req, res) => {
  try {
    const text = String(req.body?.text || "").trim();
    if (!text) return res.status(400).json({ error: "Text is required." });
    if (text.length > MAX_TRANSLATE_CHARS) {
      return res.status(400).json({ error: `Text exceeds ${MAX_TRANSLATE_CHARS} character limit.` });
    }
    const direction = ["auto", "en-vi", "vi-en"].includes(req.body?.direction)
      ? req.body.direction
      : "auto";
    const tone = ["auto", "casual", "respectful", "formal"].includes(req.body?.tone)
      ? req.body.tone
      : "auto";
    const model = ["fast", "quality"].includes(req.body?.model) ? req.body.model : "fast";
    const includeNote = Boolean(req.body?.includeNote);

    const result = await translateText({
      apiKey: VERTEX_API_KEY,
      text,
      direction,
      tone,
      model,
      includeNote,
    });
    res.json(result);
  } catch (err) {
    console.error("[/api/translate]", err);
    res.status(err.status || 500).json({ error: err.message || "Translation failed." });
  }
});

app.post("/api/tts", requireAuth, async (req, res) => {
  try {
    const text = String(req.body?.text || "").trim();
    if (!text) return res.status(400).json({ error: "Text is required." });
    if (text.length > MAX_TTS_CHARS) {
      return res.status(400).json({ error: `Speech text exceeds ${MAX_TTS_CHARS} character limit.` });
    }
    const lang = req.body?.lang === "en" ? "en" : "vi";
    const gender = req.body?.gender === "male" ? "male" : "female";
    const quality = req.body?.quality === "hd" ? "hd" : "fast";
    const speed = Number(req.body?.speed) || 1.0;

    const { buffer, contentType, voice } = await synthesizeSpeech({
      cloudTtsKey: GOOGLE_CLOUD_TTS_KEY,
      vertexApiKey: VERTEX_API_KEY,
      text,
      lang,
      gender,
      quality,
      speed,
    });
    res.setHeader("Content-Type", contentType);
    res.setHeader("X-TTS-Voice", voice);
    res.setHeader("Cache-Control", "no-store");
    res.send(buffer);
  } catch (err) {
    console.error("[/api/tts]", err);
    res.status(500).json({ error: err.message || "Speech synthesis failed." });
  }
});

// Serve built Vite SPA in production
const distDir = path.join(ROOT_DIR, "dist");
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get("/{*splat}", (_req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `[TranslatorWeb] listening on :${PORT} | vertex=${Boolean(VERTEX_API_KEY)} | cloudTts=${Boolean(GOOGLE_CLOUD_TTS_KEY)} | auth=${Boolean(APP_PASSWORD)}`
  );
});
