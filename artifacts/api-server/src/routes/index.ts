import { Router, type IRouter } from "express";
import healthRouter from "./health.js";
import chatRouter from "./chat.js";
import youtubeRouter from "./youtube.js";
import imageRouter from "./image-gen.js";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/chat", chatRouter);
router.use("/youtube", youtubeRouter);
router.use("/image", imageRouter);

export default router;
