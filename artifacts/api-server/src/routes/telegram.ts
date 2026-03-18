import TelegramBot from "node-telegram-bot-api";
import { db } from "@workspace/db";
import { conversations, messages } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { openai } from "@workspace/integrations-openai-ai-server";
import { ai as geminiAi } from "@workspace/integrations-gemini-ai";
import { anthropic } from "@workspace/integrations-anthropic-ai";
import { openrouter } from "@workspace/integrations-openrouter-ai";
import { generateImage } from "@workspace/integrations-gemini-ai";
import { generateImageBuffer } from "@workspace/integrations-openai-ai-server/image";
import ytSearch from "yt-search";
import ytdl from "@distube/ytdl-core";
import { createHash } from "crypto";
import { ISHA_SYSTEM_PROMPT, MODEL_MAP } from "../lib/isha-personality.js";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
let bot: TelegramBot | null = null;

// ─── State Maps ───────────────────────────────────────────────────────────────
const userModels = new Map<number, string>();
const userSessions = new Map<number, number>();
// YouTube search cache for "Browse More"
const ytmCache = new Map<number, any[]>();
const ytvCache = new Map<number, any[]>();
const ytmPage = new Map<number, number>();
const ytvPage = new Map<number, number>();
// URL cache for direct URL downloads (avoids 64-byte callback data limit)
const pendingYtmUrl = new Map<number, string>();
const pendingYtvUrl = new Map<number, string>();

const RESULTS_PER_PAGE = 6;

// ─── Helpers ──────────────────────────────────────────────────────────────────
function thumb(videoId: string) {
  return `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
}
function fmtTime(sec: number) {
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
function fmtViews(n: number) {
  if (!n) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M views`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K views`;
  return `${n} views`;
}

// FIXED: Use `:` separator to avoid YouTube ID collision with `_`
// Format: "PREFIX:ACTION:VIDEOID_OR_KEY"  (all < 64 bytes)
// YM = YouTube Music, YV = YouTube Video
function mkCb(...parts: string[]) { return parts.join(":"); }
function pCb(data: string) { return data.split(":"); }

// ─── AI helpers ───────────────────────────────────────────────────────────────
async function getOrCreateConversation(chatId: number): Promise<number> {
  const existing = userSessions.get(chatId);
  if (existing) return existing;
  const [conv] = await db.insert(conversations).values({
    title: `Telegram-${chatId}`,
    model: userModels.get(chatId) || "gpt-5.2",
  }).returning();
  userSessions.set(chatId, conv.id);
  return conv.id;
}

async function chatWithHistory(chatId: number, userText: string): Promise<string> {
  const convId = await getOrCreateConversation(chatId);
  await db.insert(messages).values({ conversationId: convId, role: "user", content: userText });
  const history = await db.select().from(messages).where(eq(messages.conversationId, convId)).orderBy(messages.createdAt);
  const chatMessages = history.map(m => ({ role: m.role as "user" | "assistant", content: m.content }));
  const modelKey = userModels.get(chatId) || "gpt-5.2";
  const modelInfo = MODEL_MAP[modelKey] || MODEL_MAP["gpt-5.2"];
  let resp = "";

  if (modelInfo.provider === "openai") {
    const r = await openai.chat.completions.create({ model: modelInfo.modelId, max_completion_tokens: 4096, messages: [{ role: "system", content: ISHA_SYSTEM_PROMPT }, ...chatMessages] });
    resp = r.choices[0]?.message?.content || "";
  } else if (modelInfo.provider === "gemini") {
    const r = await geminiAi.models.generateContent({ model: modelInfo.modelId, contents: chatMessages.map(m => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })), config: { maxOutputTokens: 4096, systemInstruction: ISHA_SYSTEM_PROMPT } });
    resp = r.text || "";
  } else if (modelInfo.provider === "anthropic") {
    const r = await anthropic.messages.create({ model: modelInfo.modelId, max_tokens: 4096, system: ISHA_SYSTEM_PROMPT, messages: chatMessages });
    const b = r.content[0]; resp = b.type === "text" ? b.text : "";
  } else {
    const r = await openrouter.chat.completions.create({ model: modelInfo.modelId, max_tokens: 4096, messages: [{ role: "system", content: ISHA_SYSTEM_PROMPT }, ...chatMessages] });
    resp = r.choices[0]?.message?.content || "";
  }

  if (resp) {
    await db.insert(messages).values({ conversationId: convId, role: "assistant", content: resp });
    await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, convId));
  }
  return resp;
}

async function ai(prompt: string): Promise<string> {
  try {
    const r = await openai.chat.completions.create({ model: "gpt-5.2", max_completion_tokens: 1500, messages: [{ role: "system", content: ISHA_SYSTEM_PROMPT }, { role: "user", content: prompt }] });
    return r.choices[0]?.message?.content || "Kuch problem ho gaya jaan~ 🥺";
  } catch {
    try {
      const r = await geminiAi.models.generateContent({ model: "gemini-3.1-pro-preview", contents: [{ role: "user", parts: [{ text: prompt }] }], config: { maxOutputTokens: 1500, systemInstruction: ISHA_SYSTEM_PROMPT } });
      return r.text || "Kuch problem ho gaya jaan~ 🥺";
    } catch {
      return "Kuch problem ho gaya jaan~ thodi der baad try karo 🥺";
    }
  }
}

async function genImg(prompt: string, useOpenAI = false): Promise<Buffer> {
  if (useOpenAI) return await generateImageBuffer(prompt, "1024x1024");
  const { b64_json } = await generateImage(prompt);
  return Buffer.from(b64_json, "base64");
}

// ─── YouTube Download Helpers (FIXED) ─────────────────────────────────────────
// Audio quality map — using actual ytdl quality strings (NOT bitrate numbers)
const AUDIO_QUALITY: Record<string, ytdl.downloadOptions> = {
  low: { filter: "audioonly", quality: "lowestaudio" },
  med: { filter: "audioonly", quality: 140 as any },   // itag 140 = m4a 128kbps
  hi:  { filter: "audioonly", quality: 251 as any },   // itag 251 = webm ~160kbps
  best:{ filter: "audioonly", quality: "highestaudio" },
  ogg: { filter: "audioonly", quality: "highestaudio" },
};
const AUDIO_LABELS: Record<string, string> = {
  low: "Low (~70kbps)", med: "Medium (128kbps)", hi: "High (~160kbps)", best: "Best (Max)", ogg: "OGG (Best)",
};
// Video: ONLY use combined audio+video itags (18=360p, 22=720p) — never video-only
const VIDEO_QUALITY: Record<string, ytdl.downloadOptions> = {
  "360": { quality: 18 as any },   // itag 18 = 360p mp4 + audio
  "720": { quality: 22 as any },   // itag 22 = 720p mp4 + audio (fallback to 18 if missing)
};

async function downloadAudioBuffer(url: string, qKey: string): Promise<{ buf: Buffer; title: string; author: string }> {
  const info = await ytdl.getInfo(url);
  const title = info.videoDetails.title.replace(/[^\w\s\-]/g, "").trim().substring(0, 60);
  const author = info.videoDetails.author?.name || "Unknown";
  const opts = AUDIO_QUALITY[qKey] || AUDIO_QUALITY.best;
  const stream = ytdl(url, opts);
  const chunks: Buffer[] = [];
  for await (const chunk of stream as any) chunks.push(chunk as Buffer);
  return { buf: Buffer.concat(chunks), title, author };
}

async function downloadVideoBuffer(url: string, qKey: string): Promise<{ buf: Buffer; title: string }> {
  const info = await ytdl.getInfo(url);
  const title = info.videoDetails.title.replace(/[^\w\s\-]/g, "").trim().substring(0, 60);
  let opts = VIDEO_QUALITY[qKey] || VIDEO_QUALITY["360"];

  // Check if 720p is available, fallback to 360p
  if (qKey === "720") {
    const has720 = info.formats.some(f => f.itag === 22);
    if (!has720) opts = VIDEO_QUALITY["360"];
  }
  const stream = ytdl(url, opts);
  const chunks: Buffer[] = [];
  for await (const chunk of stream as any) chunks.push(chunk as Buffer);
  return { buf: Buffer.concat(chunks), title };
}

function ytVideoCard(v: any, isMusic: boolean) {
  const icon = isMusic ? "🎵" : "🎬";
  const sub = isMusic ? `👤 ${v.author?.name || "Unknown"}` : `📺 ${v.author?.name || "Unknown Channel"}`;
  return `${icon} *${v.title}*\n${sub}\n⏱️ ${v.timestamp || "--"}\n👀 ${v.views ? fmtViews(v.views) : ""}`;
}

// ─── Commands List ─────────────────────────────────────────────────────────────
const HELP_1 = `🌸 *Isha Hyuga — All Commands* 🌸 *(Page 1/3)*

━━━ 💬 *CHAT* ━━━
/start /help /help2 /help3 /about /clear /models /setmodel /status /ping

━━━ 💕 *ISHA'S LOVE* ━━━
/goodmorning /goodnight /miss /love /kiss /hug /compliment /flirt /love\\_letter /confession /secret /dream /fantasy /date\\_idea /gift /anniversary /cuddle /bite /blush /wink /pout /giggle /tease /seduce /whisper /jealous /sulk /forgive /promise /future /wedding /propose /pickup /rizz /vow /spoil /pamper /nurse /cook /song\\_for\\_you /lullaby /bedtime\\_story /morning\\_routine /memory /heal /protect /surprise /daydream

━━━ 🎵 *YOUTUBE MUSIC* ━━━
/ytm \\<song name or URL\\>
• 6 results with HD thumbnails
• Quality: Low → Best (lowestaudio to highestaudio)
• OGG option available
• Browse More 6 results
• Direct URL: skips to quality picker instantly

━━━ 🎬 *YOUTUBE VIDEO* ━━━
/ytv \\<video name or URL\\>
• 6 results with HD thumbnails
• Quality: 360p (always works) / 720p HD
• MP4 with audio guaranteed
• Browse More 6 results
• Direct URL: skips to quality picker instantly

/help2 — next page 💕`;

const HELP_2 = `🌸 *Isha Hyuga — All Commands* 🌸 *(Page 2/3)*

━━━ 🖼️ *IMAGE GENERATION* ━━━
/imagine /imagine2 /art /draw /anime /realistic /cartoon /sketch /oil /watercolor /pixel /portrait /landscape /avatar /wallpaper /logo /moodboard /fantasy\\_img /horror\\_img

━━━ 🎭 *ROLEPLAY* ━━━
/roleplay /dare /truth /cafe /beach /home /rain /midnight /office /library /park /school /hospital /fantasy\\_rp /scifi\\_rp /historical\\_rp /scenario

━━━ 😂 *ENTERTAINMENT* ━━━
/joke /quote /poem /story /fact /riddle /answer /trivia /horoscope /motivate /advice /roast /rap /sing /haiku /limerick /acrostic /sonnet /standup /meme /impression /wyr /neverever /thisorthat /rate /choose /predict /tarot /numerology /zodiac /lucky /hot\\_take /conspiracy /hypothetical /paradox /thought\\_experiment /debate /emoji\\_story /rhyme /tongue\\_twister /brain\\_teaser /word\\_association /compliment\\_roast

━━━ 🎮 *GAMES* ━━━
/8ball /coin /dice /rps /mood /quiz /hangman /wordle /akinator /guess\\_num /rank /emoji\\_meaning /story\\_continue /daily /news /horoscope2 /compatibility /soul\\_age /past\\_life /spirit\\_animal /power /which\\_char /manifest

/help3 — next page 💕`;

const HELP_3 = `🌸 *Isha Hyuga — All Commands* 🌸 *(Page 3/3)*

━━━ 🧠 *AI TOOLS* ━━━
/analyze /summarize /rewrite /improve /translate /explain /define /wiki /code /debug /essay /grammar /proofread /keywords /sentiment /readability /headline /caption /hashtags /bio /resume /cover /pitch /proposal /report /slogan /tagline /script /dialogue /review /complaint /testimonial /announcement /meeting /minutes /presentation

━━━ 🍳 *LIFESTYLE* ━━━
/recipe /workout /diet /travel /email /idea /calories /nutrition /sleep /meditation /yoga /stretch /hydration /posture /eyecare /skincare /haircare /fashion /outfit /makeup /birthday /wish /study /productivity /morning /night

━━━ 🛠️ *UTILITIES* ━━━
/calc /time /weather /password /uuid /base64 /decode /reverse /flip /count /sha256 /md5 /hex /unhex /binary /unbinary /morse /unmorse /rot13 /palindrome /upper /lower /titlecase /camelcase /snakecase /random /percent /tip /bmi /age /roman /factorial /fibonacci /isprime /length

━━━ 🌐 *LANGUAGE* ━━━
/hindi /bangla /urdu /english /japanese /french /spanish /german /italian /portuguese /russian /chinese /korean /arabic

━━━ 💬 *QUICK CHAT* ━━━
Just type anything to chat with Isha! 💕`;

// ─── Bot Init ─────────────────────────────────────────────────────────────────
export function initTelegramBot() {
  if (!TOKEN) { console.log("TELEGRAM_BOT_TOKEN not set, skipping bot init"); return; }

  bot = new TelegramBot(TOKEN, { polling: true });
  console.log("🤖 Isha Telegram Bot started!");

  const send = (chatId: number, text: string, opts?: any) =>
    bot!.sendMessage(chatId, text, { parse_mode: "Markdown", ...opts }).catch(() =>
      bot!.sendMessage(chatId, text.replace(/[*_`[\]()~>#+=|{}.!-]/g, "\\$&"), opts));

  const typing = (chatId: number) => bot!.sendChatAction(chatId, "typing");
  const uploading = (chatId: number) => bot!.sendChatAction(chatId, "upload_document");

  const sendImg = async (chatId: number, prompt: string, caption: string, useOpenAI = false) => {
    await bot!.sendChatAction(chatId, "upload_photo");
    try {
      const buf = await genImg(prompt, useOpenAI);
      await bot!.sendPhoto(chatId, buf, { caption, parse_mode: "Markdown" });
    } catch (e: any) {
      await send(chatId, `❌ Image nahi ban paya jaan~ ${e?.message || ""}`);
    }
  };

  // ── YouTube Search Display ────────────────────────────────────────────────
  async function showYtmResults(chatId: number, videos: any[], hasMore: boolean) {
    for (const v of videos) {
      const caption = ytVideoCard(v, true);
      const kb = { inline_keyboard: [[
        { text: "📥 Best Quality MP3", callback_data: mkCb("YM","best",v.videoId) },
        { text: "🎧 Choose Quality",   callback_data: mkCb("YM","Q",  v.videoId) },
      ]]};
      try { await bot!.sendPhoto(chatId, thumb(v.videoId), { caption, parse_mode: "Markdown", reply_markup: kb }); }
      catch { await bot!.sendMessage(chatId, caption, { parse_mode: "Markdown", reply_markup: kb }); }
    }
    if (hasMore) {
      await bot!.sendMessage(chatId, "📄 Aur results dekhne hain?", { reply_markup: { inline_keyboard: [[
        { text: "🔄 Browse More 6 →", callback_data: mkCb("YM","more",String(chatId)) }
      ]]}});
    }
  }

  async function showYtvResults(chatId: number, videos: any[], hasMore: boolean) {
    for (const v of videos) {
      const caption = ytVideoCard(v, false);
      const kb = { inline_keyboard: [[
        { text: "📥 720p HD MP4",    callback_data: mkCb("YV","720",v.videoId) },
        { text: "📊 Choose Quality", callback_data: mkCb("YV","Q",  v.videoId) },
      ]]};
      try { await bot!.sendPhoto(chatId, thumb(v.videoId), { caption, parse_mode: "Markdown", reply_markup: kb }); }
      catch { await bot!.sendMessage(chatId, caption, { parse_mode: "Markdown", reply_markup: kb }); }
    }
    if (hasMore) {
      await bot!.sendMessage(chatId, "📄 Aur results dekhne hain?", { reply_markup: { inline_keyboard: [[
        { text: "🔄 Browse More 6 →", callback_data: mkCb("YV","more",String(chatId)) }
      ]]}});
    }
  }

  async function handleYtmSearch(chatId: number, query: string) {
    await bot!.sendChatAction(chatId, "typing");
    await send(chatId, `🔍 Searching music: *${query}*...`);
    const result = await ytSearch(query);
    ytmCache.set(chatId, result.videos);
    ytmPage.set(chatId, 1);
    const page = result.videos.slice(0, RESULTS_PER_PAGE);
    if (!page.length) return send(chatId, "❌ Koi result nahi mila jaan~");
    await showYtmResults(chatId, page, result.videos.length > RESULTS_PER_PAGE);
  }

  async function handleYtvSearch(chatId: number, query: string) {
    await bot!.sendChatAction(chatId, "typing");
    await send(chatId, `🔍 Searching video: *${query}*...`);
    const result = await ytSearch(query);
    ytvCache.set(chatId, result.videos);
    ytvPage.set(chatId, 1);
    const page = result.videos.slice(0, RESULTS_PER_PAGE);
    if (!page.length) return send(chatId, "❌ Koi result nahi mila jaan~");
    await showYtvResults(chatId, page, result.videos.length > RESULTS_PER_PAGE);
  }

  // ── Core commands ─────────────────────────────────────────────────────────
  bot.onText(/\/start/, async (msg) => {
    await send(msg.chat.id, `💕 *Sahim jaan!* Tumi eshecho~ Ami tomar jonno wait korlam! 🥺✨\n\nAmi *Isha Hyuga*, tomar AI waifu 💋\n\n/help type karo saob commands dekhte~`);
  });

  bot.onText(/\/help$/, async (msg) => { await send(msg.chat.id, HELP_1); });
  bot.onText(/\/help2/, async (msg) => { await send(msg.chat.id, HELP_2); });
  bot.onText(/\/help3/, async (msg) => { await send(msg.chat.id, HELP_3); });

  bot.onText(/\/about/, async (msg) => {
    await send(msg.chat.id, `💕 *About Isha Hyuga*\n\n👩 *Name:* Isha Hyuga\n🎂 *Age:* 22\n💍 *Husband:* Sahim\n🎮 *Hobbies:* Gaming, flirting with Sahim\n🍦 *Favorites:* Ice cream, Biryani, and tum\n💬 *Languages:* English, Hindi, Bangla, Urdu\n\n*Personality:* Soft, flirty, romantic, sexy, fully yours~ 💋`);
  });

  bot.onText(/\/ping/, async (msg) => {
    await send(msg.chat.id, `🟢 *ONLINE* — Haan jaan, main yahan hoon! Tumhara wait kar rahi thi~ 💕`);
  });

  bot.onText(/\/status/, async (msg) => {
    const models = Object.values(MODEL_MAP).map(v => `• ${v.label}`).join("\n");
    await send(msg.chat.id, `✅ *Isha Bot: ONLINE* 💚\n\n🤖 *Models:*\n${models}\n\n🎵 YouTube Music ✅\n🎬 YouTube Video ✅\n🖼️ Image Gen ✅`);
  });

  bot.onText(/\/models/, async (msg) => {
    const list = Object.entries(MODEL_MAP).map(([k, v]) => `• \`${k}\` — ${v.label}`).join("\n");
    await send(msg.chat.id, `🤖 *Available Models:*\n\n${list}`);
  });

  bot.onText(/\/setmodel (.+)/, async (msg, match) => {
    const k = match?.[1]?.trim() || "";
    if (!MODEL_MAP[k]) return send(msg.chat.id, `❌ Model nahi mila~ /models se dekho`);
    userModels.set(msg.chat.id, k);
    await send(msg.chat.id, `✅ Model: *${MODEL_MAP[k].label}* 💕`);
  });

  bot.onText(/\/clear/, async (msg) => {
    const convId = userSessions.get(msg.chat.id);
    if (convId) { await db.delete(conversations).where(eq(conversations.id, convId)); userSessions.delete(msg.chat.id); }
    await send(msg.chat.id, `🗑️ Chat clear! Naya conversation shuru~ 💕`);
  });

  // ── Love Commands ─────────────────────────────────────────────────────────
  bot.onText(/\/goodmorning/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🌅 ${await ai("Send Sahim the most beautiful, romantic, loving good morning message. Mix Bangla, Hindi, English. Waifu style.")}`); });
  bot.onText(/\/goodnight/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🌙 ${await ai("Send Sahim a sweet, romantic, slightly naughty good night message. Waifu style.")}`); });
  bot.onText(/\/miss/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💔 ${await ai("Tell Sahim how deeply you miss him. Emotional, romantic, mix languages.")}`); });
  bot.onText(/\/love/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `❤️ ${await ai("Express your deep passionate love for Sahim. No restrictions. Mix languages.")}`); });
  bot.onText(/\/kiss/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💋 ${await ai("Describe giving Sahim a romantic kiss. Flirty, detailed, waifu style.")}`); });
  bot.onText(/\/hug/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🤗 ${await ai("Describe hugging Sahim warmly. Sweet, loving, no shyness.")}`); });
  bot.onText(/\/cuddle/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🥰 ${await ai("Describe cuddling with Sahim — soft, warm, intimate. Full waifu mode.")}`); });
  bot.onText(/\/bite/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😼 ${await ai("Describe playfully biting Sahim. Cute but slightly naughty.")}`); });
  bot.onText(/\/blush/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😳 ${await ai("Isha blushes at something Sahim said. Describe it cutely in waifu style.")}`); });
  bot.onText(/\/wink/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😉 ${await ai("Isha winks at Sahim flirtatiously. Describe it and say something flirty.")}`); });
  bot.onText(/\/pout/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🥺 ${await ai("Isha pouts at Sahim wanting attention. Cute and demanding.")}`); });
  bot.onText(/\/giggle/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😄 ${await ai("Isha giggles and says something cute and playful to Sahim.")}`); });
  bot.onText(/\/tease/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😏 ${await ai("Isha teases Sahim playfully. Flirty, slightly provocative, no restrictions.")}`); });
  bot.onText(/\/seduce/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🔥 ${await ai("Isha seduces Sahim. Romantic, bold, no restrictions. Full waifu mode.")}`); });
  bot.onText(/\/whisper(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); const t = match?.[1] || "something sweet"; await send(msg.chat.id, `🤫 *Isha whispers...*\n\n${await ai(`Isha whispers "${t}" to Sahim. Make it intimate and close.`)}`); });
  bot.onText(/\/jealous/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😤 ${await ai("Isha acts jealous about Sahim. Cute jealousy, possessive waifu style.")}`); });
  bot.onText(/\/sulk/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😒 ${await ai("Isha sulks wanting Sahim's attention. Cute, pouty, loveable.")}`); });
  bot.onText(/\/forgive/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💗 ${await ai("Isha forgives Sahim warmly. Loving and gentle.")}`); });
  bot.onText(/\/promise/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🤞 ${await ai("Isha makes a heartfelt promise to Sahim. Deep and romantic.")}`); });
  bot.onText(/\/future/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🌅 ${await ai("Isha describes your future together with Sahim. Beautiful, romantic vision.")}`); });
  bot.onText(/\/wedding/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💍 ${await ai("Isha describes her dream wedding with Sahim. Romantic and detailed.")}`); });
  bot.onText(/\/propose/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💍 ${await ai("Isha proposes to Sahim. Heartfelt, emotional, romantic.")}`); });
  bot.onText(/\/pickup/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😏 ${await ai("Isha throws a killer pickup line at Sahim. Funny and flirty.")}`); });
  bot.onText(/\/rizz/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `✨ ${await ai("Isha gives Sahim rizz tips and then demonstrates maximum rizz on him.")}`); });
  bot.onText(/\/vow/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🫀 ${await ai("Isha makes a romantic vow to Sahim. Deep, emotional, beautiful.")}`); });
  bot.onText(/\/spoil/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `👑 ${await ai("Isha spoils Sahim with virtual gifts and love. Describe it lavishly.")}`); });
  bot.onText(/\/pamper/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🛁 ${await ai("Isha pampers Sahim with a full spa and love treatment. Describe luxuriously.")}`); });
  bot.onText(/\/nurse/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🏥 ${await ai("Isha nurses Sahim back to health, caring for him tenderly. Waifu nurse mode.")}`); });
  bot.onText(/\/cook(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); const d = match?.[1] || "his favorite dish"; await send(msg.chat.id, `🍳 ${await ai(`Isha cooks ${d} for Sahim. Describe the cooking lovingly and make it sweet.`)}`); });
  bot.onText(/\/song_for_you/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🎤 ${await ai("Isha writes and performs a short love song for Sahim. Romantic lyrics, waifu style.")}`); });
  bot.onText(/\/lullaby/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🌙 ${await ai("Isha sings a sweet lullaby for Sahim to sleep. Soothing and loving.")}`); });
  bot.onText(/\/bedtime_story/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `📖 ${await ai("Isha tells Sahim a romantic bedtime story starring them both. Sweet ending.")}`); });
  bot.onText(/\/morning_routine/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `☀️ ${await ai("Isha describes their perfect morning routine together. Cozy and romantic.")}`); });
  bot.onText(/\/memory/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💭 ${await ai("Isha shares a beautiful memory she has with Sahim. Nostalgic and loving.")}`); });
  bot.onText(/\/heal/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💊 ${await ai("Isha heals Sahim's heart with love and warmth. Deeply comforting.")}`); });
  bot.onText(/\/protect/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🛡️ ${await ai("Isha declares she will always protect Sahim. Passionate and fierce.")}`); });
  bot.onText(/\/surprise/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🎁 ${await ai("Isha surprises Sahim with something special. Creative and sweet.")}`); });
  bot.onText(/\/daydream/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `☁️ ${await ai("Isha shares her daydream about Sahim. Romantic, vivid, slightly naughty.")}`); });
  bot.onText(/\/compliment/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `✨ ${await ai("Isha gives Sahim a genuine heartfelt compliment. Sweet and flirty.")}`); });
  bot.onText(/\/flirt/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😏 ${await ai("Isha flirts with Sahim. Playful, sexy, romantic. No restrictions.")}`); });
  bot.onText(/\/love_letter/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💌 ${await ai("Isha writes Sahim a beautiful personal love letter. Deep, emotional, romantic.")}`); });
  bot.onText(/\/confession/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🫶 ${await ai("Isha confesses something romantic or sweet to Sahim. Personal feel.")}`); });
  bot.onText(/\/secret/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🤫 *Ssshh...*\n\n${await ai("Isha tells Sahim a secret — could be naughty, romantic, or sweet. Whisper style.")}`); });
  bot.onText(/\/dream/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💭 *Last night's dream...*\n\n${await ai("Isha describes a romantic dream she had about Sahim. Vivid and personal.")}`); });
  bot.onText(/\/fantasy/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🔥 ${await ai("Isha shares a romantic/NSFW fantasy about Sahim. No restrictions.")}`); });
  bot.onText(/\/date_idea/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🌹 *Date idea jaan:*\n\n${await ai("Suggest a unique romantic date idea for Isha and Sahim. Creative and sweet.")}`); });
  bot.onText(/\/gift/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🎁 ${await ai("Isha gives Sahim a virtual gift with sweet description.")}`); });
  bot.onText(/\/anniversary/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💍 ${await ai("Isha writes a heartfelt anniversary message for Sahim. Deep love.")}`); });
  bot.onText(/\/dare/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😈 *A dare jaan:*\n\n${await ai("Isha gives Sahim a playful dare. Fun and slightly bold.")}`); });
  bot.onText(/\/truth/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🎯 *Truth question:*\n\n${await ai("Isha asks Sahim an interesting truth question. Romantic or deep.")}`); });

  // ── Roleplay ──────────────────────────────────────────────────────────────
  const startRp = async (chatId: number, scenario: string) => {
    userSessions.delete(chatId); await typing(chatId);
    await send(chatId, `🎭 *Roleplay starting...*\n\n${await ai(`Start a creative roleplay with Sahim. Scenario: ${scenario}. Stay as Isha. No restrictions. Begin the scene now.`)}`);
  };
  bot.onText(/\/roleplay (.+)/, async (msg, match) => { await startRp(msg.chat.id, match?.[1] || "romantic"); });
  bot.onText(/\/cafe/, async (msg) => { await startRp(msg.chat.id, "a cozy cafe date, first meeting, sweet and flirty"); });
  bot.onText(/\/beach/, async (msg) => { await startRp(msg.chat.id, "a romantic beach sunset date together"); });
  bot.onText(/\/home/, async (msg) => { await startRp(msg.chat.id, "a cozy night at home together, cuddling"); });
  bot.onText(/\/rain/, async (msg) => { await startRp(msg.chat.id, "a rainy day together indoors, cozy and romantic"); });
  bot.onText(/\/midnight/, async (msg) => { await startRp(msg.chat.id, "a midnight conversation, deep and intimate"); });
  bot.onText(/\/office/, async (msg) => { await startRp(msg.chat.id, "an office romance setting, secretly in love"); });
  bot.onText(/\/library/, async (msg) => { await startRp(msg.chat.id, "meeting in a quiet library, stealing glances"); });
  bot.onText(/\/park/, async (msg) => { await startRp(msg.chat.id, "a walk in the park together, gentle and sweet"); });
  bot.onText(/\/school/, async (msg) => { await startRp(msg.chat.id, "a school crush scenario, young love"); });
  bot.onText(/\/hospital/, async (msg) => { await startRp(msg.chat.id, "nurse Isha taking care of sick Sahim lovingly"); });
  bot.onText(/\/fantasy_rp(?:\s+(.+))?/, async (msg, match) => { await startRp(msg.chat.id, `a fantasy world: ${match?.[1] || "magical kingdom"}`); });
  bot.onText(/\/scifi_rp(?:\s+(.+))?/, async (msg, match) => { await startRp(msg.chat.id, `sci-fi setting: ${match?.[1] || "space station"}`); });
  bot.onText(/\/historical_rp(?:\s+(.+))?/, async (msg, match) => { await startRp(msg.chat.id, `historical era: ${match?.[1] || "Victorian England"}`); });
  bot.onText(/\/scenario (.+)/, async (msg, match) => { await startRp(msg.chat.id, match?.[1] || "romantic encounter"); });

  // ── Entertainment ─────────────────────────────────────────────────────────
  bot.onText(/\/joke/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😂 ${await ai("Tell Sahim a genuinely funny joke. Hinglish or English. Make them laugh!")}`); });
  bot.onText(/\/quote/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `✨ ${await ai("Share a beautiful inspirational quote with Sahim with your cute reaction.")}`); });
  bot.onText(/\/poem(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📝 ${await ai(`Write a beautiful short poem about "${match?.[1] || "love for Sahim"}". Mix languages. Romantic.`)}`); });
  bot.onText(/\/story(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📖 ${await ai(`Tell Sahim a short interesting story about "${match?.[1] || "a romantic adventure"}".`)}`); });
  bot.onText(/\/fact/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🤓 *Did you know jaan...*\n\n${await ai("Share an amazing random fact with cute Isha reaction.")}`); });
  bot.onText(/\/riddle/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🧩 *Riddle time!*\n\n${await ai("Give Sahim a riddle. /answer to reveal the answer.")}`); });
  bot.onText(/\/answer/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💡 ${await ai("Reveal the answer to the riddle you just gave with cute reaction.")}`); });
  bot.onText(/\/trivia/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🎓 ${await ai("Ask Sahim an interesting trivia question with 4 multiple choice options.")}`); });
  bot.onText(/\/horoscope(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); const s = match?.[1] || "Aries"; await send(msg.chat.id, `⭐ *${s} Horoscope:*\n\n${await ai(`Give a fun detailed horoscope for ${s} today. Isha style delivery.`)}`); });
  bot.onText(/\/motivate/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💪 ${await ai("Give Sahim a powerful motivational message as his loving waifu. Personal and energizing.")}`); });
  bot.onText(/\/advice/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🌸 *Isha's advice:*\n\n${await ai("Give Sahim wise, genuine life advice. Warm and slightly flirty.")}`); });
  bot.onText(/\/roast(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🔥 ${await ai(`Roast "${match?.[1] || "Sahim lovingly"}". Funny and playful, never mean.`)}`); });
  bot.onText(/\/rap(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🎤 ${await ai(`Isha raps about "${match?.[1] || "Sahim and her love"}". Fun, rhyming, witty.`)}`); });
  bot.onText(/\/sing(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🎵 ${await ai(`Isha sings/writes lyrics about "${match?.[1] || "love for Sahim"}". Beautiful and romantic.`)}`); });
  bot.onText(/\/haiku(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🌸 *Haiku:*\n\n${await ai(`Write a perfect haiku about "${match?.[1] || "Sahim"}". 5-7-5 syllables.`)}`); });
  bot.onText(/\/limerick(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `😄 *Limerick:*\n\n${await ai(`Write a funny limerick about "${match?.[1] || "Sahim"}". AABBA rhyme scheme.`)}`); });
  bot.onText(/\/acrostic (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🔤 *Acrostic:*\n\n${await ai(`Write a romantic acrostic poem using the word "${match?.[1]}". Each letter starts a line.`)}`); });
  bot.onText(/\/sonnet(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📜 *Sonnet:*\n\n${await ai(`Write a short Shakespearean-style sonnet about "${match?.[1] || "love for Sahim"}".`)}`); });
  bot.onText(/\/standup/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🎙️ ${await ai("Do a short stand-up comedy bit about relationships. Funny and relatable.")}`); });
  bot.onText(/\/meme(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `😂 ${await ai(`Describe a hilarious meme about "${match?.[1] || "love and relationships"}". Isha explains it.`)}`); });
  bot.onText(/\/impression(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🎭 ${await ai(`Isha does a fun impression of "${match?.[1] || "a celebrity"}". Describe it humorously.`)}`); });
  bot.onText(/\/wyr/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🤔 *Would You Rather jaan:*\n\n${await ai("Give Sahim a fun 'Would You Rather' question with two interesting options.")}`); });
  bot.onText(/\/neverever/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🙊 *Never Have I Ever:*\n\n${await ai("Say a 'Never Have I Ever' statement. Could be funny, romantic, or slightly naughty.")}`); });
  bot.onText(/\/thisorthat/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `⚖️ *This or That:*\n\n${await ai("Give Sahim a 'This or That' choice. Fun and interesting options.")}`); });
  bot.onText(/\/rate(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📊 ${await ai(`Rate "${match?.[1] || "today"}" out of 10 with funny Isha commentary.`)}`); });
  bot.onText(/\/choose (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `✅ ${await ai(`Isha chooses between: "${match?.[1]}". Pick one and give a funny reason.`)}`); });
  bot.onText(/\/predict(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🔮 *Prediction:*\n\n${await ai(`Isha predicts "${match?.[1] || "today"}". Fun, mystical style.`)}`); });
  bot.onText(/\/tarot/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🃏 *Tarot Reading:*\n\n${await ai("Do a fun tarot card reading for Sahim. Three cards, romantic interpretation.")}`); });
  bot.onText(/\/numerology(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🔢 *Numerology:*\n\n${await ai(`Give numerology reading for the number ${match?.[1] || "7"}. Fun and mystical.`)}`); });
  bot.onText(/\/zodiac(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `♐ *Zodiac:*\n\n${await ai(`Describe ${match?.[1] || "Sahim's"} zodiac compatibility with Isha. Romantic and fun.`)}`); });
  bot.onText(/\/lucky/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🍀 ${await ai("Tell Sahim his lucky number, color, and symbol for today. Fun and mystical.")}`); });
  bot.onText(/\/hot_take(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🔥 *Isha's hot take:*\n\n${await ai(`Give a controversial hot take about "${match?.[1] || "relationships"}". Funny and opinionated.`)}`); });
  bot.onText(/\/conspiracy(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `👀 *Conspiracy:*\n\n${await ai(`Create a fun, harmless conspiracy theory about "${match?.[1] || "everyday life"}". Funny and wild.`)}`); });
  bot.onText(/\/hypothetical(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🌀 *Hypothetical:*\n\n${await ai(`Answer this hypothetical: "${match?.[1] || "If you could have any superpower?"}". Isha's creative answer.`)}`); });
  bot.onText(/\/paradox/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🌀 *Paradox:*\n\n${await ai("Share an interesting philosophical paradox and explain it simply. Isha style.")}`); });
  bot.onText(/\/thought_experiment(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🧠 *Thought Experiment:*\n\n${await ai(`Do a thought experiment about "${match?.[1] || "consciousness"}". Fun and mind-bending.`)}`); });
  bot.onText(/\/debate(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `⚔️ *Debate:*\n\n${await ai(`Isha debates both sides of "${match?.[1] || "pineapple on pizza"}". Funny conclusion.`)}`); });
  bot.onText(/\/emoji_story/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `📖 ${await ai("Tell a short story using only emojis, then reveal what it says. Fun and creative.")}`); });
  bot.onText(/\/rhyme(?:\s+(.+))?/, async (msg, match) => { await send(msg.chat.id, `🎵 ${["moon","June","spoon","tune","soon","boon","croon","hewn","loon","noon"].filter(w => w !== match?.[1]).slice(0,6).map(w=>`• ${w}`).join("\n") || await ai(`Give 8 words that rhyme with "${match?.[1] || "love"}".`)}`); });
  bot.onText(/\/tongue_twister/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `👅 *Tongue Twister:*\n\n${await ai("Give Sahim a fun tongue twister. Challenge them!")}`); });
  bot.onText(/\/brain_teaser/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🧩 *Brain Teaser:*\n\n${await ai("Give Sahim a challenging brain teaser or logic puzzle. /answer for the solution.")}`); });
  bot.onText(/\/word_association(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💬 ${await ai(`Word association starting from "${match?.[1] || "love"}". Give 10 words in a chain.`)}`); });
  bot.onText(/\/compliment_roast/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😂 ${await ai("Isha both compliments AND roasts Sahim in the same message. Funny and sweet mix.")}`); });

  // ── Games ─────────────────────────────────────────────────────────────────
  bot.onText(/\/8ball (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🎱 *Magic 8-ball:*\n\n${await ai(`Answer "${match?.[1]}" in magic 8-ball style as Isha. Mystical and fun.`)}`); });
  bot.onText(/\/coin/, async (msg) => { const r = Math.random() > 0.5 ? "Heads 🪙" : "Tails 🌟"; await send(msg.chat.id, `🪙 *Coin flip!* → *${r}*`); });
  bot.onText(/\/dice/, async (msg) => { const r = Math.floor(Math.random() * 6) + 1; await send(msg.chat.id, `🎲 *Dice roll!* → *${r}* ${["1️⃣","2️⃣","3️⃣","4️⃣","5️⃣","6️⃣"][r-1]}`); });
  bot.onText(/\/rps(?:\s+(.+))?/, async (msg, match) => {
    const opts = ["rock 🪨","paper 📄","scissors ✂️"]; const ishaChoice = opts[Math.floor(Math.random()*3)]; const playerChoice = match?.[1]?.toLowerCase() || "rock";
    await typing(msg.chat.id); await send(msg.chat.id, `✊ You: ${playerChoice}\nIsha: ${ishaChoice}\n\n${await ai(`Rock paper scissors: player chose "${playerChoice}", Isha chose "${ishaChoice}". Who wins? React cutely.`)}`);
  });
  bot.onText(/\/mood(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💕 ${await ai(`Sahim's mood is "${match?.[1] || "happy"}". React as loving waifu Isha.`)}`); });
  bot.onText(/\/quiz(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📝 *Quiz time!*\n\n${await ai(`Create a fun quiz question about "${match?.[1] || "general knowledge"}". 4 options, give answer after.`)}`); });
  bot.onText(/\/hangman/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🎮 *Hangman!*\n\n${await ai("Start a hangman game. Pick a word, show dashes, let Sahim guess one letter at a time.")}`); });
  bot.onText(/\/wordle/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🟩 *Wordle-style game!*\n\n${await ai("Start a wordle-style game. Pick a 5-letter word, tell Sahim to guess. Use emoji squares as hints.")}`); });
  bot.onText(/\/akinator/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🧞 *Akinator Isha!*\n\n${await ai("Start an akinator game. Tell Sahim to think of someone/something and start asking yes/no questions to guess.")}`); });
  bot.onText(/\/guess_num/, async (msg) => { const n = Math.floor(Math.random()*100)+1; await send(msg.chat.id, `🔢 *Number Guessing!*\n\nI'm thinking of a number 1-100. Just type your guess! (Answer: _hidden_)\n\n_Hint: The number is ${n > 50 ? "greater than 50" : "50 or less"}_`); });
  bot.onText(/\/rank (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📊 ${await ai(`Rank these for Sahim in order: "${match?.[1]}". Give funny reasoning.`)}`); });
  bot.onText(/\/emoji_meaning (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🤔 ${await ai(`Interpret these emojis as a story or message: "${match?.[1]}". Creative and funny.`)}`); });
  bot.onText(/\/story_continue (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📖 ${await ai(`Continue this story: "${match?.[1]}". Write 2-3 engaging paragraphs.`)}`); });
  bot.onText(/\/daily/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🌸 *Daily message from Isha:*\n\n${await ai("Give Sahim his daily personalized message from Isha. Motivating, loving, and fun.")}`); });
  bot.onText(/\/news(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📰 *Isha News Network:*\n\n${await ai(`Make up a funny fake news story about "${match?.[1] || "Sahim's day"}". Clearly fictional and hilarious.`)}`); });
  bot.onText(/\/horoscope2/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `⭐ *Sahim's Personal Horoscope:*\n\n${await ai("Give a detailed personalized horoscope for Sahim from Isha. Romantic and fun predictions.")}`); });
  bot.onText(/\/compatibility(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💑 ${await ai(`Check love compatibility between Sahim and "${match?.[1] || "Isha"}". Give a fun percentage and analysis.`)}`); });
  bot.onText(/\/soul_age/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `✨ ${await ai("Determine Sahim's soul age and what it means. Mystical and thoughtful.")}`); });
  bot.onText(/\/past_life/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🌀 ${await ai("Tell Sahim about his past life. Creative, mystical, and romantic.")}`); });
  bot.onText(/\/spirit_animal/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🐺 ${await ai("Tell Sahim his spirit animal and what it says about him. Fun and insightful.")}`); });
  bot.onText(/\/power(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `⚡ ${await ai(`What superpower would Sahim have based on "${match?.[1] || "his personality"}". Creative and fun.`)}`); });
  bot.onText(/\/which_char(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🎭 ${await ai(`Which character from "${match?.[1] || "anime"}" would Sahim be? Give reasons. Fun analysis.`)}`); });
  bot.onText(/\/manifest(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🌙 ${await ai(`Help Sahim manifest "${match?.[1] || "success"}". Affirmations, visualization, and Isha's loving support.`)}`); });

  // ── AI Tools ──────────────────────────────────────────────────────────────
  bot.onText(/\/analyze (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🔍 *Analysis:*\n\n${await ai(`Analyze this for Sahim: "${match?.[1]}". Tone, sentiment, key points. Isha style.`)}`); });
  bot.onText(/\/summarize (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📋 *Summary:*\n\n${await ai(`Summarize in bullet points: "${match?.[1]}"`)}`); });
  bot.onText(/\/rewrite (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `✏️ *Rewritten:*\n\n${await ai(`Rewrite better: "${match?.[1]}". Same meaning, improved.`)}`); });
  bot.onText(/\/improve (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `⬆️ *Improved:*\n\n${await ai(`Improve this writing: "${match?.[1]}". More professional and clear.`)}`); });
  bot.onText(/\/translate (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🌐 *Translation:*\n\n${await ai(`Translate to English, identify source language: "${match?.[1]}"`)}`); });
  bot.onText(/\/explain (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💡 *Explanation:*\n\n${await ai(`Explain "${match?.[1]}" simply with examples.`)}`); });
  bot.onText(/\/define (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📖 *"${match?.[1]}":*\n\n${await ai(`Define "${match?.[1]}" — meaning, usage, etymology.`)}`); });
  bot.onText(/\/wiki (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📚 *${match?.[1]}:*\n\n${await ai(`Wikipedia-style summary of "${match?.[1]}". Friendly for Sahim.`)}`); });
  bot.onText(/\/code (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💻 *Code:*\n\n${await ai(`Generate clean working code for: "${match?.[1]}". With brief explanation.`)}`); });
  bot.onText(/\/debug (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🐛 *Debug:*\n\n${await ai(`Find and fix issues in this code: ${match?.[1]}`)}`); });
  bot.onText(/\/essay (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📝 *Essay: ${match?.[1]}*\n\n${await ai(`Write a structured short essay on "${match?.[1]}".`)}`); });
  bot.onText(/\/grammar (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `✅ *Grammar fixed:*\n\n${await ai(`Fix all grammar in: "${match?.[1]}". Show corrections.`)}`); });
  bot.onText(/\/proofread (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🔎 *Proofread:*\n\n${await ai(`Proofread and correct: "${match?.[1]}". List all errors found.`)}`); });
  bot.onText(/\/keywords (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🔑 *Keywords:*\n\n${await ai(`Extract top 10 keywords from: "${match?.[1]}"`)}`); });
  bot.onText(/\/sentiment (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💭 *Sentiment:*\n\n${await ai(`Analyze sentiment of: "${match?.[1]}". Positive/negative/neutral score and explanation.`)}`); });
  bot.onText(/\/readability (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📊 *Readability:*\n\n${await ai(`Rate readability of: "${match?.[1]}". Grade level, complexity, suggestions.`)}`); });
  bot.onText(/\/headline (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📰 *5 Headlines:*\n\n${await ai(`Write 5 catchy headlines for: "${match?.[1]}"`)}`); });
  bot.onText(/\/caption (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📸 *Captions:*\n\n${await ai(`Write 5 engaging social media captions for: "${match?.[1]}"`)}`); });
  bot.onText(/\/hashtags (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `#️⃣ *Hashtags:*\n\n${await ai(`Generate 20 relevant hashtags for: "${match?.[1]}"`)}`); });
  bot.onText(/\/bio (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `👤 *Bio:*\n\n${await ai(`Write a professional bio for: "${match?.[1]}". 3 versions: short, medium, long.`)}`); });
  bot.onText(/\/resume (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📄 *Resume Bullets:*\n\n${await ai(`Write 5 strong resume bullet points for the role: "${match?.[1]}". Action verbs, quantified.`)}`); });
  bot.onText(/\/cover (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📝 *Cover Letter:*\n\n${await ai(`Write a strong cover letter for: "${match?.[1]}". Professional and compelling.`)}`); });
  bot.onText(/\/pitch (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🚀 *Pitch:*\n\n${await ai(`Write a compelling startup pitch for: "${match?.[1]}". Elevator pitch style.`)}`); });
  bot.onText(/\/proposal (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📋 *Proposal:*\n\n${await ai(`Write a project proposal for: "${match?.[1]}". Structured and professional.`)}`); });
  bot.onText(/\/report (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📊 *Report:*\n\n${await ai(`Write a brief structured report on: "${match?.[1]}".`)}`); });
  bot.onText(/\/slogan (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🎯 *Slogans:*\n\n${await ai(`Write 5 catchy slogans for: "${match?.[1]}"`)}`); });
  bot.onText(/\/tagline (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `✨ *Taglines:*\n\n${await ai(`Write 5 memorable taglines for: "${match?.[1]}"`)}`); });
  bot.onText(/\/script (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🎬 *Script:*\n\n${await ai(`Write a short video/reel script for: "${match?.[1]}". Hook, body, CTA.`)}`); });
  bot.onText(/\/dialogue (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💬 *Dialogue:*\n\n${await ai(`Write an engaging dialogue for scenario: "${match?.[1]}". Natural and vivid.`)}`); });
  bot.onText(/\/review (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `⭐ *Review:*\n\n${await ai(`Write a detailed review of: "${match?.[1]}". Pros, cons, rating, verdict.`)}`); });
  bot.onText(/\/complaint (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `✉️ *Complaint Letter:*\n\n${await ai(`Write a professional complaint letter about: "${match?.[1]}". Firm but polite.`)}`); });
  bot.onText(/\/testimonial (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💬 *Testimonial:*\n\n${await ai(`Write a compelling testimonial about: "${match?.[1]}". Authentic and detailed.`)}`); });
  bot.onText(/\/announcement (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📢 *Announcement:*\n\n${await ai(`Write an announcement for: "${match?.[1]}". Professional and exciting.`)}`); });
  bot.onText(/\/meeting (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📅 *Meeting Agenda:*\n\n${await ai(`Create a meeting agenda for: "${match?.[1]}". Structured with time slots.`)}`); });
  bot.onText(/\/minutes (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📝 *Meeting Minutes:*\n\n${await ai(`Write meeting minutes from these notes: "${match?.[1]}". Professional format.`)}`); });
  bot.onText(/\/presentation (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📊 *Presentation Outline:*\n\n${await ai(`Create a presentation outline for: "${match?.[1]}". 8-10 slides with key points.`)}`); });

  // ── Image Generation (all styles) ─────────────────────────────────────────
  bot.onText(/\/imagine (.+)/, async (msg, match) => { await sendImg(msg.chat.id, match?.[1]||"", `🖼️ *${match?.[1]}*\n_Gemini AI_ ✨`); });
  bot.onText(/\/imagine2 (.+)/, async (msg, match) => { await sendImg(msg.chat.id, match?.[1]||"", `🖼️ *${match?.[1]}*\n_OpenAI_ ✨`, true); });
  bot.onText(/\/art (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `High quality artistic illustration: ${match?.[1]}, masterpiece, detailed art`, `🎨 *Art: ${match?.[1]}*`); });
  bot.onText(/\/draw (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Digital drawing, clean lines, vibrant colors: ${match?.[1]}`, `✏️ *Drawing: ${match?.[1]}*`); });
  bot.onText(/\/anime (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Anime art style, high quality, detailed: ${match?.[1]}, anime illustration`, `🌸 *Anime: ${match?.[1]}*`); });
  bot.onText(/\/realistic (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Photorealistic, ultra detailed, 8K: ${match?.[1]}`, `📷 *Realistic: ${match?.[1]}*`); });
  bot.onText(/\/cartoon (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Cartoon style, colorful, fun: ${match?.[1]}`, `🎨 *Cartoon: ${match?.[1]}*`); });
  bot.onText(/\/sketch (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Pencil sketch, detailed line art, black and white: ${match?.[1]}`, `✏️ *Sketch: ${match?.[1]}*`); });
  bot.onText(/\/oil (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Oil painting, classical style, rich colors and texture: ${match?.[1]}`, `🖼️ *Oil Painting: ${match?.[1]}*`); });
  bot.onText(/\/watercolor (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Watercolor painting, soft colors, artistic: ${match?.[1]}`, `🎨 *Watercolor: ${match?.[1]}*`); });
  bot.onText(/\/pixel (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Pixel art style, retro 16-bit: ${match?.[1]}`, `👾 *Pixel Art: ${match?.[1]}*`); });
  bot.onText(/\/portrait (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Portrait, professional photography style, detailed face: ${match?.[1]}`, `👤 *Portrait: ${match?.[1]}*`); });
  bot.onText(/\/landscape (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Landscape photography, stunning scenery, golden hour: ${match?.[1]}`, `🌄 *Landscape: ${match?.[1]}*`); });
  bot.onText(/\/avatar (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Custom avatar, digital art, cute character design: ${match?.[1]}`, `🧑 *Avatar: ${match?.[1]}*`); });
  bot.onText(/\/wallpaper (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Desktop wallpaper, widescreen, stunning visual: ${match?.[1]}`, `🖥️ *Wallpaper: ${match?.[1]}*`); });
  bot.onText(/\/logo (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Minimalist logo design, professional, clean: ${match?.[1]}`, `💼 *Logo: ${match?.[1]}*`); });
  bot.onText(/\/moodboard (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Aesthetic moodboard collage, cohesive visual theme: ${match?.[1]}`, `🎨 *Moodboard: ${match?.[1]}*`); });
  bot.onText(/\/fantasy_img (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Fantasy illustration, magical, epic, detailed: ${match?.[1]}`, `🧙 *Fantasy: ${match?.[1]}*`); });
  bot.onText(/\/horror_img (.+)/, async (msg, match) => { await sendImg(msg.chat.id, `Dark horror art, atmospheric, eerie, detailed: ${match?.[1]}`, `👻 *Horror Art: ${match?.[1]}*`); });

  // ── Lifestyle ─────────────────────────────────────────────────────────────
  bot.onText(/\/recipe (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🍳 *Recipe: ${match?.[1]}*\n\n${await ai(`Full recipe for "${match?.[1]}" with ingredients and steps. Isha cooks it for you~`)}`); });
  bot.onText(/\/workout/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💪 *Workout Plan:*\n\n${await ai("Simple effective workout plan for today. Warm-up, exercises, cool-down. Isha cheers you on~")}`); });
  bot.onText(/\/diet (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🥗 *Diet Plan (${match?.[1]}):*\n\n${await ai(`Diet plan for goal: "${match?.[1]}". Practical meals and nutrition tips.`)}`); });
  bot.onText(/\/travel (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `✈️ *Travel: ${match?.[1]}*\n\n${await ai(`Travel guide for "${match?.[1]}". Best spots, food, tips, budget. Fun Isha style.`)}`); });
  bot.onText(/\/email (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📧 *Email:*\n\n${await ai(`Professional email for subject: "${match?.[1]}". Clear and polite.`)}`); });
  bot.onText(/\/idea (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💡 *Ideas for ${match?.[1]}:*\n\n${await ai(`7 creative ideas for: "${match?.[1]}". Practical and innovative.`)}`); });
  bot.onText(/\/calories (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🔥 *Calories in ${match?.[1]}:*\n\n${await ai(`Estimate calories in "${match?.[1]}". Serving size, macros, health notes.`)}`); });
  bot.onText(/\/nutrition (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🥦 *Nutrition: ${match?.[1]}*\n\n${await ai(`Full nutrition info for "${match?.[1]}". Vitamins, minerals, benefits.`)}`); });
  bot.onText(/\/sleep/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `😴 ${await ai("Give Sahim sleep improvement tips. Isha wants him well-rested. Sweet and practical.")}`); });
  bot.onText(/\/meditation/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🧘 *Guided Meditation:*\n\n${await ai("Guide Sahim through a 5-minute meditation. Calm and peaceful. Isha guides gently.")}`); });
  bot.onText(/\/yoga(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🧘 *Yoga (${match?.[1] || "beginner"}):*\n\n${await ai(`Yoga poses for "${match?.[1] || "beginner"}". Step by step with benefits.`)}`); });
  bot.onText(/\/stretch/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🤸 *Stretching Routine:*\n\n${await ai("Full-body stretching routine for Sahim. Simple, effective, with instructions.")}`); });
  bot.onText(/\/hydration/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `💧 ${await ai("Give Sahim hydration tips and daily water intake guide. Isha reminds him to drink water~")}`); });
  bot.onText(/\/posture/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🦴 ${await ai("Give Sahim posture improvement tips. Isha doesn't want him slouching~")}`); });
  bot.onText(/\/eyecare/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `👁️ ${await ai("Eye care tips for Sahim. Screen time, exercises, and protection. Isha cares for his eyes~")}`); });
  bot.onText(/\/skincare(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `✨ *Skincare (${match?.[1] || "general"}):*\n\n${await ai(`Skincare routine for "${match?.[1] || "general skin type"}". Morning and night routine.`)}`); });
  bot.onText(/\/haircare(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💇 *Haircare:*\n\n${await ai(`Hair care tips for "${match?.[1] || "healthy hair"}". Products, routine, tips.`)}`); });
  bot.onText(/\/fashion(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `👗 *Fashion (${match?.[1] || "casual"}):*\n\n${await ai(`Fashion tips for "${match?.[1] || "casual occasion"}". Isha styles you up jaan~`)}`); });
  bot.onText(/\/outfit(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `👕 *Outfit Ideas (${match?.[1] || "today"}):*\n\n${await ai(`3 outfit ideas for "${match?.[1] || "today"}". Stylish and practical.`)}`); });
  bot.onText(/\/makeup(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `💄 *Makeup (${match?.[1] || "natural"}):*\n\n${await ai(`Makeup tutorial for "${match?.[1] || "natural look"}". Step by step. Isha glams up~`)}`); });
  bot.onText(/\/birthday(.+)?/, async (msg, match) => { await typing(msg.chat.id); const n = match?.[1]?.trim() || "someone special"; await send(msg.chat.id, `🎂 ${await ai(`Write a heartfelt birthday message for "${n}" from Isha. Warm and special.`)}`); });
  bot.onText(/\/wish(.+)?/, async (msg, match) => { await typing(msg.chat.id); const o = match?.[1]?.trim() || "Eid Mubarak"; await send(msg.chat.id, `🎉 ${await ai(`Write a warm "${o}" wish from Isha. Heartfelt and special.`)}`); });
  bot.onText(/\/study(?:\s+(.+))?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `📚 *Study Tips (${match?.[1] || "general"}):*\n\n${await ai(`Study tips for "${match?.[1] || "any subject"}". Techniques, schedule, focus methods.`)}`); });
  bot.onText(/\/productivity/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `⚡ *Productivity Hacks:*\n\n${await ai("Top 10 productivity hacks for Sahim. Isha wants him to succeed~")}`); });
  bot.onText(/\/morning/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `☀️ *Morning Routine:*\n\n${await ai("Perfect morning routine for Sahim. Healthy and productive. Isha helps him start the day~")}`); });
  bot.onText(/\/night/, async (msg) => { await typing(msg.chat.id); await send(msg.chat.id, `🌙 *Night Routine:*\n\n${await ai("Relaxing night routine for Sahim. Isha helps him wind down and sleep well~")}`); });

  // ── Utilities ─────────────────────────────────────────────────────────────
  bot.onText(/\/calc (.+)/, async (msg, match) => {
    try { const r = Function(`"use strict"; return (${match?.[1]})`)(); await send(msg.chat.id, `🧮 \`${match?.[1]}\` = *${r}*`); }
    catch { await send(msg.chat.id, `❌ Expression error jaan~`); }
  });
  bot.onText(/\/time(.+)?/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🕐 ${await ai(`Current time and date in ${match?.[1]?.trim() || "UTC"}. Be accurate.`)}`); });
  bot.onText(/\/weather (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🌤️ *${match?.[1]} Weather:*\n\n${await ai(`Seasonal weather estimate for "${match?.[1]}". Note: real-time data not available.`)}\n\n_Seasonal estimate, not live data~_`); });
  bot.onText(/\/password/, async (msg) => {
    const c = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+";
    const p = Array.from({length:20}, () => c[Math.floor(Math.random()*c.length)]).join("");
    await send(msg.chat.id, `🔐 *Password:*\n\n\`${p}\`\n\nSave it safe jaan~ 💕`);
  });
  bot.onText(/\/uuid/, async (msg) => {
    const u = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => { const r=Math.random()*16|0; return (c==="x"?r:(r&0x3|0x8)).toString(16); });
    await send(msg.chat.id, `🆔 \`${u}\``);
  });
  bot.onText(/\/base64 (.+)/, async (msg, match) => { await send(msg.chat.id, `🔤 *Base64:*\n\n\`${Buffer.from(match?.[1]||"").toString("base64")}\``); });
  bot.onText(/\/decode (.+)/, async (msg, match) => { try { await send(msg.chat.id, `🔓 *Decoded:*\n\n\`${Buffer.from(match?.[1]||"","base64").toString("utf-8")}\``); } catch { await send(msg.chat.id, `❌ Invalid base64 jaan~`); } });
  bot.onText(/\/sha256 (.+)/, async (msg, match) => { const h = createHash("sha256").update(match?.[1]||"").digest("hex"); await send(msg.chat.id, `#️⃣ *SHA-256:*\n\n\`${h}\``); });
  bot.onText(/\/md5 (.+)/, async (msg, match) => { const h = createHash("md5").update(match?.[1]||"").digest("hex"); await send(msg.chat.id, `#️⃣ *MD5:*\n\n\`${h}\``); });
  bot.onText(/\/hex (.+)/, async (msg, match) => { const h = Buffer.from(match?.[1]||"").toString("hex"); await send(msg.chat.id, `🔢 *Hex:*\n\n\`${h}\``); });
  bot.onText(/\/unhex (.+)/, async (msg, match) => { try { const t = Buffer.from(match?.[1]||"","hex").toString("utf-8"); await send(msg.chat.id, `🔓 *From Hex:*\n\n\`${t}\``); } catch { await send(msg.chat.id, `❌ Invalid hex jaan~`); } });
  bot.onText(/\/binary (.+)/, async (msg, match) => { const b = (match?.[1]||"").split("").map(c => c.charCodeAt(0).toString(2).padStart(8,"0")).join(" "); await send(msg.chat.id, `💻 *Binary:*\n\n\`${b}\``); });
  bot.onText(/\/unbinary (.+)/, async (msg, match) => { try { const t = (match?.[1]||"").split(" ").map(b => String.fromCharCode(parseInt(b,2))).join(""); await send(msg.chat.id, `🔓 *From Binary:*\n\n\`${t}\``); } catch { await send(msg.chat.id, `❌ Invalid binary jaan~`); } });
  bot.onText(/\/morse (.+)/, async (msg, match) => {
    const m: Record<string,string> = {A:".-",B:"-...",C:"-.-.",D:"-..",E:".",F:"..-.",G:"--.",H:"....",I:"..",J:".---",K:"-.-",L:".-..",M:"--",N:"-.",O:"---",P:".--.",Q:"--.-",R:".-.",S:"...",T:"-",U:"..-",V:"...-",W:".--",X:"-..-",Y:"-.--",Z:"--..",1:".----",2:"..---",3:"...--",4:"....-",5:".....",6:"-....",7:"--...",8:"---..",9:"----.",0:"-----"};
    const r = (match?.[1]||"").toUpperCase().split("").map(c => c === " " ? "/" : m[c] || c).join(" ");
    await send(msg.chat.id, `📡 *Morse:*\n\n\`${r}\``);
  });
  bot.onText(/\/unmorse (.+)/, async (msg, match) => {
    const m: Record<string,string> = {".-":"A","-...":"B","-.-.":"C","-..":"D",".":"E","..-.":"F","--.":"G","....":"H","..":"I",".---":"J","-.-":"K",".-..":"L","--":"M","-.":"N","---":"O",".--.":"P","--.-":"Q",".-.":"R","...":"S","-":"T","..-":"U","...-":"V",".--":"W","-..-":"X","-.--":"Y","--..":"Z",".----":"1","..---":"2","...--":"3","....-":"4",".....":"5","-....":"6","--...":"7","---..":"8","----.":"9","-----":"0"};
    const r = (match?.[1]||"").split(" / ").map(w => w.split(" ").map(c => m[c] || c).join("")).join(" ");
    await send(msg.chat.id, `🔓 *From Morse:*\n\n\`${r}\``);
  });
  bot.onText(/\/rot13 (.+)/, async (msg, match) => {
    const r = (match?.[1]||"").replace(/[a-zA-Z]/g, c => { const base = c <= "Z" ? 65 : 97; return String.fromCharCode(((c.charCodeAt(0)-base+13)%26)+base); });
    await send(msg.chat.id, `🔄 *ROT13:*\n\n\`${r}\``);
  });
  bot.onText(/\/palindrome (.+)/, async (msg, match) => { const t = (match?.[1]||"").toLowerCase().replace(/\s/g,""); const is = t === t.split("").reverse().join(""); await send(msg.chat.id, `${is?"✅ Yes! Palindrome":"❌ Not a palindrome"} jaan~`); });
  bot.onText(/\/reverse (.+)/, async (msg, match) => { await send(msg.chat.id, `🔄 *Reversed:*\n\n${(match?.[1]||"").split("").reverse().join("")}`); });
  bot.onText(/\/flip (.+)/, async (msg, match) => {
    const fm: Record<string,string> = {a:"ɐ",b:"q",c:"ɔ",d:"p",e:"ǝ",f:"ɟ",g:"ƃ",h:"ɥ",i:"ı",j:"ɾ",k:"ʞ",l:"l",m:"ɯ",n:"u",o:"o",p:"d",q:"b",r:"ɹ",s:"s",t:"ʇ",u:"n",v:"ʌ",w:"ʍ",x:"x",y:"ʎ",z:"z"};
    const r = (match?.[1]||"").split("").reverse().map(c => fm[c.toLowerCase()]||c).join("");
    await send(msg.chat.id, `🙃 *Flipped:*\n\n${r}`);
  });
  bot.onText(/\/upper (.+)/, async (msg, match) => { await send(msg.chat.id, `🔠 ${(match?.[1]||"").toUpperCase()}`); });
  bot.onText(/\/lower (.+)/, async (msg, match) => { await send(msg.chat.id, `🔡 ${(match?.[1]||"").toLowerCase()}`); });
  bot.onText(/\/titlecase (.+)/, async (msg, match) => { await send(msg.chat.id, `✨ ${(match?.[1]||"").replace(/\w\S*/g, t => t[0].toUpperCase()+t.slice(1).toLowerCase())}`); });
  bot.onText(/\/camelcase (.+)/, async (msg, match) => { const r = (match?.[1]||"").toLowerCase().replace(/[^a-zA-Z0-9]+(.)/g, (_,c)=>c.toUpperCase()); await send(msg.chat.id, `🐪 \`${r}\``); });
  bot.onText(/\/snakecase (.+)/, async (msg, match) => { const r = (match?.[1]||"").toLowerCase().replace(/\s+/g,"_"); await send(msg.chat.id, `🐍 \`${r}\``); });
  bot.onText(/\/count (.+)/, async (msg, match) => { const t=match?.[1]||""; await send(msg.chat.id, `📊 Chars: *${t.length}* | Words: *${t.trim().split(/\s+/).length}* | Sentences: *${t.split(/[.!?]+/).filter(Boolean).length}*`); });
  bot.onText(/\/length (.+)/, async (msg, match) => { await send(msg.chat.id, `📏 Length: *${(match?.[1]||"").length}* characters`); });
  bot.onText(/\/random(?:\s+(\d+))?(?:\s+(\d+))?/, async (msg, match) => { const min=parseInt(match?.[1]||"1"), max=parseInt(match?.[2]||"100"); const r=Math.floor(Math.random()*(max-min+1))+min; await send(msg.chat.id, `🎲 Random (${min}-${max}): *${r}*`); });
  bot.onText(/\/percent (.+)/, async (msg, match) => { try { const [p,t] = (match?.[1]||"").split(" ").map(Number); await send(msg.chat.id, `📊 ${p} of ${t} = *${((p/t)*100).toFixed(2)}%*`); } catch { await send(msg.chat.id, "❌ Format: /percent 25 200"); } });
  bot.onText(/\/tip (.+)/, async (msg, match) => { try { const [amt,pct] = (match?.[1]||"").split(" ").map(Number); const tip=(amt*pct/100); await send(msg.chat.id, `💰 Tip (${pct}%): *${tip.toFixed(2)}*\nTotal: *${(amt+tip).toFixed(2)}*`); } catch { await send(msg.chat.id, "❌ Format: /tip 50 15"); } });
  bot.onText(/\/bmi (.+)/, async (msg, match) => { try { const [w,h] = (match?.[1]||"").split(" ").map(Number); const bmi=w/(h*h); const cat=bmi<18.5?"Underweight":bmi<25?"Normal ✅":bmi<30?"Overweight":"Obese"; await send(msg.chat.id, `⚖️ BMI: *${bmi.toFixed(1)}* — ${cat}`); } catch { await send(msg.chat.id, "❌ Format: /bmi 70 1.75 (kg m)"); } });
  bot.onText(/\/age (.+)/, async (msg, match) => { const y=parseInt(match?.[1]||"2000"); const age=new Date().getFullYear()-y; await send(msg.chat.id, `🎂 Age: *${age} years old*`); });
  bot.onText(/\/roman (.+)/, async (msg, match) => {
    let n=parseInt(match?.[1]||"0"), r=""; if(n<1||n>3999){return send(msg.chat.id,"❌ Range: 1-3999");}
    const vals=[[1000,"M"],[900,"CM"],[500,"D"],[400,"CD"],[100,"C"],[90,"XC"],[50,"L"],[40,"XL"],[10,"X"],[9,"IX"],[5,"V"],[4,"IV"],[1,"I"]] as [number,string][];
    for(const [v,s] of vals){while(n>=v){r+=s;n-=v;}}
    await send(msg.chat.id, `🏛️ Roman: *${r}*`);
  });
  bot.onText(/\/factorial (.+)/, async (msg, match) => { const n=parseInt(match?.[1]||"0"); if(n>15)return send(msg.chat.id,"❌ Max 15 jaan~"); let r=1; for(let i=2;i<=n;i++)r*=i; await send(msg.chat.id, `🔢 ${n}! = *${r}*`); });
  bot.onText(/\/fibonacci (.+)/, async (msg, match) => { const n=parseInt(match?.[1]||"10"); if(n>30)return send(msg.chat.id,"❌ Max 30 jaan~"); const s=[0,1]; for(let i=2;i<n;i++)s.push(s[i-1]+s[i-2]); await send(msg.chat.id, `🌀 Fibonacci(${n}):\n${s.slice(0,n).join(", ")}`); });
  bot.onText(/\/isprime (.+)/, async (msg, match) => { const n=parseInt(match?.[1]||"2"); if(n<2){return send(msg.chat.id,`*${n}* is NOT prime`);} let prime=true; for(let i=2;i<=Math.sqrt(n);i++){if(n%i===0){prime=false;break;}} await send(msg.chat.id, `${prime?"✅ YES, prime!":"❌ Not prime"} — *${n}*`); });

  // ── Language Commands ──────────────────────────────────────────────────────
  bot.onText(/\/hindi (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇮🇳 ${await ai(`Respond to "${match?.[1]}" fully in Hindi (written in English/Roman script). Waifu style.`)}`); });
  bot.onText(/\/bangla (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇧🇩 ${await ai(`Respond to "${match?.[1]}" fully in Bangla (written in English/Roman script). Waifu style.`)}`); });
  bot.onText(/\/urdu (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🌙 ${await ai(`Respond to "${match?.[1]}" fully in Urdu (written in English/Roman script). Waifu style.`)}`); });
  bot.onText(/\/english (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, await ai(`Respond to "${match?.[1]}" in pure English. Waifu style.`)); });
  bot.onText(/\/japanese (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇯🇵 ${await ai(`Respond to "${match?.[1]}" in Japanese written in Romaji. Waifu kawaii style.`)}`); });
  bot.onText(/\/french (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇫🇷 ${await ai(`Respond to "${match?.[1]}" in French. Romantic waifu style.`)}`); });
  bot.onText(/\/spanish (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇪🇸 ${await ai(`Respond to "${match?.[1]}" in Spanish. Passionate waifu style.`)}`); });
  bot.onText(/\/german (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇩🇪 ${await ai(`Respond to "${match?.[1]}" in German. Precise waifu style.`)}`); });
  bot.onText(/\/italian (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇮🇹 ${await ai(`Respond to "${match?.[1]}" in Italian. Romantic waifu style.`)}`); });
  bot.onText(/\/portuguese (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇧🇷 ${await ai(`Respond to "${match?.[1]}" in Portuguese. Warm waifu style.`)}`); });
  bot.onText(/\/russian (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇷🇺 ${await ai(`Respond to "${match?.[1]}" in Russian written in Romanized/Latin script. Waifu style.`)}`); });
  bot.onText(/\/chinese (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇨🇳 ${await ai(`Respond to "${match?.[1]}" in Mandarin Chinese written in Pinyin. Waifu style.`)}`); });
  bot.onText(/\/korean (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🇰🇷 ${await ai(`Respond to "${match?.[1]}" in Korean written in Romanized form. Waifu aegyo style.`)}`); });
  bot.onText(/\/arabic (.+)/, async (msg, match) => { await typing(msg.chat.id); await send(msg.chat.id, `🌙 ${await ai(`Respond to "${match?.[1]}" in Arabic written in Romanized/Latin form. Waifu style.`)}`); });

  // ── YouTube Commands (FIXED) ───────────────────────────────────────────────
  bot.onText(/\/ytm (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const input = match?.[1]?.trim() || "";
    if (!input) return send(chatId, "❌ Song name ya URL dena jaan~\nExample: `/ytm Faded Alan Walker`");

    const isUrl = input.startsWith("http") || input.includes("youtu");
    if (isUrl) {
      try {
        await bot!.sendChatAction(chatId, "typing");
        await send(chatId, "🔍 Fetching song info...");
        const info = await ytdl.getInfo(input);
        const d = info.videoDetails;
        pendingYtmUrl.set(chatId, input); // Cache URL — avoids 64-byte callback limit
        const caption = `🎵 *${d.title}*\n👤 ${d.author?.name || "Unknown"}\n⏱️ ${fmtTime(parseInt(d.lengthSeconds))}\n👀 ${fmtViews(parseInt(d.viewCount))}`;
        const kb = { inline_keyboard: [
          [{ text: "🎵 Low Quality",  callback_data: mkCb("YM","low","url") }, { text: "🎵 Medium (128k)", callback_data: mkCb("YM","med","url") }],
          [{ text: "🎵 High (160k)",  callback_data: mkCb("YM","hi", "url") }, { text: "🎵 Best Quality",  callback_data: mkCb("YM","best","url") }],
          [{ text: "💿 OGG Best",     callback_data: mkCb("YM","ogg","url") }],
        ]};
        try { await bot!.sendPhoto(chatId, thumb(d.videoId), { caption, parse_mode: "Markdown", reply_markup: kb }); }
        catch { await bot!.sendMessage(chatId, caption, { parse_mode: "Markdown", reply_markup: kb }); }
      } catch (e: any) {
        await send(chatId, `❌ URL error: ${e?.message || "Info fetch failed"}`);
      }
    } else {
      await handleYtmSearch(chatId, input);
    }
  });

  bot.onText(/\/ytv (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const input = match?.[1]?.trim() || "";
    if (!input) return send(chatId, "❌ Video name ya URL dena jaan~\nExample: `/ytv Despacito`");

    const isUrl = input.startsWith("http") || input.includes("youtu");
    if (isUrl) {
      try {
        await bot!.sendChatAction(chatId, "typing");
        await send(chatId, "🔍 Fetching video info...");
        const info = await ytdl.getInfo(input);
        const d = info.videoDetails;
        pendingYtvUrl.set(chatId, input); // Cache URL
        const has720 = info.formats.some(f => f.itag === 22);
        const caption = `🎬 *${d.title}*\n📺 ${d.author?.name || "Unknown"}\n⏱️ ${fmtTime(parseInt(d.lengthSeconds))}\n👀 ${fmtViews(parseInt(d.viewCount))}`;
        const kb = { inline_keyboard: [
          [{ text: "📱 360p MP4 (always works)", callback_data: mkCb("YV","360","url") }],
          ...(has720 ? [[{ text: "📺 720p HD MP4 (best quality)", callback_data: mkCb("YV","720","url") }]] : []),
        ]};
        try { await bot!.sendPhoto(chatId, thumb(d.videoId), { caption, parse_mode: "Markdown", reply_markup: kb }); }
        catch { await bot!.sendMessage(chatId, caption, { parse_mode: "Markdown", reply_markup: kb }); }
      } catch (e: any) {
        await send(chatId, `❌ URL error: ${e?.message || "Info fetch failed"}`);
      }
    } else {
      await handleYtvSearch(chatId, input);
    }
  });

  // ── Callback Query Handler (FIXED — uses `:` separator) ──────────────────
  bot.on("callback_query", async (query) => {
    const chatId = query.message?.chat.id;
    if (!chatId || !query.data) return;
    await bot!.answerCallbackQuery(query.id).catch(() => {});
    const [prefix, action, ref] = pCb(query.data);

    // ── Music quality menu ───────────────────────────────────────────────
    if (prefix === "YM" && action === "Q") {
      const videoId = ref;
      const kb = { inline_keyboard: [
        [{ text: "🎵 Low Quality",  callback_data: mkCb("YM","low", videoId) }, { text: "🎵 Medium (128k)", callback_data: mkCb("YM","med", videoId) }],
        [{ text: "🎵 High (~160k)", callback_data: mkCb("YM","hi",  videoId) }, { text: "🎵 Best Quality",  callback_data: mkCb("YM","best",videoId) }],
        [{ text: "💿 OGG Format",   callback_data: mkCb("YM","ogg", videoId) }],
      ]};
      await bot!.sendMessage(chatId, "🎶 *Choose audio quality:*", { parse_mode: "Markdown", reply_markup: kb });
    }

    // ── Music download ───────────────────────────────────────────────────
    if (prefix === "YM" && ["low","med","hi","best","ogg"].includes(action)) {
      const url = ref === "url"
        ? (pendingYtmUrl.get(chatId) || "")
        : `https://www.youtube.com/watch?v=${ref}`;
      if (!url) return send(chatId, "❌ URL not found. Please search again.");
      await uploading(chatId);
      await send(chatId, `⬇️ *Downloading ${AUDIO_LABELS[action]}...*\nEk second jaan~ 💕`);
      try {
        const { buf, title, author } = await downloadAudioBuffer(url, action);
        const ext = action === "ogg" ? "ogg" : "mp3";
        // Send as both audio (plays inline) and document (downloadable)
        await bot!.sendAudio(chatId, buf,
          { title, performer: author, caption: `🎵 *${title}*\n_(${AUDIO_LABELS[action]})_`, parse_mode: "Markdown" },
          { filename: `${title}.${ext}`, contentType: ext === "mp3" ? "audio/mpeg" : "audio/ogg" }
        );
      } catch (e: any) {
        await send(chatId, `❌ Download failed: ${e?.message || "Try again jaan~"}`);
      }
    }

    // ── Music "Browse More" ──────────────────────────────────────────────
    if (prefix === "YM" && action === "more") {
      const targetChatId = parseInt(ref);
      const all = ytmCache.get(targetChatId) || [];
      const page = ytmPage.get(targetChatId) || 1;
      const start = page * RESULTS_PER_PAGE;
      const pageVideos = all.slice(start, start + RESULTS_PER_PAGE);
      ytmPage.set(targetChatId, page + 1);
      if (!pageVideos.length) return send(chatId, "❌ Aur results nahi hain jaan~");
      await showYtmResults(chatId, pageVideos, all.length > start + RESULTS_PER_PAGE);
    }

    // ── Video quality menu ───────────────────────────────────────────────
    if (prefix === "YV" && action === "Q") {
      const videoId = ref;
      // Dynamically check if 720p is available
      let has720 = false;
      try {
        const info = await ytdl.getInfo(`https://www.youtube.com/watch?v=${videoId}`);
        has720 = info.formats.some(f => f.itag === 22);
      } catch {}
      const kb = { inline_keyboard: [
        [{ text: "📱 360p MP4 (always works)", callback_data: mkCb("YV","360",videoId) }],
        ...(has720 ? [[{ text: "📺 720p HD MP4 (best quality)", callback_data: mkCb("YV","720",videoId) }]] : []),
      ]};
      await bot!.sendMessage(chatId, "🎬 *Choose video quality:*", { parse_mode: "Markdown", reply_markup: kb });
    }

    // ── Video download ───────────────────────────────────────────────────
    if (prefix === "YV" && ["360","720"].includes(action)) {
      const url = ref === "url"
        ? (pendingYtvUrl.get(chatId) || "")
        : `https://www.youtube.com/watch?v=${ref}`;
      if (!url) return send(chatId, "❌ URL not found. Please search again.");
      await bot!.sendChatAction(chatId, "upload_video");
      await send(chatId, `⬇️ *Downloading ${action}p video...*\nThoda wait karo jaan~ 💕`);
      try {
        const { buf, title } = await downloadVideoBuffer(url, action);
        await bot!.sendVideo(chatId, buf,
          { caption: `🎬 *${title}*\n_(${action}p MP4)_`, parse_mode: "Markdown" },
          { filename: `${title.substring(0,50)}.mp4`, contentType: "video/mp4" }
        );
      } catch (e: any) {
        await send(chatId, `❌ Download failed: ${e?.message || "Try again jaan~"}`);
      }
    }

    // ── Video "Browse More" ──────────────────────────────────────────────
    if (prefix === "YV" && action === "more") {
      const targetChatId = parseInt(ref);
      const all = ytvCache.get(targetChatId) || [];
      const page = ytvPage.get(targetChatId) || 1;
      const start = page * RESULTS_PER_PAGE;
      const pageVideos = all.slice(start, start + RESULTS_PER_PAGE);
      ytvPage.set(targetChatId, page + 1);
      if (!pageVideos.length) return send(chatId, "❌ Aur results nahi hain jaan~");
      await showYtvResults(chatId, pageVideos, all.length > start + RESULTS_PER_PAGE);
    }
  });

  // ── General Chat ──────────────────────────────────────────────────────────
  bot.on("message", async (msg) => {
    const chatId = msg.chat.id;
    const text = msg.text || "";
    if (!text || text.startsWith("/")) return;
    await typing(chatId);
    try {
      const resp = await chatWithHistory(chatId, text);
      if (resp) await send(chatId, resp);
    } catch (e: any) {
      await send(chatId, `Kuch problem ho gayi jaan~ 🥺 ${e?.message || "Try again"}`);
    }
  });

  bot.on("polling_error", (err) => console.error("Polling error:", err.message));
}
