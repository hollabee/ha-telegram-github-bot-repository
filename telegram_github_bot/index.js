import fs from "fs/promises";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { Telegraf } from "telegraf";

const execFileAsync = promisify(execFile);
const env = process.env;

if (!env.TELEGRAM_BOT_TOKEN) throw new Error("Missing TELEGRAM_BOT_TOKEN");
if (!env.GITHUB_TOKEN) throw new Error("Missing GITHUB_TOKEN");

const bot = new Telegraf(env.TELEGRAM_BOT_TOKEN);
const DATA_DIR = "/data";
const TMP_DIR = path.join(DATA_DIR, "tmp");
const STATE_FILE = path.join(DATA_DIR, "state.json");

let ROUTE_MAP = {};
try {
  ROUTE_MAP = JSON.parse(env.ROUTE_MAP_JSON || "{}");
} catch (e) {
  throw new Error(`Invalid ROUTE_MAP_JSON: ${e.message}`);
}

function enabled(v) { return String(v).toLowerCase() === "true"; }
function routeFor(id) { return ROUTE_MAP[String(id)] || null; }
function titleOf(text) { return (text || "Neue Notiz").replace(/\s+/g, " ").trim().slice(0, 80) || "Neue Notiz"; }
async function ensure() { await fs.mkdir(TMP_DIR, { recursive: true }); }
async function state() { try { return JSON.parse(await fs.readFile(STATE_FILE, "utf8")); } catch { return { processed: {}, stats: {} }; } }
async function save(s) { await fs.writeFile(STATE_FILE, JSON.stringify(s, null, 2)); }

function parseClaudeJson(raw) {
  if (!raw) throw new Error("Claude returned no text");
  let txt = String(raw).trim();
  txt = txt.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim();
  const first = txt.indexOf("{");
  const last = txt.lastIndexOf("}");
  if (first !== -1 && last !== -1 && last > first) txt = txt.slice(first, last + 1);
  return JSON.parse(txt);
}

function rawIssue(text, ctx, labels = []) {
  return {
    title: titleOf(text),
    body: [
      "## Rohnotiz",
      text || "Keine Inhalte",
      "",
      "## Metadaten",
      `- Chat ID: ${ctx.chat?.id}`,
      `- User: ${ctx.from?.username || ctx.from?.first_name || "unbekannt"}`,
      `- Message ID: ${ctx.message?.message_id}`,
      `- Eingang: ${new Date().toISOString()}`
    ].join("\n"),
    labels: [...new Set(["telegram", "raw-inbox", ...labels])]
  };
}

async function tgFile(fileId) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getFile`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ file_id: fileId })
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`Telegram getFile failed: ${JSON.stringify(j)}`);
  return j.result;
}

async function tgDownload(filePath, out) {
  const r = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`);
  if (!r.ok) throw new Error(`Telegram download failed: ${r.status}`);
  await fs.writeFile(out, Buffer.from(await r.arrayBuffer()));
  return out;
}

async function toMp3(input, output) {
  await execFileAsync("ffmpeg", ["-y", "-i", input, "-vn", "-acodec", "libmp3lame", "-ar", "16000", "-ac", "1", output]);
  return output;
}

async function transcribe(file) {
  if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY missing");
  const form = new FormData();
  form.append("model", env.OPENAI_TRANSCRIPTION_MODEL || "gpt-4o-mini-transcribe");
  form.append("response_format", "text");
  form.append("file", new Blob([await fs.readFile(file)]), path.basename(file));
  const r = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.OPENAI_API_KEY}` },
    body: form
  });
  if (!r.ok) throw new Error(`Transcription failed: ${r.status} ${await r.text()}`);
  return (await r.text()).trim();
}

async function claudeText(text, route, ctx, origin) {
  if (!enabled(env.ENABLE_CLAUDE_CLEANUP) || !env.ANTHROPIC_API_KEY) return rawIssue(text, ctx, route.labels || []);
  const system = `Du bist ein praeziser Ticket-Editor fuer GitHub Issues. Antworte nur als valides JSON mit title, body, labels. Keine Markdown-Codeblocks. Body in Markdown mit Kontext, Beobachtung, Erwartetes Verhalten, Reproduktion, Acceptance Criteria. Nichts halluzinieren.`;
  const user = `Repo: ${route.owner}/${route.repo}\nStandardlabels: ${(route.labels || []).join(", ")}\nHerkunft: ${origin}\n\nInput:\n${text}`;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: env.ANTHROPIC_MODEL || "claude-sonnet-4-5", max_tokens: 1000, system, messages: [{ role: "user", content: user }] })
  });
  if (!r.ok) throw new Error(`Claude failed: ${r.status} ${await r.text()}`);
  const j = await r.json();
  const txt = j?.content?.find(x => x.type === "text")?.text;
  const p = parseClaudeJson(txt);
  return { title: p.title || titleOf(text), body: p.body || text, labels: [...new Set([...(route.labels || []), ...(p.labels || [])])] };
}

async function claudeImage(file, caption, route, ctx) {
  if (!enabled(env.ENABLE_PHOTOS) || !env.ANTHROPIC_API_KEY) throw new Error("Photo processing disabled or ANTHROPIC_API_KEY missing");
  const b64 = (await fs.readFile(file)).toString("base64");
  const system = `Analysiere das Bild als GitHub-Issue. Antworte nur als valides JSON mit title, body, labels. Keine Markdown-Codeblocks.`;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: env.ANTHROPIC_MODEL || "claude-sonnet-4-5", max_tokens: 1200, system, messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } }, { type: "text", text: `Repo: ${route.owner}/${route.repo}\nCaption: ${caption || "keine"}\nFormuliere ein sauberes Issue.` }] }] })
  });
  if (!r.ok) throw new Error(`Claude image failed: ${r.status} ${await r.text()}`);
  const j = await r.json();
  const txt = j?.content?.find(x => x.type === "text")?.text;
  const p = parseClaudeJson(txt);
  return { title: p.title || "Screenshot-Notiz", body: p.body || caption || "Screenshot", labels: [...new Set([...(route.labels || []), ...(p.labels || []), "screenshot"])] };
}

async function ghIssue(route, issue) {
  const url = `https://api.github.com/repos/${route.owner}/${route.repo}/issues`;
  let r = await fetch(url, {
    method: "POST",
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${env.GITHUB_TOKEN}`, "X-GitHub-Api-Version": env.GITHUB_API_VERSION || "2022-11-28", "content-type": "application/json", "user-agent": "ha-telegram-github-bot" },
    body: JSON.stringify(issue)
  });
  if (r.status === 422 && issue.labels?.length) {
    r = await fetch(url, {
      method: "POST",
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${env.GITHUB_TOKEN}`, "X-GitHub-Api-Version": env.GITHUB_API_VERSION || "2022-11-28", "content-type": "application/json", "user-agent": "ha-telegram-github-bot" },
      body: JSON.stringify({ title: issue.title, body: issue.body })
    });
  }
  if (!r.ok) throw new Error(`GitHub failed: ${r.status} ${await r.text()}`);
  return await r.json();
}

async function createFromText(ctx, route, text, forceRaw = false) {
  let issue;
  try { issue = forceRaw ? rawIssue(text, ctx, route.labels || []) : await claudeText(text, route, ctx, "Telegram Text"); }
  catch (e) { console.warn(e.message); issue = rawIssue(text, ctx, [...(route.labels || []), "claude-fallback"]); }
  const g = await ghIssue(route, issue);
  await ctx.reply(`✅ Issue erstellt in ${route.owner}/${route.repo}\n#${g.number}: ${g.title}\n${g.html_url}`);
}

async function main() {
  await ensure();
  let s = await state();
  bot.start(ctx => ctx.reply("Bereit. Text, Voice Notes und Screenshots/Fotos koennen zu GitHub Issues werden."));
  bot.command("ping", ctx => ctx.reply("pong"));
  bot.command("route", ctx => { const r = routeFor(ctx.chat.id); return ctx.reply(r ? `Repo: ${r.owner}/${r.repo}` : `Dieser Chat ist keinem Repo zugeordnet. Chat ID: ${ctx.chat.id}`); });
  bot.command("raw", async ctx => { const r = routeFor(ctx.chat.id); if (!r) return ctx.reply(`Dieser Chat ist keinem Repo zugeordnet. Chat ID: ${ctx.chat.id}`); const t = (ctx.message.text || "").replace(/^\/raw\s*/, "").trim(); if (!t) return ctx.reply("Bitte Text nach /raw mitgeben."); await createFromText(ctx, r, t, true); });
  bot.on("message", async ctx => {
    const key = `${ctx.chat?.id}:${ctx.message?.message_id}`;
    if (s.processed[key]) return;
    s.processed[key] = Date.now();
    await save(s);
    const r = routeFor(ctx.chat.id);
    if (!r) return ctx.reply(`Dieser Chat ist keinem Repo zugeordnet. Chat ID: ${ctx.chat.id}`);
    try {
      if (ctx.message.text && !ctx.message.text.startsWith("/")) return await createFromText(ctx, r, ctx.message.text, false);
      if (ctx.message.photo?.length) {
        const p = ctx.message.photo.at(-1);
        const f = await tgFile(p.file_id);
        const local = path.join(TMP_DIR, `photo_${ctx.chat.id}_${ctx.message.message_id}.jpg`);
        await tgDownload(f.file_path, local);
        let issue;
        try { issue = await claudeImage(local, ctx.message.caption || "", r, ctx); }
        catch(e) { issue = rawIssue(ctx.message.caption || "Screenshot/Foto ohne Caption", ctx, [...(r.labels || []), "screenshot", "claude-fallback"]); }
        const g = await ghIssue(r, issue);
        return ctx.reply(`🖼️ Issue aus Screenshot erstellt\n#${g.number}: ${g.title}\n${g.html_url}`);
      }
      if (ctx.message.voice) {
        if (!enabled(env.ENABLE_VOICE)) return ctx.reply("Voice-Verarbeitung ist deaktiviert.");
        const f = await tgFile(ctx.message.voice.file_id);
        const ogg = path.join(TMP_DIR, `voice_${ctx.chat.id}_${ctx.message.message_id}.ogg`);
        const mp3 = path.join(TMP_DIR, `voice_${ctx.chat.id}_${ctx.message.message_id}.mp3`);
        await tgDownload(f.file_path, ogg);
        await toMp3(ogg, mp3);
        let txt;
        try { txt = await transcribe(mp3); } catch(e) { txt = `(Transkription fehlgeschlagen) ${e.message}`; }
        return await createFromText(ctx, r, `Voice Note\n${txt}`, false);
      }
      await ctx.reply("Nachrichtentyp erkannt, aber aktuell nicht verarbeitet.");
    } catch(e) { console.error(e); await ctx.reply(`❌ Fehler: ${e.message}`); }
  });
  await bot.launch();
  console.log("Bot launched");
}

main().catch(e => { console.error(e); process.exit(1); });
process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
