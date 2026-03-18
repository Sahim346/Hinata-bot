import { Router, type IRouter, type Request, type Response } from "express";
import { db } from "@workspace/db";
import { conversations, messages } from "@workspace/db/schema";
import { eq, desc } from "drizzle-orm";
import { openai } from "@workspace/integrations-openai-ai-server";
import { ai as geminiAi } from "@workspace/integrations-gemini-ai";
import { anthropic } from "@workspace/integrations-anthropic-ai";
import { openrouter } from "@workspace/integrations-openrouter-ai";
import { ISHA_SYSTEM_PROMPT, MODEL_MAP } from "../lib/isha-personality.js";

const router: IRouter = Router();

router.get("/conversations", async (_req: Request, res: Response) => {
  try {
    const convs = await db.select().from(conversations).orderBy(desc(conversations.updatedAt));
    res.json(convs);
  } catch (err) {
    res.status(500).json({ error: "Failed to get conversations" });
  }
});

router.post("/conversations", async (req: Request, res: Response) => {
  try {
    const { title, model = "gpt-5.2" } = req.body;
    const [conv] = await db.insert(conversations).values({ title: title || "New Chat", model }).returning();
    res.status(201).json(conv);
  } catch (err) {
    res.status(500).json({ error: "Failed to create conversation" });
  }
});

router.get("/conversations/:id", async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id);
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, id));
    if (!conv) return res.status(404).json({ error: "Conversation not found" });
    const msgs = await db.select().from(messages).where(eq(messages.conversationId, id)).orderBy(messages.createdAt);
    res.json({ ...conv, messages: msgs });
  } catch (err) {
    res.status(500).json({ error: "Failed to get conversation" });
  }
});

router.delete("/conversations/:id", async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id);
    await db.delete(conversations).where(eq(conversations.id, id));
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ error: "Failed to delete conversation" });
  }
});

router.post("/conversations/:id/messages", async (req: Request, res: Response) => {
  const convId = parseInt(req.params.id);
  const { content, model: modelKey = "gpt-5.2" } = req.body;

  if (!content) return res.status(400).json({ error: "Content required" });

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  try {
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, convId));
    if (!conv) {
      res.write(`data: ${JSON.stringify({ error: "Conversation not found" })}\n\n`);
      return res.end();
    }

    await db.insert(messages).values({ conversationId: convId, role: "user", content });

    const history = await db.select().from(messages).where(eq(messages.conversationId, convId)).orderBy(messages.createdAt);
    const chatMessages = history.map(m => ({ role: m.role as "user" | "assistant", content: m.content }));

    const modelInfo = MODEL_MAP[modelKey] || MODEL_MAP["gpt-5.2"];
    let fullResponse = "";

    if (modelInfo.provider === "openai") {
      const stream = await openai.chat.completions.create({
        model: modelInfo.modelId,
        max_completion_tokens: 8192,
        messages: [{ role: "system", content: ISHA_SYSTEM_PROMPT }, ...chatMessages],
        stream: true,
      });
      for await (const chunk of stream) {
        const text = chunk.choices[0]?.delta?.content;
        if (text) {
          fullResponse += text;
          res.write(`data: ${JSON.stringify({ content: text })}\n\n`);
        }
      }
    } else if (modelInfo.provider === "gemini") {
      const stream = await geminiAi.models.generateContentStream({
        model: modelInfo.modelId,
        contents: chatMessages.map(m => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        })),
        config: {
          maxOutputTokens: 8192,
          systemInstruction: ISHA_SYSTEM_PROMPT,
        },
      });
      for await (const chunk of stream) {
        const text = chunk.text;
        if (text) {
          fullResponse += text;
          res.write(`data: ${JSON.stringify({ content: text })}\n\n`);
        }
      }
    } else if (modelInfo.provider === "anthropic") {
      const stream = anthropic.messages.stream({
        model: modelInfo.modelId,
        max_tokens: 8192,
        system: ISHA_SYSTEM_PROMPT,
        messages: chatMessages,
      });
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          fullResponse += event.delta.text;
          res.write(`data: ${JSON.stringify({ content: event.delta.text })}\n\n`);
        }
      }
    } else if (modelInfo.provider === "openrouter") {
      const stream = await openrouter.chat.completions.create({
        model: modelInfo.modelId,
        max_tokens: 8192,
        messages: [{ role: "system", content: ISHA_SYSTEM_PROMPT }, ...chatMessages],
        stream: true,
      });
      for await (const chunk of stream) {
        const text = chunk.choices[0]?.delta?.content;
        if (text) {
          fullResponse += text;
          res.write(`data: ${JSON.stringify({ content: text })}\n\n`);
        }
      }
    }

    if (fullResponse) {
      await db.insert(messages).values({ conversationId: convId, role: "assistant", content: fullResponse });
      await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, convId));
    }

    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
  } catch (err: any) {
    console.error("Chat error:", err);
    res.write(`data: ${JSON.stringify({ error: err?.message || "AI error", done: true })}\n\n`);
    res.end();
  }
});

export default router;
