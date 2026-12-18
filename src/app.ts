import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import mongoose from "mongoose";
import multer from "multer";
import { config } from "./config/index.js";
import { ApiError } from "./utils/ApiError.js";
import adminRouter from "./routes/admin.route.js";
import userRouter from "./routes/user.route.js";
import experienceRouter from "./routes/experience.route.js";

const app = express();

app.disable("x-powered-by");

app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) {
        return callback(null, true);
      }
      const normalized = origin.replace(/\/+$/, "");
      const isAllowed =
        config.corsOrigins.includes(normalized) ||
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized) ||
        /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(normalized);

      if (isAllowed) {
        return callback(null, true);
      }
      return callback(new ApiError(403, "Origin not allowed by CORS"));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(cookieParser());

app.get("/health", (_req: Request, res: Response) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(200).json({
    status: "ok",
    message: "BookIt backend is running",
    database: dbReady ? "connected" : "disconnected",
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/v1/admins", adminRouter);
app.use("/api/v1/users", userRouter);
app.use("/api/v1/experiences", experienceRouter);

// 404 fallback
app.use((_req: Request, _res: Response, next: NextFunction) => {
  next(new ApiError(404, "Requested API endpoint was not found"));
});

// Centralized Error Handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  let statusCode = 500;
  let message = "Internal server error";
  let errors: unknown[] = [];

  if (err instanceof ApiError) {
    statusCode = err.statusCode;
    message = err.message;
    errors = err.errors;
  } else if (err instanceof multer.MulterError) {
    statusCode = 400;
    message =
      err.code === "LIMIT_FILE_SIZE"
        ? "Uploaded image exceeds the 5 MB size limit"
        : err.message;
  } else if (err && typeof err === "object") {
    const anyErr = err as { name?: string; code?: number; message?: string; statusCode?: number };
    if (anyErr.name === "CastError") {
      statusCode = 400;
      message = "Invalid identifier format";
    } else if (anyErr.name === "ValidationError") {
      statusCode = 400;
      message = anyErr.message || "Validation failed";
    } else if (anyErr.code === 11000) {
      statusCode = 409;
      message = "A record with this unique value already exists";
    } else if (typeof anyErr.statusCode === "number" && anyErr.statusCode >= 400) {
      statusCode = anyErr.statusCode;
      message = anyErr.message || message;
    } else if (anyErr.message) {
      message = config.nodeEnv === "production" ? "Internal server error" : anyErr.message;
    }
  }

  return res.status(statusCode).json({
    success: false,
    statusCode,
    data: null,
    message,
    ...(errors.length > 0 ? { errors } : {}),
  });
});

export { app };
