import { v2 as cloudinary } from "cloudinary";
import { config } from "../config/index.js";
import fs from "fs";

cloudinary.config({
  api_key: config.cloudinaryApiKey,
  api_secret: config.cloudinarySecret,
  cloud_name: config.cloudinaryCloudName,
  secure: true,
});

export function cleanupTempFile(filePath?: string | null): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.warn("Failed to remove temp file:", err);
  }
}

export const upload = async (imagePath: string) => {
  if (!imagePath) return null;

  try {
    const result = await cloudinary.uploader.upload(imagePath, {
      resource_type: "auto",
    });
    cleanupTempFile(imagePath);
    return { publicId: result.public_id, url: result.secure_url };
  } catch (error) {
    console.error("Cloudinary upload error:", error);
    cleanupTempFile(imagePath);
    return null;
  }
};

export const destroy = async (publicId: string) => {
  if (!publicId) return false;
  try {
    const res = await cloudinary.uploader.destroy(publicId);
    return res?.result === "ok" || res?.result === "not found";
  } catch (error) {
    console.error("Cloudinary destroy error:", error);
    return false;
  }
};
