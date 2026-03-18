import { Router, type IRouter, type Request, type Response } from "express";
import { generateImage } from "@workspace/integrations-gemini-ai";
import { generateImageBuffer } from "@workspace/integrations-openai-ai-server/image";

const router: IRouter = Router();

router.post("/generate", async (req: Request, res: Response) => {
  try {
    const { prompt, provider = "gemini", size = "1024x1024" } = req.body;
    if (!prompt) return res.status(400).json({ error: "Prompt required" });

    if (provider === "openai") {
      const buffer = await generateImageBuffer(prompt, size as "1024x1024" | "512x512" | "256x256");
      res.json({
        b64_json: buffer.toString("base64"),
        mimeType: "image/png",
        prompt,
      });
    } else {
      const { b64_json, mimeType } = await generateImage(prompt);
      res.json({ b64_json, mimeType, prompt });
    }
  } catch (err: any) {
    console.error("Image generation error:", err?.message || err);
    res.status(500).json({ error: err?.message || "Image generation failed" });
  }
});

export default router;
