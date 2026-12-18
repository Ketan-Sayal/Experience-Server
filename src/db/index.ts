import mongoose from "mongoose";
import { config } from "../config/index.js";
import { DB_NAME } from "../constants.js";

function buildMongoUri(rawUri: string, dbName: string = DB_NAME): string {
  const parsed = new URL(rawUri);
  if (!parsed.pathname || parsed.pathname === "/") {
    parsed.pathname = `/${dbName}`;
  }
  return parsed.toString();
}

async function resolveDnsOverHttps(
  name: string,
  type: "SRV" | "TXT"
): Promise<Array<{ data: string }>> {
  const endpoints = [
    `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`,
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
  ];

  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        Status?: number;
        Answer?: Array<{ data: string }>;
      };
      if (json.Status === 0 && Array.isArray(json.Answer) && json.Answer.length > 0) {
        return json.Answer;
      }
    } catch {
      // Try next DoH provider
    }
  }
  return [];
}

async function resolveSrvToStandardUri(
  srvUri: string,
  dbName: string = DB_NAME
): Promise<string | null> {
  const parsed = new URL(srvUri);
  if (parsed.protocol !== "mongodb+srv:") return null;

  const host = parsed.hostname;
  const [srvAnswers, txtAnswers] = await Promise.all([
    resolveDnsOverHttps(`_mongodb._tcp.${host}`, "SRV"),
    resolveDnsOverHttps(host, "TXT"),
  ]);

  if (srvAnswers.length === 0) return null;

  const hosts = Array.from(
    new Set(
      srvAnswers
        .map((ans) => ans.data.trim().split(/\s+/))
        .filter((parts) => parts.length >= 4)
        .map((parts) => {
          const port = parts[2];
          const target = (parts[3] || "").replace(/\.+$/, "");
          return `${target}:${port}`;
        })
        .filter(Boolean)
    )
  );

  if (hosts.length === 0) return null;

  const params = new URLSearchParams(parsed.search);
  if (!params.has("tls") && !params.has("ssl")) {
    params.set("tls", "true");
  }

  for (const txt of txtAnswers) {
    const cleaned = txt.data.replace(/^"|"$/g, "").replace(/"\s*"/g, "");
    const txtParams = new URLSearchParams(cleaned);
    txtParams.forEach((value, key) => {
      if (!params.has(key)) {
        params.set(key, value);
      }
    });
  }

  const authPart = parsed.username
    ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ""}@`
    : "";
  const pathname =
    !parsed.pathname || parsed.pathname === "/" ? `/${dbName}` : parsed.pathname;

  return `mongodb://${authPart}${hosts.join(",")}${pathname}?${params.toString()}`;
}

const DB = async (dbName: string = DB_NAME) => {
  const primaryUri = buildMongoUri(config.mongodbUri, dbName);

  try {
    const connectionInstance = await mongoose.connect(primaryUri);
    console.log(`\nMongodb connected!!!\nConnection host: ${connectionInstance.connection.host}\n`);
  } catch (error) {
    const err = error as { code?: string; syscall?: string; message?: string };
    const isSrvLookupFailure =
      config.mongodbUri.startsWith("mongodb+srv://") &&
      (err.syscall === "querySrv" ||
        (err.message || "").includes("querySrv") ||
        err.code === "ECONNREFUSED");

    if (isSrvLookupFailure) {
      try {
        console.warn("Primary SRV DNS lookup failed; retrying via DNS-over-HTTPS seedlist...");
        const fallbackUri = await resolveSrvToStandardUri(config.mongodbUri, dbName);
        if (fallbackUri) {
          const connectionInstance = await mongoose.connect(fallbackUri);
          console.log(
            `\nMongodb connected (DoH fallback)!!!\nConnection host: ${connectionInstance.connection.host}\n`
          );
          return;
        }
      } catch (fallbackErr) {
        console.error("Mongodb fallback error:\n", fallbackErr);
        process.exit(1);
      }
    }

    console.error(`Mongodb error:\n${error}`);
    process.exit(1);
  }
};

export { DB, buildMongoUri, resolveSrvToStandardUri };
