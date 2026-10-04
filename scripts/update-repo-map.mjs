// scripts/update-repo-map.mjs
// Deterministic repository map generator for RakshaSetu
//
// SECURITY & PRIVACY RULE:
// The generated page must NOT contain any secret literal, any env value,
// or the removed hardcoded password string, and must not include a vulnerability list.

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const REPO_ROOT = path.resolve(".");
const OUTPUT_FILE = path.join(REPO_ROOT, "repo-map/index.html");

// 1. Git facts
const commitHash = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
const commitCount = parseInt(execSync("git rev-list --count HEAD", { encoding: "utf8" }).trim(), 10);
const generatedAt = execSync('git log -1 --format="%ci" HEAD', { encoding: "utf8" }).trim();

// Per-author commit count
const authorRaw = execSync("git shortlog -sn HEAD", { encoding: "utf8" }).trim();
const authorCommits = authorRaw
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const parts = line.trim().split(/\t+/);
    return { count: parseInt(parts[0], 10), name: parts[1] || "Unknown" };
  });

// Tracked files
const trackedFiles = execSync("git ls-files", { encoding: "utf8" })
  .trim()
  .split("\n")
  .filter(Boolean);

const totalTrackedFiles = trackedFiles.length;

// Identify top-level folders / root files
const topLevelPaths = Array.from(
  new Set(
    trackedFiles.map((f) => (f.includes("/") ? f.split("/")[0] : f))
  )
).sort();

const lastCommitPerTop = topLevelPaths.map((top) => {
  try {
    const log = execSync(`git log -1 --format="%h | %ci | %s" -- "${top}"`, { encoding: "utf8" }).trim();
    const [hash, date, ...msgParts] = log.split(" | ");
    return { path: top, hash: hash || "-", date: date || "-", message: msgParts.join(" | ") || "-" };
  } catch {
    return { path: top, hash: "-", date: "-", message: "-" };
  }
});

// File tree with collapsed mobile scaffold directories
const mobileScaffolds = [
  "mobile/android",
  "mobile/ios",
  "mobile/linux",
  "mobile/macos",
  "mobile/web",
  "mobile/windows"
];

const fileTree = {
  rootFiles: [],
  folders: {}
};

let accountedCount = 0;
const collapsedCounts = {};
mobileScaffolds.forEach((sc) => {
  collapsedCounts[sc] = 0;
});

for (const file of trackedFiles) {
  let isCollapsedScaffold = false;
  for (const sc of mobileScaffolds) {
    if (file.startsWith(sc + "/")) {
      isCollapsedScaffold = true;
      collapsedCounts[sc]++;
      accountedCount++;
      break;
    }
  }

  if (isCollapsedScaffold) continue;

  accountedCount++;
  if (!file.includes("/")) {
    fileTree.rootFiles.push(file);
  } else {
    const top = file.split("/")[0];
    if (!fileTree.folders[top]) {
      fileTree.folders[top] = [];
    }
    fileTree.folders[top].push(file);
  }
}

// 2. Parse REST Routes from backend
function parseRestRoutes() {
  const appPath = path.join(REPO_ROOT, "backend/src/app.ts");
  if (!fs.existsSync(appPath)) return [];

  const appContent = fs.readFileSync(appPath, "utf8");
  const routerFiles = {
    healthRouter: "backend/src/routes/health.routes.ts",
    authRouter: "backend/src/routes/auth.routes.ts",
    adminRouter: "backend/src/routes/admin.routes.ts",
    groupRouter: "backend/src/routes/group.routes.ts",
    auditRouter: "backend/src/routes/audit.routes.ts",
    prekeyRouter: "backend/src/routes/prekey.routes.ts",
    messageRouter: "backend/src/routes/message.routes.ts"
  };

  const mounts = [];
  for (const line of appContent.split("\n")) {
    const mWithPrefix = line.match(/app\.use\(["']([^"']+)["'],\s*(\w+)\)/);
    if (mWithPrefix) {
      mounts.push({ prefix: mWithPrefix[1], router: mWithPrefix[2] });
      continue;
    }
    const mRoot = line.match(/app\.use\((\w+)\)/);
    if (mRoot && routerFiles[mRoot[1]]) {
      mounts.push({ prefix: "", router: mRoot[1] });
    }
  }

  const routes = [];
  for (const { prefix, router } of mounts) {
    const filePath = routerFiles[router];
    if (!filePath || !fs.existsSync(path.join(REPO_ROOT, filePath))) continue;

    const content = fs.readFileSync(path.join(REPO_ROOT, filePath), "utf8");
    for (const line of content.split("\n")) {
      const routeMatch = line.match(/(?:router|\w+Router)\.(get|post|put|delete|patch)\(["']([^"']*)["']/i);
      if (routeMatch) {
        const method = routeMatch[1].toUpperCase();
        let rPath = (prefix + (routeMatch[2].startsWith("/") ? routeMatch[2] : "/" + routeMatch[2])).replace(/\/+/g, "/");
        if (rPath === "") rPath = "/";
        const hasAuth = line.includes("requireAuth") || content.includes("use(requireAuth");
        const hasAdmin = line.includes("requireRole") || content.includes('requireRole("ADMIN")');
        let authRequirement = "Public";
        if (hasAdmin) {
          authRequirement = "ADMIN (JWT)";
        } else if (hasAuth) {
          authRequirement = "USER / ADMIN (JWT)";
        }
        routes.push({
          method,
          path: rPath,
          auth: authRequirement,
          router,
          file: filePath
        });
      }
    }
  }
  return routes;
}

const restRoutes = parseRestRoutes();

// 3. Parse Prisma Schema for ER Diagram
function parsePrismaSchema() {
  const schemaPath = path.join(REPO_ROOT, "backend/prisma/schema.prisma");
  if (!fs.existsSync(schemaPath)) return { models: [], erDiagram: "" };

  const schema = fs.readFileSync(schemaPath, "utf8");
  const lines = schema.split("\n");
  const models = {};
  let currentModel = null;

  for (const line of lines) {
    const modelMatch = line.match(/^model\s+(\w+)\s+\{/);
    if (modelMatch) {
      currentModel = modelMatch[1];
      models[currentModel] = { fields: [], relations: [] };
      continue;
    }
    if (currentModel) {
      if (line.trim().startsWith("}")) {
        currentModel = null;
        continue;
      }
      const trimmed = line.trim();
      if (trimmed.startsWith("@@") || trimmed.startsWith("//") || !trimmed) continue;

      const parts = trimmed.split(/\s+/);
      const fieldName = parts[0];
      const fieldType = parts[1];

      if (fieldType.endsWith("[]")) {
        const target = fieldType.slice(0, -2);
        models[currentModel].relations.push({ field: fieldName, target, type: "many" });
      } else {
        const cleanType = fieldType.replace(/\?$/, "");
        const isPk = trimmed.includes("@id");
        const isUk = trimmed.includes("@unique");
        const isFk = trimmed.includes("@relation");
        models[currentModel].fields.push({
          name: fieldName,
          type: cleanType,
          pk: isPk,
          uk: isUk,
          fk: isFk
        });
      }
    }
  }

  // Build clean erDiagram
  const erLines = ["erDiagram"];
  // Relations
  erLines.push('  User ||--o{ VerificationRequest : "submits/reviews"');
  erLines.push('  User ||--o{ Group : "creates"');
  erLines.push('  User ||--o{ GroupMember : "belongs to"');
  erLines.push('  Group ||--o{ GroupMember : "has members"');
  erLines.push('  User ||--o{ Message : "sends/receives"');
  erLines.push('  Group ||--o{ Message : "contains"');
  erLines.push('  Message ||--o{ MessageDelivery : "delivers to"');
  erLines.push('  User ||--o{ MessageDelivery : "receives"');
  erLines.push('  User ||--o| SenderCounter : "maintains"');
  erLines.push('  User ||--o{ SignedPrekey : "publishes"');
  erLines.push('  User ||--o{ OneTimePrekey : "publishes"');
  erLines.push('  User ||--o{ AuditLog : "initiates"');
  erLines.push('  User ||--o{ RefreshToken : "holds"');

  for (const [modelName, info] of Object.entries(models)) {
    erLines.push(`  ${modelName} {`);
    for (const f of info.fields) {
      if (["User", "Group", "Message", "VerificationRequest", "SenderCounter", "AuditLog", "RefreshToken", "MessageDelivery", "SignedPrekey", "OneTimePrekey"].includes(f.type)) {
        continue;
      }
      let keyAttr = "";
      if (f.pk) keyAttr = "PK";
      else if (f.uk) keyAttr = "UK";
      erLines.push(`    ${f.type} ${f.name} ${keyAttr}`.trim());
    }
    erLines.push("  }");
  }

  return { models: Object.keys(models), erDiagram: erLines.join("\n") };
}

const prismaData = parsePrismaSchema();

// 4. Build Import Graphs for Backend and Dashboard
function buildImportGraph(baseDir, prefix = "") {
  const edges = [];
  const nodes = new Map();

  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith(".ts") || ent.name.endsWith(".tsx")) {
        const relSource = path.relative(REPO_ROOT, p);
        const sourceId = (prefix + relSource).replace(/[^a-zA-Z0-9]/g, "_");
        nodes.set(sourceId, relSource);

        const lines = fs.readFileSync(p, "utf8").split("\n");
        for (const line of lines) {
          const m = line.match(/from\s+["']([./][^"']+)["']/);
          if (m) {
            const importPath = m[1];
            const resolved = path.normalize(path.join(path.dirname(p), importPath));
            let targetFile = null;
            for (const ext of ["", ".ts", ".tsx", ".js", "/index.ts", "/index.tsx"]) {
              const cand = resolved.replace(/\.js$/, "") + ext;
              if (fs.existsSync(cand) && !fs.statSync(cand).isDirectory()) {
                targetFile = cand;
                break;
              }
            }
            if (targetFile) {
              const relTarget = path.relative(REPO_ROOT, targetFile);
              const targetId = (prefix + relTarget).replace(/[^a-zA-Z0-9]/g, "_");
              nodes.set(targetId, relTarget);
              edges.push(`${sourceId} --> ${targetId}`);
            }
          }
        }
      }
    }
  }
  walk(path.join(REPO_ROOT, baseDir));
  return { nodes, edges };
}

const backendGraph = buildImportGraph("backend/src", "b_");
const wsGatewayGraph = buildImportGraph("ws-gateway/src", "w_");
const dashboardGraph = buildImportGraph("dashboard/src", "d_");

function generateBackendMermaid() {
  const lines = ["graph TD"];
  lines.push('  subgraph "Backend API (backend/src)"');
  for (const [id, label] of backendGraph.nodes.entries()) {
    const cleanLabel = label.replace("backend/src/", "");
    lines.push(`    ${id}["${cleanLabel}"]`);
  }
  for (const edge of backendGraph.edges) {
    lines.push(`    ${edge}`);
  }
  lines.push("  end");

  if (wsGatewayGraph.nodes.size > 0) {
    lines.push('  subgraph "WebSocket Gateway (ws-gateway/src)"');
    for (const [id, label] of wsGatewayGraph.nodes.entries()) {
      const cleanLabel = label.replace("ws-gateway/src/", "");
      lines.push(`    ${id}["${cleanLabel}"]`);
    }
    for (const edge of wsGatewayGraph.edges) {
      lines.push(`    ${edge}`);
    }
    lines.push("  end");
  }

  return lines.join("\n");
}

function generateDashboardMermaid() {
  const lines = ["graph TD"];
  lines.push('  subgraph "Dashboard (dashboard/src)"');
  for (const [id, label] of dashboardGraph.nodes.entries()) {
    const cleanLabel = label.replace("dashboard/src/", "");
    lines.push(`    ${id}["${cleanLabel}"]`);
  }
  for (const edge of dashboardGraph.edges) {
    lines.push(`    ${edge}`);
  }
  lines.push("  end");
  return lines.join("\n");
}

const backendMermaid = generateBackendMermaid();
const dashboardMermaid = generateDashboardMermaid();

// 5. Checkable Rules and "Not implemented yet" status
const hasWsGateway = trackedFiles.some((f) => f.startsWith("ws-gateway/"));
const hasPrismaMigrations = trackedFiles.some((f) => f.startsWith("backend/prisma/migrations/"));
const migrationCount = trackedFiles.filter((f) => f.match(/backend\/prisma\/migrations\/[^/]+\/migration\.sql/)).length;
const hasDockerCompose = trackedFiles.includes("docker-compose.yml");

// Not implemented yet checks
const mobileLibFiles = trackedFiles.filter((f) => f.startsWith("mobile/lib/"));
const mobileHasMoreThanMain = mobileLibFiles.length > 1;

let flagSecurePresent = false;
try {
  const flagSecureGrep = execSync('git grep -n "FLAG_SECURE" mobile/android || true', { encoding: "utf8" }).trim();
  flagSecurePresent = flagSecureGrep.length > 0;
} catch {
  flagSecurePresent = false;
}

let wgConfPresent = false;
try {
  const wgFiles = execSync('git ls-files "*wg*.conf" || true', { encoding: "utf8" }).trim();
  wgConfPresent = wgFiles.length > 0;
} catch {
  wgConfPresent = false;
}

const notImplementedItems = [
  {
    feature: "Mobile App Business Logic & UI",
    rule: "mobile/lib has more than main.dart",
    implemented: mobileHasMoreThanMain,
    detail: mobileHasMoreThanMain
      ? `${mobileLibFiles.length} files present in mobile/lib/`
      : "Only initial scaffold main.dart is present"
  },
  {
    feature: "Android Screen Capture Prevention (DLP)",
    rule: "FLAG_SECURE string in mobile/android sources",
    implemented: flagSecurePresent,
    detail: flagSecurePresent
      ? "FLAG_SECURE found in native Android configuration"
      : "No FLAG_SECURE window flag found in mobile/android"
  },
  {
    feature: "WireGuard VPN Tunnel Profiles",
    rule: "wg*.conf present in repository",
    implemented: wgConfPresent,
    detail: wgConfPresent
      ? "WireGuard configuration files present"
      : "No WireGuard profile configurations found"
  }
];

// 6. Generate HTML
const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>RakshaSetu — Dynamic Repository Map</title>
  <script type="module">
    import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.esm.min.mjs';
    mermaid.initialize({
      startOnLoad: true,
      theme: 'dark',
      themeVariables: {
        darkMode: true,
        background: '#0f172a',
        primaryColor: '#1e293b',
        primaryTextColor: '#f8fafc',
        primaryBorderColor: '#3b82f6',
        lineColor: '#64748b',
        secondaryColor: '#334155',
        tertiaryColor: '#1e293b'
      }
    });
  </script>
  <style>
    :root {
      --bg: #0b0f19;
      --card-bg: #111827;
      --border: #1f2937;
      --text: #e5e7eb;
      --text-muted: #9ca3af;
      --accent: #3b82f6;
      --accent-hover: #60a5fa;
      --green: #10b981;
      --amber: #f59e0b;
      --red: #ef4444;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.6;
      padding: 2rem;
    }
    header {
      border-bottom: 1px solid var(--border);
      padding-bottom: 1.5rem;
      margin-bottom: 2rem;
    }
    h1 { font-size: 2rem; font-weight: 700; color: #fff; margin-bottom: 0.5rem; }
    .badge {
      display: inline-block;
      padding: 0.25rem 0.6rem;
      font-size: 0.75rem;
      font-weight: 600;
      border-radius: 9999px;
      margin-right: 0.5rem;
    }
    .badge-blue { background: #1e3a8a; color: #93c5fd; }
    .badge-green { background: #064e3b; color: #6ee7b7; }
    .badge-amber { background: #78350f; color: #fde68a; }
    .meta-bar {
      margin-top: 1rem;
      display: flex;
      flex-wrap: wrap;
      gap: 1.5rem;
      font-size: 0.875rem;
      color: var(--text-muted);
    }
    .meta-item strong { color: var(--text); }
    section {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 0.75rem;
      padding: 1.5rem;
      margin-bottom: 2rem;
    }
    h2 {
      font-size: 1.25rem;
      font-weight: 600;
      color: #f3f4f6;
      margin-bottom: 1rem;
      border-bottom: 1px solid var(--border);
      padding-bottom: 0.5rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.875rem;
      margin-top: 0.5rem;
    }
    th, td {
      padding: 0.75rem;
      text-align: left;
      border-bottom: 1px solid var(--border);
    }
    th {
      color: var(--text-muted);
      font-weight: 600;
      background: #182234;
    }
    tr:hover { background: #1a2234; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.8125rem;
      background: #1f2937;
      padding: 0.15rem 0.35rem;
      border-radius: 0.25rem;
      color: #93c5fd;
    }
    .method-badge {
      display: inline-block;
      padding: 0.15rem 0.45rem;
      font-size: 0.75rem;
      font-weight: 700;
      border-radius: 0.25rem;
      font-family: monospace;
    }
    .get { background: #065f46; color: #a7f3d0; }
    .post { background: #1e40af; color: #bfdbfe; }
    .delete { background: #991b1b; color: #fecaca; }
    .mermaid-box {
      background: #0d131f;
      padding: 1.5rem;
      border-radius: 0.5rem;
      overflow-x: auto;
      margin-top: 1rem;
      border: 1px solid var(--border);
    }
    .file-tree {
      font-family: monospace;
      font-size: 0.875rem;
    }
    .tree-folder {
      margin-bottom: 1rem;
    }
    .tree-folder-title {
      font-weight: bold;
      color: #60a5fa;
      margin-bottom: 0.25rem;
    }
    .tree-list {
      list-style: none;
      padding-left: 1.5rem;
    }
    .tree-list li {
      padding: 0.1rem 0;
      color: #cbd5e1;
    }
    .collapsed-badge {
      color: var(--amber);
      font-style: italic;
    }
  </style>
</head>
<body>
  <header>
    <h1>RakshaSetu Repository Architecture Map</h1>
    <p style="color: var(--text-muted);">
      Deterministic architectural inventory, dependency graphs, data models, and verified implementation status.
    </p>
    <div class="meta-bar">
      <div class="meta-item">Generated from commit: <code>${commitHash}</code></div>
      <div class="meta-item">Generated at: <strong>${generatedAt}</strong></div>
      <div class="meta-item">Total Commits: <strong>${commitCount}</strong></div>
      <div class="meta-item">Total Tracked Files: <strong>${totalTrackedFiles}</strong></div>
    </div>
  </header>

  <!-- High-Level Overview -->
  <section>
    <h2>Repository Architecture Overview</h2>
    <div class="mermaid-box">
      <pre class="mermaid">
graph TD
  Root["RakshaSetu Root"]
  Root --> Backend["backend/ (Express, Prisma, PostgreSQL)"]
  Root --> Dashboard["dashboard/ (React, Vite, Tailwind)"]
  Root --> WSGateway["ws-gateway/ (WebSocket Server, pg pool)"]
  Root --> Mobile["mobile/ (Flutter Client)"]
  Root --> DB["db/ (Schema proposals, ERD)"]
  Root --> Docs["docs/ (API & WS contracts)"]
  Backend --> DBPostgres["PostgreSQL (raksha_setu)"]
  WSGateway --> DBPostgres
  Dashboard --> Backend
  Mobile --> Backend
  Mobile --> WSGateway
      </pre>
    </div>
  </section>

  <!-- Git Activity & Authors -->
  <section>
    <h2>Git Telemetry & Authors</h2>
    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1.5rem;">
      <div>
        <h3 style="font-size: 1rem; margin-bottom: 0.5rem; color: #94a3b8;">Author Commit Distribution</h3>
        <table>
          <thead>
            <tr><th>Author</th><th>Commits</th></tr>
          </thead>
          <tbody>
            ${authorCommits.map((a) => `<tr><td>${a.name}</td><td><strong>${a.count}</strong></td></tr>`).join("")}
          </tbody>
        </table>
      </div>
      <div>
        <h3 style="font-size: 1rem; margin-bottom: 0.5rem; color: #94a3b8;">Last Commit per Top-Level Path</h3>
        <table>
          <thead>
            <tr><th>Path</th><th>Commit</th><th>Message</th></tr>
          </thead>
          <tbody>
            ${lastCommitPerTop
              .map(
                (c) => `<tr>
                  <td><code>${c.path}</code></td>
                  <td><code>${c.hash}</code></td>
                  <td style="max-width: 250px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${c.message}</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- Verified Subsystems -->
  <section>
    <h2>Subsystem Implementation Status (Automated Check Rules)</h2>
    <table>
      <thead>
        <tr><th>Subsystem</th><th>Detection Rule</th><th>Status</th><th>Details</th></tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>WebSocket Gateway</strong></td>
          <td><code>ws-gateway/</code> present in git files</td>
          <td><span class="badge ${hasWsGateway ? "badge-green" : "badge-amber"}">${hasWsGateway ? "PRESENT" : "MISSING"}</span></td>
          <td>Realtime duplex messaging server, connection registry, pg LISTEN/NOTIFY</td>
        </tr>
        <tr>
          <td><strong>Database Migrations</strong></td>
          <td><code>backend/prisma/migrations/</code> present in git</td>
          <td><span class="badge ${hasPrismaMigrations ? "badge-green" : "badge-amber"}">${hasPrismaMigrations ? "PRESENT" : "MISSING"}</span></td>
          <td>${migrationCount} migration(s) deployed: users, OTP, refresh tokens, group keys, gateway additive</td>
        </tr>
        <tr>
          <td><strong>Container Orchestration</strong></td>
          <td><code>docker-compose.yml</code> present</td>
          <td><span class="badge ${hasDockerCompose ? "badge-green" : "badge-amber"}">${hasDockerCompose ? "PRESENT" : "MISSING"}</span></td>
          <td>db (PostgreSQL 16) and backend service with healthcheck & 127.0.0.1 port binding</td>
        </tr>
      </tbody>
    </table>
  </section>

  <!-- Not Implemented Yet Section -->
  <section>
    <h2>Pending / Not Implemented Yet (Automated Presence Checks)</h2>
    <table>
      <thead>
        <tr><th>Feature Component</th><th>Verification Check</th><th>Status</th><th>Diagnostics</th></tr>
      </thead>
      <tbody>
        ${notImplementedItems
          .map(
            (item) => `<tr>
              <td><strong>${item.feature}</strong></td>
              <td><code>${item.rule}</code></td>
              <td><span class="badge ${item.implemented ? "badge-green" : "badge-amber"}">${item.implemented ? "IMPLEMENTED" : "PENDING"}</span></td>
              <td>${item.detail}</td>
            </tr>`
          )
          .join("")}
      </tbody>
    </table>
  </section>

  <!-- REST Routes -->
  <section>
    <h2>Backend REST API Routes (Parsed from Express Routers)</h2>
    <table>
      <thead>
        <tr><th>Method</th><th>Route</th><th>Authentication</th><th>Router File</th></tr>
      </thead>
      <tbody>
        ${restRoutes
          .map(
            (r) => `<tr>
              <td><span class="method-badge ${r.method.toLowerCase()}">${r.method}</span></td>
              <td><code>${r.path}</code></td>
              <td>${r.auth}</td>
              <td><code>${r.file}</code></td>
            </tr>`
          )
          .join("")}
      </tbody>
    </table>
  </section>

  <!-- Data Model ERD -->
  <section>
    <h2>Relational Data Model (${prismaData.models.length} Models from Prisma)</h2>
    <div class="mermaid-box">
      <pre class="mermaid">
${prismaData.erDiagram}
      </pre>
    </div>
  </section>

  <!-- Import Graphs -->
  <section>
    <h2>Backend & WebSocket Gateway Import Dependency Graph</h2>
    <div class="mermaid-box">
      <pre class="mermaid">
${backendMermaid}
      </pre>
    </div>
  </section>

  <section>
    <h2>Dashboard Component Import Dependency Graph</h2>
    <div class="mermaid-box">
      <pre class="mermaid">
${dashboardMermaid}
      </pre>
    </div>
  </section>

  <!-- Tracked File Tree -->
  <section>
    <h2>Tracked Files Inventory (${totalTrackedFiles} Files Accounted)</h2>
    <p style="color: var(--text-muted); font-size: 0.875rem; margin-bottom: 1rem;">
      Every tracked file in <code>git ls-files</code> is displayed. Mobile platform scaffolding boilerplate folders are collapsed to single nodes showing file count.
    </p>
    <div class="file-tree">
      <div class="tree-folder">
        <div class="tree-folder-title">Root Files (${fileTree.rootFiles.length})</div>
        <ul class="tree-list">
          ${fileTree.rootFiles.map((f) => `<li>${f}</li>`).join("")}
        </ul>
      </div>

      ${Object.entries(fileTree.folders)
        .map(
          ([folder, files]) => `
        <div class="tree-folder">
          <div class="tree-folder-title">${folder}/ (${files.length} individual files)</div>
          <ul class="tree-list">
            ${files.map((f) => `<li>${f}</li>`).join("")}
            ${
              folder === "mobile"
                ? mobileScaffolds
                    .map(
                      (sc) =>
                        `<li><span class="collapsed-badge">📁 ${sc}/ [${collapsedCounts[sc]} platform scaffold files collapsed]</span></li>`
                    )
                    .join("")
                : ""
            }
          </ul>
        </div>
      `
        )
        .join("")}
    </div>
  </section>
</body>
</html>
`;

fs.writeFileSync(OUTPUT_FILE, html, "utf8");
console.log(`Successfully generated repo-map/index.html`);
console.log(`Total git ls-files: ${totalTrackedFiles}`);
console.log(`Accounted in generator: ${accountedCount}`);
