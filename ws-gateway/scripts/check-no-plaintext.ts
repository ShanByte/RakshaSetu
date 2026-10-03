import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const REPO_ROOT = path.resolve(__dirname, "../..");

export interface Rule {
  id: string;
  description: string;
  pattern: RegExp;
  allowedFiles?: RegExp[];
}

export const SUSPICIOUS_RULES: Rule[] = [
  {
    id: "PLAINTEXT_LOGGING",
    description: "Suspicious logging of plaintext message content",
    pattern: /(?:logger|console)\.(?:info|debug|warn|error|log)\([^)]*(?:messageText|plainText|messageContent|decryptedPayload)[^)]*\)/i,
    allowedFiles: [/check-no-plaintext\.ts$/, /safety-and-scanner\.test\.ts$/]
  },
  {
    id: "PLAINTEXT_DATABASE_COLUMN",
    description: "Database query or schema referencing unencrypted message content column",
    pattern: /(?:SELECT|INSERT|UPDATE|ADD COLUMN)[^;`'"]*(?:plaintext|decrypted_body|message_text|unencrypted_content)/i,
    allowedFiles: [/check-no-plaintext\.ts$/, /check-no-plaintext\.js$/, /safety-and-scanner\.test\.ts$/]
  },
  {
    id: "RAW_PRIVATE_KEY_LOGGING",
    description: "Suspicious logging of cryptographic private keys or ratchet state",
    pattern: /(?:logger|console)\.(?:info|debug|warn|error|log)\([^)]*(?:privateKey|identityKeyPrivate|rootKey|chainKey)[^)]*\)/i,
    allowedFiles: [/check-no-plaintext\.ts$/, /safety-and-scanner\.test\.ts$/]
  },
  {
    id: "UNREDACTED_SECRET_LEAK",
    description: "Raw secret or password emission without redaction",
    pattern: /(?:logger|console)\.(?:info|debug|warn|error|log)\([^)]*(?:jwtSecret|passwordHash|authTokenString)[^)]*\)/i,
    allowedFiles: [/check-no-plaintext\.ts$/, /safety-and-scanner\.test\.ts$/]
  }
];

export const IGNORED_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  ".githooks",
  ".next",
  "dist",
  "build",
  "coverage",
  ".turbo",
  "tmp",
  "scratch",
  "backups"
]);

export const IGNORED_FILE_EXTENSIONS = new Set([
  ".dump",
  ".bin",
  ".log",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".ico",
  ".svg",
  ".webp",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".lock"
]);

export const SCANNED_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".sql",
  ".prisma",
  ".sh",
  ".md",
  ".json",
  ".html"
]);

export function isEnvFile(name: string): boolean {
  return name.toLowerCase().startsWith(".env");
}

export function shouldScanFile(entryName: string, filePath: string): boolean {
  // STRICT GUARDRAIL: Never open or read any .env* file
  if (isEnvFile(entryName)) {
    return false;
  }

  const ext = path.extname(entryName).toLowerCase();
  if (IGNORED_FILE_EXTENSIONS.has(ext)) {
    return false;
  }

  if (entryName === "package-lock.json" || entryName === "pnpm-lock.yaml") {
    return false;
  }

  return SCANNED_EXTENSIONS.has(ext);
}

export function collectFiles(dir: string): string[] {
  const results: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    // STRICT GUARDRAIL: Skip .env files before any stat or read
    if (isEnvFile(entry.name)) {
      continue;
    }

    if (entry.isDirectory()) {
      if (IGNORED_DIR_NAMES.has(entry.name)) {
        continue;
      }
      results.push(...collectFiles(path.join(dir, entry.name)));
    } else if (entry.isFile()) {
      const fullPath = path.join(dir, entry.name);
      if (shouldScanFile(entry.name, fullPath)) {
        results.push(fullPath);
      }
    }
  }

  return results;
}

export interface Finding {
  file: string;
  line: number;
  ruleId: string;
  description: string;
}

export function scanLines(lines: string[], filePath: string, relPath: string): Finding[] {
  const findings: Finding[] = [];
  for (let i = 0; i < lines.length; i++) {
    const lineContent = lines[i];
    for (const rule of SUSPICIOUS_RULES) {
      if (rule.allowedFiles && rule.allowedFiles.some((r) => r.test(filePath))) {
        continue;
      }

      if (rule.pattern.test(lineContent)) {
        findings.push({
          file: relPath,
          line: i + 1,
          ruleId: rule.id,
          description: rule.description
        });
      }
    }
  }
  return findings;
}

export function runNoPlaintextScan(baseDir = REPO_ROOT): { totalFiles: number; findings: Finding[]; scannedDirs: string[] } {
  const targetDirs = [
    "ws-gateway",
    "backend",
    "dashboard",
    "docs",
    "db"
  ];

  const scannedDirs: string[] = [];
  const filesToScan: string[] = [];

  for (const subDir of targetDirs) {
    const fullDir = path.join(baseDir, subDir);
    if (fs.existsSync(fullDir)) {
      scannedDirs.push(subDir);
      filesToScan.push(...collectFiles(fullDir));
    }
  }

  // Also scan repository root documentation and configuration files
  try {
    const rootEntries = fs.readdirSync(baseDir, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (entry.isFile() && shouldScanFile(entry.name, path.join(baseDir, entry.name))) {
        filesToScan.push(path.join(baseDir, entry.name));
      }
    }
  } catch {}

  const findings: Finding[] = [];

  for (const file of filesToScan) {
    let content: string;
    try {
      content = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }

    const lines = content.split("\n");
    const relPath = path.relative(baseDir, file);
    findings.push(...scanLines(lines, file, relPath));
  }

  return { totalFiles: filesToScan.length, findings, scannedDirs };
}

// Execution entry point when invoked directly
const isDirectCli =
  typeof process !== "undefined" &&
  process.argv[1] &&
  (process.argv[1].endsWith("check-no-plaintext.ts") || process.argv[1].endsWith("check-no-plaintext.js"));

if (isDirectCli) {
  const { totalFiles, findings, scannedDirs } = runNoPlaintextScan();

  console.log("=== RakshaSetu Repository No-Plaintext & Secret Scan ===");
  console.log(`Target directories: ${scannedDirs.join(", ")} + root docs`);
  console.log(`Scanned project files: ${totalFiles}`);
  console.log(`Rules evaluated: ${SUSPICIOUS_RULES.length}`);
  console.log("Environment files (.env*): strictly excluded before opening");
  console.log("Dependencies & build artifacts: node_modules, dist, .next excluded");

  if (findings.length > 0) {
    console.error(`\nVIOLATIONS FOUND (${findings.length}):`);
    for (const f of findings) {
      // SECURITY GUARDRAIL: Do not print matched secret values! Print only file, line, and ruleId
      console.error(`- [${f.ruleId}] ${f.file}:${f.line} -> ${f.description} [MATCH REDACTED]`);
    }
    process.exit(1);
  } else {
    console.log("\nPASS: No plaintext leakage or secret exposure patterns detected.");
    process.exit(0);
  }
}
