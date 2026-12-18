import type { Request, Response, NextFunction } from "express";
import { ApiError } from "../utils/ApiError.js";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { config } from "../config/index.js";
import { Admin } from "../models/admin.model.js";
import { User } from "../models/user.model.js";

function extractToken(req: Request, cookieName: string): string {
  const cookieToken = req.cookies?.[cookieName];
  if (typeof cookieToken === "string" && cookieToken.trim()) {
    return cookieToken.trim();
  }

  const authHeader = req.headers?.authorization;
  if (typeof authHeader === "string" && authHeader.trim()) {
    const trimmed = authHeader.trim();
    if (trimmed.toLowerCase().startsWith("bearer ")) {
      return trimmed.slice(7).trim();
    }
    return trimmed;
  }

  return "";
}

function extractSubjectId(decoded: string | JwtPayload): string {
  if (typeof decoded === "string") {
    return decoded;
  }
  if (decoded && typeof decoded === "object") {
    return String(decoded.id || decoded.sub || "");
  }
  return "";
}

export const isLoggedIn = async (
  req: Request,
  _res: Response,
  next: NextFunction
) => {
  try {
    const token = extractToken(req, "Authorization_token");
    if (!token) {
      return next(new ApiError(401, "Authentication required. Please sign in."));
    }

    const decoded = jwt.verify(token, config.jwtTokenSecret);
    const userId = extractSubjectId(decoded);
    if (!userId) {
      return next(new ApiError(401, "Invalid authentication token."));
    }

    const user = await User.findById(userId).select("_id");
    if (!user) {
      return next(new ApiError(401, "User session is no longer valid."));
    }

    req.userId = user._id;
    return next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      return next(new ApiError(401, "Session expired. Please sign in again."));
    }
    if (error instanceof jwt.JsonWebTokenError) {
      return next(new ApiError(401, "Invalid authentication token."));
    }
    return next(error);
  }
};

export const adminMiddleware = async (
  req: Request,
  _res: Response,
  next: NextFunction
) => {
  try {
    const token = extractToken(req, "Authorization_Admin_token");
    if (!token) {
      return next(new ApiError(401, "Administrator authentication required."));
    }

    const decoded = jwt.verify(token, config.jwtAdminTokenSecret);
    const adminId = extractSubjectId(decoded);
    if (!adminId) {
      return next(new ApiError(401, "Invalid administrator token."));
    }

    const admin = await Admin.findById(adminId).select("_id");
    if (!admin) {
      return next(new ApiError(401, "Administrator session is no longer valid."));
    }

    req.userId = admin._id;
    return next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      return next(new ApiError(401, "Admin session expired. Please sign in again."));
    }
    if (error instanceof jwt.JsonWebTokenError) {
      return next(new ApiError(401, "Invalid administrator token."));
    }
    return next(error);
  }
};

export const optionalLoggedIn = async (
  req: Request,
  _res: Response,
  next: NextFunction
) => {
  try {
    const token = extractToken(req, "Authorization_token");
    if (!token) return next();
    const decoded = jwt.verify(token, config.jwtTokenSecret);
    const userId = extractSubjectId(decoded);
    if (userId) {
      const user = await User.findById(userId).select("_id");
      if (user) {
        req.userId = user._id;
      }
    }
  } catch {
    // Guest access allowed on optional auth routes
  }
  return next();
};
