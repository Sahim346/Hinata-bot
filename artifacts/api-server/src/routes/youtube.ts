import { Router, type IRouter, type Request, type Response } from "express";
import ytSearch from "yt-search";
import ytdl from "@distube/ytdl-core";
import { createWriteStream, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const router: IRouter = Router();
const RESULTS_PER_PAGE = 6;

function formatDuration(seconds: number): string {
  if (!seconds) return "Unknown";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatViews(n: number): string {
  if (!n) return "Unknown";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M views`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K views`;
  return `${n} views`;
}

function getHdThumbnail(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;
}

router.post("/search-music", async (req: Request, res: Response) => {
  try {
    const { query, page = 1 } = req.body;
    if (!query) return res.status(400).json({ error: "Query required" });

    const searchResult = await ytSearch(query);
    const allVideos = searchResult.videos;
    const startIdx = (page - 1) * RESULTS_PER_PAGE;
    const pageVideos = allVideos.slice(startIdx, startIdx + RESULTS_PER_PAGE);

    const results = pageVideos.map(v => ({
      videoId: v.videoId,
      title: v.title,
      url: v.url,
      thumbnail: getHdThumbnail(v.videoId),
      duration: v.timestamp || formatDuration(v.seconds),
      artist: v.author?.name || "Unknown Artist",
      channelName: v.author?.name || "Unknown",
      viewCount: formatViews(v.views),
      uploadDate: v.ago || "",
      description: v.description || "",
    }));

    res.json({
      results,
      hasMore: allVideos.length > startIdx + RESULTS_PER_PAGE,
      page,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Search failed" });
  }
});

router.post("/search-video", async (req: Request, res: Response) => {
  try {
    const { query, page = 1 } = req.body;
    if (!query) return res.status(400).json({ error: "Query required" });

    const searchResult = await ytSearch(query);
    const allVideos = searchResult.videos;
    const startIdx = (page - 1) * RESULTS_PER_PAGE;
    const pageVideos = allVideos.slice(startIdx, startIdx + RESULTS_PER_PAGE);

    const results = pageVideos.map(v => ({
      videoId: v.videoId,
      title: v.title,
      url: v.url,
      thumbnail: getHdThumbnail(v.videoId),
      duration: v.timestamp || formatDuration(v.seconds),
      artist: v.author?.name || "Unknown",
      channelName: v.author?.name || "Unknown Channel",
      viewCount: formatViews(v.views),
      uploadDate: v.ago || "",
      description: v.description || "",
    }));

    res.json({
      results,
      hasMore: allVideos.length > startIdx + RESULTS_PER_PAGE,
      page,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Search failed" });
  }
});

router.post("/video-info", async (req: Request, res: Response) => {
  try {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: "URL required" });

    const info = await ytdl.getInfo(url);
    const details = info.videoDetails;

    const audioFormats = ytdl.filterFormats(info.formats, "audioonly").map(f => ({
      itag: String(f.itag),
      quality: f.audioBitrate ? `${f.audioBitrate}kbps` : f.qualityLabel || "Audio",
      container: f.container || "mp4",
      size: f.contentLength ? `${(parseInt(f.contentLength) / 1024 / 1024).toFixed(1)}MB` : "Unknown",
      bitrate: f.audioBitrate ? `${f.audioBitrate}kbps` : "",
      type: "audio" as const,
    }));

    const videoFormats = ytdl.filterFormats(info.formats, "videoandaudio").concat(
      ytdl.filterFormats(info.formats, "videoonly")
    ).filter(f => f.qualityLabel).map(f => ({
      itag: String(f.itag),
      quality: f.qualityLabel || "Unknown",
      container: f.container || "mp4",
      size: f.contentLength ? `${(parseInt(f.contentLength) / 1024 / 1024).toFixed(1)}MB` : "Unknown",
      bitrate: f.bitrate ? `${Math.round(f.bitrate / 1000)}kbps` : "",
      type: (f.hasVideo && f.hasAudio ? "both" : "video") as "video" | "both",
    })).slice(0, 10);

    const uniqueAudio = audioFormats.filter((v, i, a) => a.findIndex(t => t.quality === v.quality) === i);
    const uniqueVideo = videoFormats.filter((v, i, a) => a.findIndex(t => t.quality === v.quality) === i);

    res.json({
      videoId: details.videoId,
      title: details.title,
      author: details.author?.name || "Unknown",
      thumbnail: getHdThumbnail(details.videoId),
      duration: formatDuration(parseInt(details.lengthSeconds)),
      viewCount: formatViews(parseInt(details.viewCount)),
      uploadDate: details.publishDate || "",
      description: (details.description || "").substring(0, 500),
      audioFormats: uniqueAudio.length > 0 ? uniqueAudio : [
        { itag: "140", quality: "128kbps", container: "mp4", size: "Unknown", bitrate: "128kbps", type: "audio" as const },
      ],
      videoFormats: uniqueVideo.length > 0 ? uniqueVideo : [
        { itag: "22", quality: "720p HD", container: "mp4", size: "Unknown", bitrate: "", type: "both" as const },
      ],
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to get video info" });
  }
});

router.post("/download-audio", async (req: Request, res: Response) => {
  try {
    const { url, itag, format = "mp3" } = req.body;
    if (!url) return res.status(400).json({ error: "URL required" });

    const info = await ytdl.getInfo(url);
    const title = info.videoDetails.title.replace(/[^\w\s-]/g, "").trim();
    const filename = `${title}.${format === "mp3" ? "mp3" : format}`;

    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(filename)}"`);
    res.setHeader("Content-Type", format === "mp3" ? "audio/mpeg" : "audio/ogg");

    const options: ytdl.downloadOptions = { filter: "audioonly", quality: "highestaudio" };
    if (itag) options.quality = itag;

    ytdl(url, options).pipe(res);
  } catch (err: any) {
    if (!res.headersSent) res.status(500).json({ error: err?.message || "Download failed" });
  }
});

router.post("/download-video", async (req: Request, res: Response) => {
  try {
    const { url, itag, format = "mp4" } = req.body;
    if (!url) return res.status(400).json({ error: "URL required" });

    const info = await ytdl.getInfo(url);
    const title = info.videoDetails.title.replace(/[^\w\s-]/g, "").trim();
    const filename = `${title}.${format}`;

    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(filename)}"`);
    res.setHeader("Content-Type", "video/mp4");

    const options: ytdl.downloadOptions = { filter: "audioandvideo", quality: "highest" };
    if (itag) options.quality = itag;

    ytdl(url, options).pipe(res);
  } catch (err: any) {
    if (!res.headersSent) res.status(500).json({ error: err?.message || "Download failed" });
  }
});

export default router;
