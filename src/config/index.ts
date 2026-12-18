import * as dotenv from "dotenv";

dotenv.config();

interface Config {
  mongodbUri: string;
  port: number;
  nodeEnv: string;
  jwtTokenSecret: string;
  jwtAdminTokenSecret: string;
  cloudinaryApiKey: string;
  cloudinaryCloudName: string;
  cloudinarySecret: string;
  razorPayApiKeyId: string;
  razorPayApiSecret: string;
  unsplashAccessKey: string;
  pexelsApiKey: string;
  googlePlacesApiKey: string;
  corsOrigins: string[];
}

const parseOrigins = (raw?: string): string[] => {
  if (!raw) return [];
  return raw
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
};

const parsedPort = Number.parseInt(process.env.PORT || "3000", 10);

export const config: Config = {
  mongodbUri: (process.env.MONGODB_URI || "").trim(),
  port: Number.isNaN(parsedPort) ? 3000 : parsedPort,
  nodeEnv: (process.env.NODE_ENV || "development").trim(),
  jwtTokenSecret: (process.env.JWT_SECRET || "").trim(),
  jwtAdminTokenSecret: (process.env.JWT_ADMIN_SECRET || "").trim(),
  cloudinaryApiKey: (process.env.CLOUDINARY_API_KEY || "").trim(),
  cloudinaryCloudName: (process.env.CLOUDINARY_CLOUD_NAME || "").trim(),
  cloudinarySecret: (process.env.CLOUDINARY_SECRET || "").trim(),
  razorPayApiKeyId: (process.env.RAZORPAY_KEY_ID || "").trim(),
  razorPayApiSecret: (process.env.RAZORPAY_SECRET || "").trim(),
  unsplashAccessKey: (process.env.UNSPLASH_ACCESS_KEY || "").trim(),
  pexelsApiKey: (process.env.PEXELS_API_KEY || "").trim(),
  googlePlacesApiKey: (process.env.GOOGLE_PLACES_API_KEY || "").trim(),
  corsOrigins: Array.from(
    new Set([
      ...parseOrigins(process.env.CORS_ORIGIN),
      ...parseOrigins(process.env.FRONTEND_URL),
      "https://experience-client.vercel.app",
      "http://localhost:5173",
      "http://localhost:4173",
      "http://127.0.0.1:5173",
    ])
  ),
};

export function validateConfig(): void {
  const required: Array<[keyof Config, string]> = [
    ["mongodbUri", "MONGODB_URI"],
    ["jwtTokenSecret", "JWT_SECRET"],
    ["jwtAdminTokenSecret", "JWT_ADMIN_SECRET"],
  ];

  const missing = required
    .filter(([key]) => !config[key])
    .map(([, envName]) => envName);

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }
}
