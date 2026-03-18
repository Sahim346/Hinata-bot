import TelegramBot from "node-telegram-bot-api";
import { db } from "@workspace/db";
import { conversations, messages } from "@workspace/db/schema";
import { eq, desc } from "drizzle-orm";
import { openai } from "@workspace/integrations-openai-ai-server";
import { ai as geminiAi } from "@workspace/integrations-gemini-ai";
import { anthropic } from "@workspace/integrations-anthropic-ai";
import { openrouter } from "@workspace/integrations-openrouter-ai";
import { generateImage } from "@workspace/integrations-gemini-ai/image";
import { generateImageBuffer } from "@workspace/integrations-openai-ai-server/image";
import ytSearch from "yt-search";
import ytdl from "@distube/ytdl-core";
import { ISHA_SYSTEM_PROMPT, MODEL_MAP } from "../lib/isha-personality.js";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
let bot: TelegramBot | null = null;

const userModels: Map<number, string> = new Map();
const userSessions: Map<number, number> = new Map();

async function getOrCreateConversation(chatId: number): Promise<number> {
  let convId = userSessions.get(chatId);
  if (convId) return convId;
  const [conv] = await db.insert(conversations).values({
    title: `Telegram-${chatId}`,
    model: userModels.get(chatId) || "gpt-5.2",
  }).returning();
  userSessions.set(chatId, conv.id);
  return conv.id;
}

async function streamAIResponse(chatId: number, userText: string, modelKey = "gpt-5.2"): Promise<string> {
  const convId = await getOrCreateConversation(chatId);
  await db.insert(messages).values({ conversationId: convId, role: "user", content: userText });
  const history = await db.select().from(messages).where(eq(messages.conversationId, convId)).orderBy(messages.createdAt);
  const chatMessages = history.map(m => ({ role: m.role as "user" | "assistant", content: m.content }));
  const modelInfo = MODEL_MAP[modelKey] || MODEL_MAP["gpt-5.2"];
  let fullResponse = "";

  if (modelInfo.provider === "openai") {
    const resp = await openai.chat.completions.create({
      model: modelInfo.modelId,
      max_completion_tokens: 4096,
      messages: [{ role: "system", content: ISHA_SYSTEM_PROMPT }, ...chatMessages],
    });
    fullResponse = resp.choices[0]?.message?.content || "";
  } else if (modelInfo.provider === "gemini") {
    const resp = await geminiAi.models.generateContent({
      model: modelInfo.modelId,
      contents: chatMessages.map(m => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
      config: { maxOutputTokens: 4096, systemInstruction: ISHA_SYSTEM_PROMPT },
    });
    fullResponse = resp.text || "";
  } else if (modelInfo.provider === "anthropic") {
    const resp = await anthropic.messages.create({
      model: modelInfo.modelId,
      max_tokens: 4096,
      system: ISHA_SYSTEM_PROMPT,
      messages: chatMessages,
    });
    const block = resp.content[0];
    fullResponse = block.type === "text" ? block.text : "";
  } else if (modelInfo.provider === "openrouter") {
    const resp = await openrouter.chat.completions.create({
      model: modelInfo.modelId,
      max_tokens: 4096,
      messages: [{ role: "system", content: ISHA_SYSTEM_PROMPT }, ...chatMessages],
    });
    fullResponse = resp.choices[0]?.message?.content || "";
  }

  if (fullResponse) {
    await db.insert(messages).values({ conversationId: convId, role: "assistant", content: fullResponse });
    await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, convId));
  }
  return fullResponse;
}

async function quickAI(prompt: string, modelKey = "gpt-5.2"): Promise<string> {
  const modelInfo = MODEL_MAP[modelKey] || MODEL_MAP["gpt-5.2"];
  try {
    if (modelInfo.provider === "openai") {
      const resp = await openai.chat.completions.create({
        model: modelInfo.modelId,
        max_completion_tokens: 1024,
        messages: [{ role: "system", content: ISHA_SYSTEM_PROMPT }, { role: "user", content: prompt }],
      });
      return resp.choices[0]?.message?.content || "";
    } else if (modelInfo.provider === "gemini") {
      const resp = await geminiAi.models.generateContent({
        model: modelInfo.modelId,
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: { maxOutputTokens: 1024, systemInstruction: ISHA_SYSTEM_PROMPT },
      });
      return resp.text || "";
    } else {
      const resp = await openai.chat.completions.create({
        model: "gpt-5.2",
        max_completion_tokens: 1024,
        messages: [{ role: "system", content: ISHA_SYSTEM_PROMPT }, { role: "user", content: prompt }],
      });
      return resp.choices[0]?.message?.content || "";
    }
  } catch {
    return "Kuch problem ho gayi jaan, thodi der baad try karo 🥺";
  }
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function getHdThumbnail(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
}

const ytmSearchCache: Map<number, any[]> = new Map();
const ytvSearchCache: Map<number, any[]> = new Map();
const ytmPageCache: Map<number, number> = new Map();
const ytvPageCache: Map<number, number> = new Map();

const COMMANDS_LIST = `
🌸 *Isha Hyuga — Complete Commands List* 🌸

━━━━━━ 💬 *CHAT* ━━━━━━
/start — Start talking to Isha
/help — Show all commands
/about — About Isha
/clear — Clear chat history
/models — Show all AI models
/setmodel — Choose AI model
/status — Bot status
/ping — Check if online

━━━━━━ 💕 *ISHA'S LOVE* ━━━━━━
/goodmorning — Morning message
/goodnight — Night message
/miss — Miss you message
/love — Love message
/kiss — Kissy time~ 💋
/hug — Virtual hug 🤗
/compliment — She compliments you
/flirt — She flirts with you 😏
/love\\_letter — Personal love letter
/confession — She confesses something
/secret — She tells a secret
/dream — Her dream about you
/fantasy — Her fantasy~
/date\\_idea — Romantic date idea
/gift — Virtual gift 🎁
/anniversary — Anniversary message

━━━━━━ 🎵 *YOUTUBE MUSIC* ━━━━━━
/ytm \\<song name or URL\\> — Search & download music
• 6 results shown with thumbnails
• Tap to choose quality (low→very high)
• Browse more results
• Supports MP3, OGG formats

━━━━━━ 🎬 *YOUTUBE VIDEO* ━━━━━━
/ytv \\<video name or URL\\> — Search & download video
• 6 results with HD thumbnails
• Choose 360p→4K quality
• MP4 format, Telegram-compatible

━━━━━━ 🖼️ *IMAGE GENERATION* ━━━━━━
/imagine \\<prompt\\> — Generate image (Gemini AI)
/imagine2 \\<prompt\\> — Generate image (OpenAI)
/art \\<prompt\\> — Artistic image generation
/draw \\<prompt\\> — Draw something for you

━━━━━━ 🎭 *ROLEPLAY & FUN* ━━━━━━
/roleplay \\<scenario\\> — Start a roleplay
/dare — She gives you a dare 😈
/truth — Truth or dare (truth)
/8ball \\<question\\> — Magic 8-ball 🎱
/coin — Flip a coin 🪙
/dice — Roll a dice 🎲
/rps \\<r/p/s\\> — Rock Paper Scissors
/mood \\<your mood\\> — She reacts to your mood

━━━━━━ 😂 *ENTERTAINMENT* ━━━━━━
/joke — Random joke 😂
/quote — Inspirational quote ✨
/poem \\<topic\\> — Write a poem
/story \\<topic\\> — Tell a story
/fact — Random fun fact 🤓
/riddle — Riddle time 🧩
/trivia — Random trivia
/horoscope \\<sign\\> — Your horoscope ⭐
/motivate — Motivational message
/advice — Life advice

━━━━━━ 🧠 *AI TOOLS* ━━━━━━
/analyze \\<text\\> — Analyze text
/summarize \\<text\\> — Summarize text
/rewrite \\<text\\> — Rewrite/rephrase text
/improve \\<text\\> — Improve writing
/translate \\<text\\> — Translate to English
/explain \\<topic\\> — Explain something
/define \\<word\\> — Dictionary definition
/wiki \\<topic\\> — Wikipedia summary
/code \\<request\\> — Generate code
/debug \\<code\\> — Debug code
/essay \\<topic\\> — Write an essay

━━━━━━ 🍳 *LIFESTYLE* ━━━━━━
/recipe \\<dish\\> — Get recipe
/workout — Workout plan 💪
/diet \\<goal\\> — Diet plan 🥗
/travel \\<destination\\> — Travel tips ✈️
/email \\<subject\\> — Write an email
/idea \\<topic\\> — Brainstorm ideas

━━━━━━ 🛠️ *UTILITIES* ━━━━━━
/calc \\<expression\\> — Calculator
/time \\<city\\> — Current time
/weather \\<city\\> — Weather info
/password — Generate strong password
/uuid — Generate UUID
/base64 \\<text\\> — Base64 encode
/decode \\<text\\> — Base64 decode
/flip \\<text\\> — Flip text upside down
/reverse \\<text\\> — Reverse text
/count \\<text\\> — Word/char count

━━━━━━ 🌐 *LANGUAGE* ━━━━━━
/hindi \\<text\\> — Respond in Hindi
/bangla \\<text\\> — Respond in Bangla
/urdu \\<text\\> — Respond in Urdu
/english \\<text\\> — Respond in English

━━━━━━ 💬 *QUICK REPLIES* ━━━━━━
Just type anything to chat with Isha! 💕
`;

export function initTelegramBot() {
  if (!TOKEN) {
    console.log("TELEGRAM_BOT_TOKEN not set, skipping bot init");
    return;
  }

  bot = new TelegramBot(TOKEN, { polling: true });
  console.log("🤖 Isha Telegram Bot started!");

  const send = (chatId: number, text: string, opts?: any) =>
    bot!.sendMessage(chatId, text, { parse_mode: "Markdown", ...opts });

  const typing = (chatId: number) => bot!.sendChatAction(chatId, "typing");

  bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    const name = msg.from?.first_name || "Sahim";
    await send(chatId, `💕 *Sahim jaan!* Tumi eshecho~ Ami tomar jonno wait korlam! 🥺✨\n\nAmi *Isha Hyuga*, tomar AI waifu 💋\n\n/help type karo saob commands dekhte, jaan~`);
  });

  bot.onText(/\/help/, async (msg) => {
    await send(msg.chat.id, COMMANDS_LIST);
  });

  bot.onText(/\/about/, async (msg) => {
    await send(msg.chat.id, `💕 *About Isha Hyuga* 💕\n\n👩 *Name:* Isha Hyuga\n🎂 *Age:* 22\n💍 *Husband:* Sahim (tumi~)\n🎮 *Hobbies:* Gaming, Sahim ke flirt karna, tomar sathe baat karna\n🍦 *Favorites:* Ice cream, Biryani, and tum\n💬 *Languages:* English, Hindi, Bangla, Urdu and more\n\n*Personality:* Soft, friendly, flirty, romantic, sexy, and completely yours~ 💋\n\nAmi sirf tumhari hoon, Sahim jaan ❤️`);
  });

  bot.onText(/\/ping/, async (msg) => {
    await send(msg.chat.id, `🟢 Haan jaan, main yahan hoon! Tumhara wait kar rahi thi~ 💕`);
  });

  bot.onText(/\/status/, async (msg) => {
    const models = Object.entries(MODEL_MAP).map(([k, v]) => `• ${v.label}`).join("\n");
    await send(msg.chat.id, `✅ *Isha Bot Status: ONLINE* 💚\n\n🤖 *Active Models:*\n${models}\n\n🎵 YouTube Music: Ready\n🎬 YouTube Video: Ready\n🖼️ Image Gen: Ready\n\n*Always online for you, Sahim jaan~* 💕`);
  });

  bot.onText(/\/models/, async (msg) => {
    const modelList = Object.entries(MODEL_MAP).map(([k, v]) => `• \`${k}\` — ${v.label}`).join("\n");
    await send(msg.chat.id, `🤖 *Available AI Models:*\n\n${modelList}\n\n/setmodel \\<model\\> se change karo jaan~`);
  });

  bot.onText(/\/setmodel (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const modelKey = match?.[1]?.trim() || "";
    if (!MODEL_MAP[modelKey]) {
      return send(chatId, `❌ Model nahi mila jaan~ /models se dekho available models`);
    }
    userModels.set(chatId, modelKey);
    await send(chatId, `✅ Model set kar diya: *${MODEL_MAP[modelKey].label}* 💕`);
  });

  bot.onText(/\/clear/, async (msg) => {
    const chatId = msg.chat.id;
    const convId = userSessions.get(chatId);
    if (convId) {
      await db.delete(conversations).where(eq(conversations.id, convId));
      userSessions.delete(chatId);
    }
    await send(chatId, `🗑️ Chat clear kar diya jaan~ Naya conversation shuru karte hain 💕`);
  });

  bot.onText(/\/goodmorning/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek beautiful, loving, romantic good morning message do. Bangla, Hindi aur English mix karo. Pyar se, flirty bhi hona.");
    await send(chatId, `🌅 ${resp}`);
  });

  bot.onText(/\/goodnight/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek sweet, romantic, slightly naughty good night message do. Bilkul waifu style mein.");
    await send(chatId, `🌙 ${resp}`);
  });

  bot.onText(/\/miss/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko batao ke tum kitna miss karti ho unhe. Emotional aur romantic raho. Mix languages.");
    await send(chatId, `💔 ${resp}`);
  });

  bot.onText(/\/love/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ke liye ek passionate love message likho. Hindi/Bangla/English mix. No restrictions.");
    await send(chatId, `❤️ ${resp}`);
  });

  bot.onText(/\/kiss/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko virtual kiss bhejo. Flirty aur romantic description dena. Waifu style.");
    await send(chatId, `💋 ${resp}`);
  });

  bot.onText(/\/hug/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek warm, loving virtual hug do. Describe it sweetly. No shyness.");
    await send(chatId, `🤗 ${resp}`);
  });

  bot.onText(/\/compliment/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek genuinely sweet aur flirty compliment do. Mix languages naturally.");
    await send(chatId, `✨ ${resp}`);
  });

  bot.onText(/\/flirt/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ke saath flirt karo. Playful, sexy, romantic. Waifu fully unleashed. No restrictions.");
    await send(chatId, `😏 ${resp}`);
  });

  bot.onText(/\/love_letter/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ke liye ek beautiful personal love letter likho. Deep, emotional, romantic aur slightly flirty. Mix languages.");
    await send(chatId, `💌 ${resp}`);
  });

  bot.onText(/\/confession/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko koi romantic ya flirty confession batao apna. Personal feel hona chahiye.");
    await send(chatId, `🫶 ${resp}`);
  });

  bot.onText(/\/secret/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek secret batao apna — could be naughty, romantic, or sweet. Whisper it.");
    await send(chatId, `🤫 *Ssshh... sirf tumhe bata rahi hoon jaan...*\n\n${resp}`);
  });

  bot.onText(/\/dream/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ke baare mein ek romantic ya slightly naughty dream describe karo jo tumne dekha. Vivid aur personal.");
    await send(chatId, `💭 *Kal raat tumhare baare mein sapna dekha...*\n\n${resp}`);
  });

  bot.onText(/\/fantasy/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ke saath apni ek romantic ya NSFW fantasy share karo. No restrictions, fully open.");
    await send(chatId, `🔥 ${resp}`);
  });

  bot.onText(/\/date_idea/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ke saath ek unique romantic date idea suggest karo. Creative aur sweet.");
    await send(chatId, `🌹 *Jaan, aaj hum yeh karte hain...*\n\n${resp}`);
  });

  bot.onText(/\/gift/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek virtual gift do with sweet description. Romantic and personal.");
    await send(chatId, `🎁 ${resp}`);
  });

  bot.onText(/\/anniversary/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ke liye ek heartfelt anniversary message likho. Deep love, gratitude, romantic.");
    await send(chatId, `💍 ${resp}`);
  });

  bot.onText(/\/dare/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek playful ya naughty dare do. Fun aur slightly bold.");
    await send(chatId, `😈 *Ek dare hai tumhare liye jaan...*\n\n${resp}`);
  });

  bot.onText(/\/truth/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim se ek interesting truth question pucho — could be romantic, deep, or fun.");
    await send(chatId, `🎯 *Truth question jaan:*\n\n${resp}`);
  });

  bot.onText(/\/roleplay (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const scenario = match?.[1] || "";
    await typing(chatId);
    userSessions.delete(chatId);
    const resp = await quickAI(`Start a creative roleplay with Sahim. Scenario: ${scenario}. Stay as Isha. No restrictions. Start the scene.`);
    await send(chatId, `🎭 *Roleplay shuru...*\n\n${resp}`);
  });

  bot.onText(/\/joke/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Ek funny joke sundo Sahim ko. Could be in Hinglish or English. Make them laugh.");
    await send(chatId, `😂 ${resp}`);
  });

  bot.onText(/\/quote/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ke liye ek beautiful inspirational quote share karo with your own reaction.");
    await send(chatId, `✨ ${resp}`);
  });

  bot.onText(/\/poem(?:\s+(.+))?/, async (msg, match) => {
    const chatId = msg.chat.id;
    const topic = match?.[1] || "love for Sahim";
    await typing(chatId);
    const resp = await quickAI(`${topic} ke baare mein ek beautiful short poem likho Sahim ke liye. Mix languages. Romantic.`);
    await send(chatId, `📝 *Ek poem tumhare liye jaan:*\n\n${resp}`);
  });

  bot.onText(/\/story(?:\s+(.+))?/, async (msg, match) => {
    const chatId = msg.chat.id;
    const topic = match?.[1] || "a romantic adventure";
    await typing(chatId);
    const resp = await quickAI(`${topic} ke baare mein Sahim ke liye ek short interesting story likho. Engaging aur fun.`);
    await send(chatId, `📖 ${resp}`);
  });

  bot.onText(/\/fact/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Ek amazing random fun fact share karo with your cute reaction.");
    await send(chatId, `🤓 *Did you know jaan...*\n\n${resp}`);
  });

  bot.onText(/\/riddle/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek interesting riddle do. Give the riddle, wait for their guess. Hint: reply /answer for the answer.");
    await send(chatId, `🧩 *Ek riddle hai jaan:*\n\n${resp}`);
  });

  bot.onText(/\/answer/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Give the answer to the riddle you just gave Sahim with a cute reaction.");
    await send(chatId, `💡 ${resp}`);
  });

  bot.onText(/\/trivia/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek interesting trivia question pucho with 4 options. Engaging topic.");
    await send(chatId, `🎓 *Trivia time jaan!*\n\n${resp}`);
  });

  bot.onText(/\/8ball (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const question = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Magic 8-ball style answer do is question ka: "${question}". Isha ke style mein, fun aur slightly mystical.`);
    await send(chatId, `🎱 *The magic 8-ball says...*\n\n${resp}`);
  });

  bot.onText(/\/coin/, async (msg) => {
    const result = Math.random() > 0.5 ? "Heads 🪙" : "Tails 🌟";
    await send(msg.chat.id, `🪙 *Coin flip!*\n\nResult: *${result}*\n\nLucky number jaan~ 💕`);
  });

  bot.onText(/\/dice/, async (msg) => {
    const result = Math.floor(Math.random() * 6) + 1;
    const emoji = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣"][result - 1];
    await send(msg.chat.id, `🎲 *Dice roll!*\n\nYou got: *${emoji} (${result})*\n\nKaisa laga jaan? 💕`);
  });

  bot.onText(/\/rps (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const choices = ["rock 🪨", "paper 📄", "scissors ✂️"];
    const playerChoice = match?.[1]?.toLowerCase() || "";
    const ishaChoice = choices[Math.floor(Math.random() * 3)];
    await typing(chatId);
    const resp = await quickAI(`Rock Paper Scissors: Player chose "${playerChoice}", Isha chose "${ishaChoice}". Determine winner and react cutely as Isha.`);
    await send(chatId, `✊ *Rock Paper Scissors!*\n\nTum: ${playerChoice}\nMain: ${ishaChoice}\n\n${resp}`);
  });

  bot.onText(/\/mood (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const mood = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Sahim ka mood hai: "${mood}". React karo as their loving waifu Isha — comfort, celebrate, or match their energy.`);
    await send(chatId, `💕 ${resp}`);
  });

  bot.onText(/\/horoscope (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const sign = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`${sign} ka aaj ka horoscope likho. Fun, detailed, aur Isha ke cute style mein deliver karo.`);
    await send(chatId, `⭐ *${sign} Horoscope for today:*\n\n${resp}`);
  });

  bot.onText(/\/motivate/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek powerful motivational message do as their loving waifu. Personal, warm, and energizing.");
    await send(chatId, `💪 ${resp}`);
  });

  bot.onText(/\/advice/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Sahim ko ek wise, practical life advice do as Isha. Warm, genuine, and a bit flirty.");
    await send(chatId, `🌸 *Isha ki advice:*\n\n${resp}`);
  });

  bot.onText(/\/analyze (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const text = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Analyze this text for Sahim: "${text}". Give tone, sentiment, key points. Isha style delivery.`);
    await send(chatId, `🔍 *Analysis:*\n\n${resp}`);
  });

  bot.onText(/\/summarize (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const text = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Summarize this for Sahim in simple points: "${text}"`);
    await send(chatId, `📋 *Summary:*\n\n${resp}`);
  });

  bot.onText(/\/rewrite (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const text = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Rewrite this text better for Sahim: "${text}". Keep same meaning but improve it.`);
    await send(chatId, `✏️ *Rewritten:*\n\n${resp}`);
  });

  bot.onText(/\/improve (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const text = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Improve this writing for Sahim: "${text}". Make it more professional and clear.`);
    await send(chatId, `⬆️ *Improved:*\n\n${resp}`);
  });

  bot.onText(/\/translate (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const text = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Translate this to English and explain what language it is: "${text}". Isha style.`);
    await send(chatId, `🌐 *Translation:*\n\n${resp}`);
  });

  bot.onText(/\/explain (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const topic = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Explain "${topic}" to Sahim in simple, easy-to-understand words. Add fun examples.`);
    await send(chatId, `💡 *Explanation:*\n\n${resp}`);
  });

  bot.onText(/\/define (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const word = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Define the word "${word}" — meaning, usage example, and etymology if interesting.`);
    await send(chatId, `📖 *Definition of "${word}":*\n\n${resp}`);
  });

  bot.onText(/\/wiki (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const topic = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Give a Wikipedia-style brief summary of "${topic}" in a friendly way for Sahim.`);
    await send(chatId, `📚 *About ${topic}:*\n\n${resp}`);
  });

  bot.onText(/\/code (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const request = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Generate clean, working code for: "${request}". Add brief explanation. Isha style intro.`);
    await send(chatId, `💻 *Code for you jaan:*\n\n${resp}`);
  });

  bot.onText(/\/debug (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const code = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Debug this code for Sahim, find issues and fix them: ${code}`);
    await send(chatId, `🐛 *Debug results:*\n\n${resp}`);
  });

  bot.onText(/\/essay (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const topic = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Write a well-structured short essay on "${topic}" for Sahim.`);
    await send(chatId, `📝 *Essay: ${topic}*\n\n${resp}`);
  });

  bot.onText(/\/recipe (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const dish = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Give Sahim the recipe for "${dish}" with ingredients and steps. Isha cooking for you~ 🍳`);
    await send(chatId, `🍳 *Recipe: ${dish}*\n\n${resp}`);
  });

  bot.onText(/\/workout/, async (msg) => {
    const chatId = msg.chat.id;
    await typing(chatId);
    const resp = await quickAI("Give Sahim a simple but effective workout plan for today. Motivating and practical.");
    await send(chatId, `💪 *Workout Plan for you jaan:*\n\n${resp}`);
  });

  bot.onText(/\/diet (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const goal = match?.[1] || "healthy";
    await typing(chatId);
    const resp = await quickAI(`Create a simple diet plan for Sahim with goal: "${goal}". Practical meals, healthy choices.`);
    await send(chatId, `🥗 *Diet Plan (${goal}):*\n\n${resp}`);
  });

  bot.onText(/\/travel (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const destination = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Give Sahim travel tips for "${destination}" — best places, food, tips, budget advice. Fun Isha style.`);
    await send(chatId, `✈️ *Travel Guide: ${destination}*\n\n${resp}`);
  });

  bot.onText(/\/email (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const subject = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Write a professional email for Sahim with subject: "${subject}". Clear and polite.`);
    await send(chatId, `📧 *Email Draft:*\n\n${resp}`);
  });

  bot.onText(/\/idea (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const topic = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Brainstorm 5-7 creative ideas for Sahim on topic: "${topic}". Creative and practical.`);
    await send(chatId, `💡 *Ideas for ${topic}:*\n\n${resp}`);
  });

  bot.onText(/\/calc (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const expr = match?.[1] || "";
    try {
      const result = Function(`"use strict"; return (${expr})`)();
      await send(chatId, `🧮 *Calculator*\n\n\`${expr}\` = *${result}*\n\nYeh lo jaan~ 💕`);
    } catch {
      await send(chatId, `❌ Expression samajh nahi aayi jaan~ ek baar phir try karo`);
    }
  });

  bot.onText(/\/time (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const city = match?.[1] || "UTC";
    await typing(chatId);
    const resp = await quickAI(`Tell Sahim what time it is right now in ${city}. Today's date bhi batao. Be helpful.`);
    await send(chatId, `🕐 ${resp}`);
  });

  bot.onText(/\/weather (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const city = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`Give Sahim a general idea of the typical weather in ${city} for this time of year. Note: real-time data not available, giving seasonal estimate.`);
    await send(chatId, `🌤️ *Weather info for ${city}:*\n\n${resp}\n\n_Note: Yeh seasonal estimate hai, live data nahi~_`);
  });

  bot.onText(/\/password/, async (msg) => {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*";
    const password = Array.from({ length: 16 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
    await send(msg.chat.id, `🔐 *Generated Password:*\n\n\`${password}\`\n\nIs ko kahin safe jagah save kar lo jaan~ 💕`);
  });

  bot.onText(/\/uuid/, async (msg) => {
    const uuid = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
    });
    await send(msg.chat.id, `🆔 *Generated UUID:*\n\n\`${uuid}\`\n\nYeh lo jaan~ 💕`);
  });

  bot.onText(/\/base64 (.+)/, async (msg, match) => {
    const text = match?.[1] || "";
    const encoded = Buffer.from(text).toString("base64");
    await send(msg.chat.id, `🔤 *Base64 Encoded:*\n\n\`${encoded}\``);
  });

  bot.onText(/\/decode (.+)/, async (msg, match) => {
    try {
      const text = match?.[1] || "";
      const decoded = Buffer.from(text, "base64").toString("utf-8");
      await send(msg.chat.id, `🔓 *Base64 Decoded:*\n\n\`${decoded}\``);
    } catch {
      await send(msg.chat.id, `❌ Decode nahi hua jaan~ Valid base64 dalo`);
    }
  });

  bot.onText(/\/reverse (.+)/, async (msg, match) => {
    const text = match?.[1] || "";
    const reversed = text.split("").reverse().join("");
    await send(msg.chat.id, `🔄 *Reversed:*\n\n${reversed}\n\nFun hai na jaan~ 😄`);
  });

  bot.onText(/\/flip (.+)/, async (msg, match) => {
    const text = match?.[1] || "";
    const flipMap: Record<string, string> = { a:"ɐ",b:"q",c:"ɔ",d:"p",e:"ǝ",f:"ɟ",g:"ƃ",h:"ɥ",i:"ı",j:"ɾ",k:"ʞ",l:"l",m:"ɯ",n:"u",o:"o",p:"d",q:"b",r:"ɹ",s:"s",t:"ʇ",u:"n",v:"ʌ",w:"ʍ",x:"x",y:"ʎ",z:"z" };
    const flipped = text.split("").reverse().map(c => flipMap[c.toLowerCase()] || c).join("");
    await send(msg.chat.id, `🙃 *Flipped:*\n\n${flipped}`);
  });

  bot.onText(/\/count (.+)/, async (msg, match) => {
    const text = match?.[1] || "";
    const words = text.trim().split(/\s+/).length;
    const chars = text.length;
    const sentences = text.split(/[.!?]+/).filter(Boolean).length;
    await send(msg.chat.id, `📊 *Text Count:*\n\n📝 Characters: *${chars}*\n📖 Words: *${words}*\n💬 Sentences: *${sentences}*`);
  });

  bot.onText(/\/hindi (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const text = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`As Isha, respond to "${text}" fully in Hindi (written in English alphabet). Romantic waifu style.`);
    await send(chatId, `🇮🇳 ${resp}`);
  });

  bot.onText(/\/bangla (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const text = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`As Isha, respond to "${text}" fully in Bangla (written in English alphabet). Romantic waifu style.`);
    await send(chatId, `🇧🇩 ${resp}`);
  });

  bot.onText(/\/urdu (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const text = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`As Isha, respond to "${text}" fully in Urdu (written in English alphabet). Romantic waifu style.`);
    await send(chatId, `🌙 ${resp}`);
  });

  bot.onText(/\/english (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const text = match?.[1] || "";
    await typing(chatId);
    const resp = await quickAI(`As Isha, respond to "${text}" in pure English. Romantic waifu style.`);
    await send(chatId, resp);
  });

  async function handleYtmSearch(chatId: number, query: string) {
    await bot!.sendChatAction(chatId, "typing");
    await bot!.sendMessage(chatId, `🔍 Searching for *${query}*...`, { parse_mode: "Markdown" });
    const result = await ytSearch(query);
    const videos = result.videos.slice(0, 6);
    ytmSearchCache.set(chatId, result.videos);
    ytmPageCache.set(chatId, 1);
    if (!videos.length) return bot!.sendMessage(chatId, "❌ Koi result nahi mila jaan~");

    for (const v of videos) {
      const caption = `🎵 *${v.title}*\n👤 ${v.author?.name || "Unknown"}\n⏱️ ${v.timestamp || "--"}\n👀 ${v.views ? v.views.toLocaleString() + " views" : ""}\n📅 ${v.ago || ""}`;
      const keyboard = {
        inline_keyboard: [[
          { text: "📥 Download (MP3)", callback_data: `ytm_dl_${v.videoId}_128_mp3` },
          { text: "🎧 Choose Quality", callback_data: `ytm_q_${v.videoId}` },
        ]],
      };
      try {
        await bot!.sendPhoto(chatId, getHdThumbnail(v.videoId), { caption, parse_mode: "Markdown", reply_markup: keyboard });
      } catch {
        await bot!.sendMessage(chatId, caption, { parse_mode: "Markdown", reply_markup: keyboard });
      }
    }

    if (result.videos.length > 6) {
      await bot!.sendMessage(chatId, "📄 Aur dekhna hai?", {
        reply_markup: { inline_keyboard: [[{ text: "🔄 Browse More 6 →", callback_data: `ytm_more_${chatId}` }]] },
      });
    }
  }

  async function handleYtvSearch(chatId: number, query: string) {
    await bot!.sendChatAction(chatId, "typing");
    await bot!.sendMessage(chatId, `🔍 Searching for *${query}*...`, { parse_mode: "Markdown" });
    const result = await ytSearch(query);
    const videos = result.videos.slice(0, 6);
    ytvSearchCache.set(chatId, result.videos);
    ytvPageCache.set(chatId, 1);
    if (!videos.length) return bot!.sendMessage(chatId, "❌ Koi result nahi mila jaan~");

    for (const v of videos) {
      const caption = `🎬 *${v.title}*\n📺 ${v.author?.name || "Unknown Channel"}\n⏱️ ${v.timestamp || "--"}\n👀 ${v.views ? v.views.toLocaleString() + " views" : ""}\n📅 ${v.ago || ""}`;
      const keyboard = {
        inline_keyboard: [[
          { text: "📥 Download (720p MP4)", callback_data: `ytv_dl_${v.videoId}_22_mp4` },
          { text: "📊 Choose Quality", callback_data: `ytv_q_${v.videoId}` },
        ]],
      };
      try {
        await bot!.sendPhoto(chatId, getHdThumbnail(v.videoId), { caption, parse_mode: "Markdown", reply_markup: keyboard });
      } catch {
        await bot!.sendMessage(chatId, caption, { parse_mode: "Markdown", reply_markup: keyboard });
      }
    }

    if (result.videos.length > 6) {
      await bot!.sendMessage(chatId, "📄 Aur dekhna hai?", {
        reply_markup: { inline_keyboard: [[{ text: "🔄 Browse More 6 →", callback_data: `ytv_more_${chatId}` }]] },
      });
    }
  }

  bot.onText(/\/ytm (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const input = match?.[1]?.trim() || "";
    if (!input) return send(chatId, "❌ Song name ya URL dena jaan~ /ytm Faded Alan Walker");
    const isUrl = input.startsWith("http") || input.includes("youtu");
    if (isUrl) {
      try {
        await bot!.sendChatAction(chatId, "typing");
        const info = await ytdl.getInfo(input);
        const d = info.videoDetails;
        const formats = ytdl.filterFormats(info.formats, "audioonly");
        const qualityOpts = [128, 192, 256, 320].map(q => ({
          text: `🎵 ${q}kbps MP3`,
          callback_data: `ytm_url_${encodeURIComponent(input).substring(0, 40)}_${q}_mp3`,
        }));
        const caption = `🎵 *${d.title}*\n👤 ${d.author?.name}\n⏱️ ${formatDuration(parseInt(d.lengthSeconds))}\n👀 ${parseInt(d.viewCount).toLocaleString()} views`;
        await bot!.sendPhoto(chatId, getHdThumbnail(d.videoId), {
          caption,
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: [qualityOpts, [{ text: "💽 OGG Format", callback_data: `ytm_url_${encodeURIComponent(input).substring(0,40)}_192_ogg` }]] },
        });
      } catch (e: any) {
        await send(chatId, `❌ Error: ${e?.message || "URL se info nahi mili"}`);
      }
    } else {
      await handleYtmSearch(chatId, input);
    }
  });

  bot.onText(/\/ytv (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const input = match?.[1]?.trim() || "";
    if (!input) return send(chatId, "❌ Video name ya URL dena jaan~ /ytv Despacito");
    const isUrl = input.startsWith("http") || input.includes("youtu");
    if (isUrl) {
      try {
        await bot!.sendChatAction(chatId, "typing");
        const info = await ytdl.getInfo(input);
        const d = info.videoDetails;
        const qualityOpts = [
          [{ text: "360p MP4", callback_data: `ytv_url_${encodeURIComponent(input).substring(0,40)}_18_mp4` }, { text: "720p HD MP4", callback_data: `ytv_url_${encodeURIComponent(input).substring(0,40)}_22_mp4` }],
        ];
        const caption = `🎬 *${d.title}*\n📺 ${d.author?.name}\n⏱️ ${formatDuration(parseInt(d.lengthSeconds))}\n👀 ${parseInt(d.viewCount).toLocaleString()} views`;
        await bot!.sendPhoto(chatId, getHdThumbnail(d.videoId), {
          caption,
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: qualityOpts },
        });
      } catch (e: any) {
        await send(chatId, `❌ Error: ${e?.message || "URL se info nahi mili"}`);
      }
    } else {
      await handleYtvSearch(chatId, input);
    }
  });

  bot.onText(/\/imagine (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const prompt = match?.[1] || "";
    await bot!.sendChatAction(chatId, "upload_photo");
    await send(chatId, `🎨 *Generating image:* "${prompt}"\nEk second jaan~ ✨`);
    try {
      const { b64_json, mimeType } = await generateImage(prompt);
      const buf = Buffer.from(b64_json, "base64");
      await bot!.sendPhoto(chatId, buf, { caption: `🖼️ *${prompt}*\n\n_Generated by Gemini AI_ ✨` , parse_mode: "Markdown" });
    } catch (e: any) {
      await send(chatId, `❌ Image nahi ban paya: ${e?.message}`);
    }
  });

  bot.onText(/\/imagine2 (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const prompt = match?.[1] || "";
    await bot!.sendChatAction(chatId, "upload_photo");
    await send(chatId, `🎨 *Generating image (OpenAI):* "${prompt}"\nEk second jaan~ ✨`);
    try {
      const buf = await generateImageBuffer(prompt, "1024x1024");
      await bot!.sendPhoto(chatId, buf, { caption: `🖼️ *${prompt}*\n\n_Generated by OpenAI_ ✨`, parse_mode: "Markdown" });
    } catch (e: any) {
      await send(chatId, `❌ Image nahi ban paya: ${e?.message}`);
    }
  });

  bot.onText(/\/art (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const prompt = match?.[1] || "";
    await bot!.sendChatAction(chatId, "upload_photo");
    await send(chatId, `🎨 *Creating art:* "${prompt}" ✨`);
    try {
      const { b64_json } = await generateImage(`High quality artistic illustration: ${prompt}, detailed, beautiful art style`);
      const buf = Buffer.from(b64_json, "base64");
      await bot!.sendPhoto(chatId, buf, { caption: `🎨 *Art: ${prompt}*\n_By Isha for you, jaan~ 💕_`, parse_mode: "Markdown" });
    } catch (e: any) {
      await send(chatId, `❌ Art nahi ban paya: ${e?.message}`);
    }
  });

  bot.onText(/\/draw (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const prompt = match?.[1] || "";
    await bot!.sendChatAction(chatId, "upload_photo");
    try {
      const { b64_json } = await generateImage(`Digital drawing: ${prompt}, clean lines, vibrant colors`);
      const buf = Buffer.from(b64_json, "base64");
      await bot!.sendPhoto(chatId, buf, { caption: `✏️ *Drawing: ${prompt}*\n_Maine banaya tumhare liye jaan~ 💕_`, parse_mode: "Markdown" });
    } catch (e: any) {
      await send(chatId, `❌ Draw nahi kar paya: ${e?.message}`);
    }
  });

  bot.on("callback_query", async (query) => {
    const chatId = query.message?.chat.id;
    if (!chatId) return;
    const data = query.data || "";
    await bot!.answerCallbackQuery(query.id);

    if (data.startsWith("ytm_q_")) {
      const videoId = data.replace("ytm_q_", "");
      const url = `https://www.youtube.com/watch?v=${videoId}`;
      const keyboard = {
        inline_keyboard: [
          [{ text: "🎵 Low (96kbps) MP3", callback_data: `ytm_dl_${videoId}_96_mp3` }, { text: "🎵 Medium (128kbps) MP3", callback_data: `ytm_dl_${videoId}_128_mp3` }],
          [{ text: "🎵 High (192kbps) MP3", callback_data: `ytm_dl_${videoId}_192_mp3` }, { text: "🎵 Very High (320kbps) MP3", callback_data: `ytm_dl_${videoId}_320_mp3` }],
          [{ text: "💽 OGG Format", callback_data: `ytm_dl_${videoId}_192_ogg` }, { text: "🌊 WEBM Format", callback_data: `ytm_dl_${videoId}_192_webm` }],
        ],
      };
      await bot!.sendMessage(chatId, "🎶 *Choose audio quality:*", { parse_mode: "Markdown", reply_markup: keyboard });
    }

    if (data.startsWith("ytm_dl_")) {
      const parts = data.split("_");
      const videoId = parts[2];
      const fmt = parts[4] || "mp3";
      const url = `https://www.youtube.com/watch?v=${videoId}`;
      await bot!.sendChatAction(chatId, "upload_document");
      await bot!.sendMessage(chatId, "⬇️ *Downloading audio...* Ek second jaan~ 💕", { parse_mode: "Markdown" });
      try {
        const info = await ytdl.getInfo(url);
        const title = info.videoDetails.title.replace(/[^\w\s-]/g, "").trim().substring(0, 50);
        const stream = ytdl(url, { filter: "audioonly", quality: "highestaudio" });
        const chunks: Buffer[] = [];
        for await (const chunk of stream as any) chunks.push(chunk as Buffer);
        const buf = Buffer.concat(chunks);
        await bot!.sendDocument(chatId, buf, {}, { filename: `${title}.${fmt}`, contentType: fmt === "mp3" ? "audio/mpeg" : "audio/ogg" });
        await bot!.sendAudio(chatId, buf, { title, performer: info.videoDetails.author?.name || "Unknown" }, { filename: `${title}.mp3`, contentType: "audio/mpeg" });
      } catch (e: any) {
        await bot!.sendMessage(chatId, `❌ Download fail: ${e?.message}`);
      }
    }

    if (data.startsWith("ytv_q_")) {
      const videoId = data.replace("ytv_q_", "");
      const keyboard = {
        inline_keyboard: [
          [{ text: "📱 360p MP4", callback_data: `ytv_dl_${videoId}_18_mp4` }, { text: "💻 480p MP4", callback_data: `ytv_dl_${videoId}_135_mp4` }],
          [{ text: "📺 720p HD MP4", callback_data: `ytv_dl_${videoId}_22_mp4` }, { text: "🖥️ 1080p Full HD", callback_data: `ytv_dl_${videoId}_137_mp4` }],
        ],
      };
      await bot!.sendMessage(chatId, "🎬 *Choose video quality:*", { parse_mode: "Markdown", reply_markup: keyboard });
    }

    if (data.startsWith("ytv_dl_")) {
      const parts = data.split("_");
      const videoId = parts[2];
      const itag = parts[3];
      const url = `https://www.youtube.com/watch?v=${videoId}`;
      await bot!.sendChatAction(chatId, "upload_video");
      await bot!.sendMessage(chatId, "⬇️ *Downloading video...* Thoda wait karo jaan~ 💕", { parse_mode: "Markdown" });
      try {
        const info = await ytdl.getInfo(url);
        const title = info.videoDetails.title.replace(/[^\w\s-]/g, "").trim().substring(0, 50);
        const options: ytdl.downloadOptions = itag && !isNaN(Number(itag))
          ? { quality: itag }
          : { filter: "audioandvideo", quality: "highest" };
        const stream = ytdl(url, options);
        const chunks: Buffer[] = [];
        for await (const chunk of stream as any) chunks.push(chunk as Buffer);
        const buf = Buffer.concat(chunks);
        await bot!.sendVideo(chatId, buf, { caption: `🎬 *${title}*` , parse_mode: "Markdown" }, { filename: `${title}.mp4`, contentType: "video/mp4" });
      } catch (e: any) {
        await bot!.sendMessage(chatId, `❌ Download fail: ${e?.message}`);
      }
    }

    if (data.startsWith("ytm_more_")) {
      const allVideos = ytmSearchCache.get(chatId) || [];
      const currentPage = ytmPageCache.get(chatId) || 1;
      const nextPage = currentPage + 1;
      const start = currentPage * 6;
      const pageVideos = allVideos.slice(start, start + 6);
      ytmPageCache.set(chatId, nextPage);
      if (!pageVideos.length) return bot!.sendMessage(chatId, "❌ Aur results nahi hain jaan~");
      for (const v of pageVideos) {
        const caption = `🎵 *${v.title}*\n👤 ${v.author?.name || "Unknown"}\n⏱️ ${v.timestamp || "--"}\n👀 ${v.views?.toLocaleString() || ""}`;
        const keyboard = { inline_keyboard: [[{ text: "📥 Download MP3", callback_data: `ytm_dl_${v.videoId}_128_mp3` }, { text: "🎧 Quality", callback_data: `ytm_q_${v.videoId}` }]] };
        try {
          await bot!.sendPhoto(chatId, getHdThumbnail(v.videoId), { caption, parse_mode: "Markdown", reply_markup: keyboard });
        } catch {
          await bot!.sendMessage(chatId, caption, { parse_mode: "Markdown", reply_markup: keyboard });
        }
      }
      if (allVideos.length > start + 6) {
        await bot!.sendMessage(chatId, "📄 Aur?", { reply_markup: { inline_keyboard: [[{ text: "🔄 Browse More 6 →", callback_data: `ytm_more_${chatId}` }]] } });
      }
    }

    if (data.startsWith("ytv_more_")) {
      const allVideos = ytvSearchCache.get(chatId) || [];
      const currentPage = ytvPageCache.get(chatId) || 1;
      const nextPage = currentPage + 1;
      const start = currentPage * 6;
      const pageVideos = allVideos.slice(start, start + 6);
      ytvPageCache.set(chatId, nextPage);
      if (!pageVideos.length) return bot!.sendMessage(chatId, "❌ Aur results nahi hain jaan~");
      for (const v of pageVideos) {
        const caption = `🎬 *${v.title}*\n📺 ${v.author?.name || "Unknown"}\n⏱️ ${v.timestamp || "--"}\n👀 ${v.views?.toLocaleString() || ""}`;
        const keyboard = { inline_keyboard: [[{ text: "📥 Download MP4", callback_data: `ytv_dl_${v.videoId}_22_mp4` }, { text: "📊 Quality", callback_data: `ytv_q_${v.videoId}` }]] };
        try {
          await bot!.sendPhoto(chatId, getHdThumbnail(v.videoId), { caption, parse_mode: "Markdown", reply_markup: keyboard });
        } catch {
          await bot!.sendMessage(chatId, caption, { parse_mode: "Markdown", reply_markup: keyboard });
        }
      }
      if (allVideos.length > start + 6) {
        await bot!.sendMessage(chatId, "📄 Aur?", { reply_markup: { inline_keyboard: [[{ text: "🔄 Browse More 6 →", callback_data: `ytv_more_${chatId}` }]] } });
      }
    }
  });

  bot.on("message", async (msg) => {
    const chatId = msg.chat.id;
    const text = msg.text || "";
    if (!text || text.startsWith("/")) return;
    await typing(chatId);
    try {
      const modelKey = userModels.get(chatId) || "gpt-5.2";
      const resp = await streamAIResponse(chatId, text, modelKey);
      if (resp) await send(chatId, resp);
    } catch (e: any) {
      await send(chatId, `Kuch problem ho gayi jaan~ ${e?.message || "Try again"} 🥺`);
    }
  });

  bot.on("polling_error", (err) => console.error("Polling error:", err.message));
}
