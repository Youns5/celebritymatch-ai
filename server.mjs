import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8000);
const DB_PATH = process.env.CELEBRITY_DB || path.join(__dirname, "data", "celebritymatch.sqlite");
const IMPORT_TARGET = Number(process.env.IMPORT_TARGET || 1000);
if (!Number.isSafeInteger(IMPORT_TARGET) || IMPORT_TARGET < 1) {
  throw new Error("IMPORT_TARGET doit être un entier positif");
}
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS personalities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  internal_id TEXT UNIQUE NOT NULL,
  wikidata_id TEXT UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT,
  country TEXT,
  birth_date TEXT,
  death_date TEXT,
  wikipedia_url TEXT,
  status TEXT NOT NULL DEFAULT 'discovered',
  source TEXT NOT NULL,
  discovered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS portraits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES personalities(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  source_file_id TEXT,
  image_url TEXT,
  page_url TEXT,
  author TEXT,
  license_name TEXT,
  license_url TEXT,
  attribution TEXT,
  width INTEGER,
  height INTEGER,
  sha256 TEXT,
  quality_status TEXT NOT NULL DEFAULT 'candidate',
  validation_status TEXT NOT NULL DEFAULT 'pending',
  rejected_reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(person_id, source_file_id)
);
CREATE TABLE IF NOT EXISTS descriptors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  portrait_id INTEGER UNIQUE NOT NULL REFERENCES portraits(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES personalities(id) ON DELETE CASCADE,
  descriptor_json TEXT NOT NULL,
  model_name TEXT NOT NULL,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'valid',
  generated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS import_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'paused',
  cursor TEXT,
  imported_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS import_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER REFERENCES import_jobs(id) ON DELETE CASCADE,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_person_status ON personalities(status);
CREATE INDEX IF NOT EXISTS idx_portrait_person ON portraits(person_id);
CREATE INDEX IF NOT EXISTS idx_descriptor_person ON descriptors(person_id);
`);

function json(res, status, value) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(value));
}

const root = __dirname;
let importProcess = null;
let importPaused = false;

function setLatestImportStatus(status) {
  db.prepare(`UPDATE import_jobs SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=(SELECT id FROM import_jobs ORDER BY id DESC LIMIT 1)`).run(status);
}

function startImport() {
  importPaused = false;
  const stages = [
    { file: "import-sparql-bulk.mjs", env: { MAX_PEOPLE: String(IMPORT_TARGET), IMPORT_PIPELINE: "1" } },
    { file: "enrich-portraits.mjs", env: { LIMIT: String(IMPORT_TARGET) } },
    { file: "generate-descriptors.mjs", env: { COUNT: String(IMPORT_TARGET) } },
  ];
  let stageIndex = 0;
  let failed = false;

  const runNextStage = () => {
    if (importPaused) {
      setLatestImportStatus("paused");
      return;
    }
    if (stageIndex >= stages.length) {
      importProcess = null;
      setLatestImportStatus("completed");
      return;
    }

    setLatestImportStatus("running");
    const stage = stages[stageIndex++];
    const child = spawn(process.execPath, [path.join(root, "tools", stage.file)], {
      cwd: root,
      env: { ...process.env, ...stage.env },
      stdio: "ignore",
    });
    importProcess = child;
    child.on("error", error => {
      failed = true;
      if (importProcess === child) importProcess = null;
      console.error(`Échec de l'étape ${stage.file} : ${error.message}`);
      setLatestImportStatus("failed");
    });
    child.on("exit", code => {
      if (importProcess === child) importProcess = null;
      if (failed) return;
      if (importPaused) {
        setLatestImportStatus("paused");
      } else if (code !== 0) {
        setLatestImportStatus("failed");
      } else {
        runNextStage();
      }
    });
  };

  runNextStage();
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
};

const statements = {
  stats: db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM personalities) AS personalities_discovered,
      (SELECT COUNT(*) FROM personalities WHERE status='validated') AS personalities_validated,
      (SELECT COUNT(*) FROM personalities p WHERE EXISTS (
        SELECT 1 FROM portraits po WHERE po.person_id=p.id AND po.validation_status='validated'
      ) AND EXISTS (
        SELECT 1 FROM descriptors d WHERE d.person_id=p.id AND d.status='valid'
      )) AS personalities_exploitable,
      (SELECT COUNT(*) FROM portraits) AS portraits_found,
      (SELECT COUNT(*) FROM portraits WHERE validation_status='validated') AS portraits_validated,
      (SELECT COUNT(*) FROM portraits WHERE validation_status='rejected') AS portraits_rejected,
      (SELECT COUNT(*) FROM portraits WHERE validation_status='enriched') AS portraits_enriched,
      (SELECT COUNT(*) FROM descriptors WHERE status='valid') AS descriptors_generated
  `),
  categories: db.prepare(`SELECT COALESCE(category,'Non catégorisée') category, COUNT(*) count FROM personalities GROUP BY category ORDER BY count DESC LIMIT 100`),
  sources: db.prepare(`SELECT source, COUNT(*) count FROM personalities GROUP BY source ORDER BY count DESC`),
  jobs: db.prepare(`SELECT * FROM import_jobs ORDER BY updated_at DESC LIMIT 20`),
};

function apiStats() {
  return {
    ...statements.stats.get(),
    categories: statements.categories.all(),
    sources: statements.sources.all(),
    jobs: statements.jobs.all(),
  };
}

/** Recherche de personnalités par nom (préfixe), avec état et portrait. */
function apiSearchPeople(q, limit) {
  const term = `%${String(q).trim().replace(/[%_]/g, "")}%`;
  return db.prepare(`
    SELECT p.internal_id, p.wikidata_id, p.name, p.description, p.category,
           p.wikipedia_url, p.sitelinks, p.status,
           po.image_url, po.license_name, po.page_url,
           (SELECT COUNT(*) FROM descriptors d WHERE d.person_id=p.id AND d.status='valid') AS descriptors
    FROM personalities p
    LEFT JOIN portraits po ON po.person_id = p.id AND po.source='wikidata-p18'
    WHERE p.name LIKE @term COLLATE NOCASE
    ORDER BY COALESCE(p.sitelinks,0) DESC, p.name ASC
    LIMIT @limit
  `).all({ term, limit: Math.min(50, Math.max(1, limit || 20)) });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 5 * 1024 * 1024) reject(new Error("Corps JSON trop volumineux"));
    });
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error("JSON invalide")); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (url.pathname === "/api/admin/stats") return json(res, 200, apiStats());
  if (url.pathname === "/api/search") {
    const q = url.searchParams.get("q") || "";
    const limit = Number(url.searchParams.get("limit") || 20);
    if (q.trim().length < 2) return json(res, 400, { error: "Requête trop courte (min. 2 caractères)" });
    return json(res, 200, apiSearchPeople(q, limit));
  }
  if (url.pathname === "/api/admin/rebuild-export") {
    const rows = db.prepare(`
      SELECT p.internal_id,p.name,p.category,p.description,p.wikidata_id,
             group_concat(po.page_url) AS source_pages
      FROM personalities p
      LEFT JOIN portraits po ON po.person_id=p.id AND po.validation_status='validated'
      LEFT JOIN descriptors d ON d.person_id=p.id AND d.status='valid'
      WHERE d.id IS NOT NULL
      GROUP BY p.id
      ORDER BY p.name
    `).all();
    return json(res, 200, rows);
  }
  if (url.pathname === "/api/database/celebrities") {
    const people = db.prepare(`
      SELECT DISTINCT p.id,p.internal_id,p.name,p.category,p.description
      FROM personalities p
      JOIN descriptors d ON d.person_id=p.id AND d.status='valid'
      JOIN portraits po ON po.id=d.portrait_id AND po.validation_status='validated'
      ORDER BY p.name
    `).all();
    const output = people.map(person => {
      const descriptors = db.prepare(`
        SELECT d.descriptor_json,d.model_name,d.model_version,po.image_url,po.page_url,po.author,po.license_name
        FROM descriptors d JOIN portraits po ON po.id=d.portrait_id
        WHERE d.person_id=? AND d.status='valid' AND po.validation_status='validated'
        ORDER BY d.generated_at
      `).all(person.id);
      return {
        id: person.internal_id,
        name: person.name,
        category: person.category || "Personnalité publique",
        description: person.description || "",
        model: descriptors[0]?.model_name || "face-api face-recognition-net 128d",
        modelVersion: descriptors[0]?.model_version || "1.7.13",
        image: descriptors[0]?.image_url || null,
        photos: descriptors.map(d => ({
          image: d.image_url,
          descriptionUrl: d.page_url,
          credit: d.author,
          license: d.license_name,
        })),
        descriptors: descriptors.map(d => JSON.parse(d.descriptor_json)),
        eyes: [],
      };
    });
    let bundled = [];
    try {
      bundled = JSON.parse(fs.readFileSync(path.join(root, "data", "celebrities.json"), "utf8"));
    } catch {
      bundled = [];
    }
    const ids = new Set(output.map(person => person.id));
    for (const person of bundled) if (!ids.has(person.id)) output.push(person);
    return json(res, 200, output);
  }
  if (url.pathname === "/api/personality" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      if (!body.internal_id || !body.name) return json(res, 400, { error: "internal_id et name sont requis" });
      const statement = db.prepare(`
        INSERT INTO personalities(internal_id,wikidata_id,name,description,category,country,birth_date,death_date,wikipedia_url,status,source,updated_at)
        VALUES(@internal_id,@wikidata_id,@name,@description,@category,@country,@birth_date,@death_date,@wikipedia_url,@status,@source,CURRENT_TIMESTAMP)
        ON CONFLICT(internal_id) DO UPDATE SET
          wikidata_id=COALESCE(excluded.wikidata_id,wikidata_id),
          name=excluded.name,description=excluded.description,category=excluded.category,
          country=excluded.country,birth_date=excluded.birth_date,death_date=excluded.death_date,
          wikipedia_url=excluded.wikipedia_url,status=excluded.status,source=excluded.source,
          updated_at=CURRENT_TIMESTAMP
      `);
      statement.run({
        internal_id: body.internal_id,
        wikidata_id: body.wikidata_id || null,
        name: body.name,
        description: body.description || null,
        category: body.category || "Personnalité publique",
        country: body.country || null,
        birth_date: body.birth_date || null,
        death_date: body.death_date || null,
        wikipedia_url: body.wikipedia_url || null,
        status: body.status || "discovered",
        source: body.source || "manual",
      });
      return json(res, 200, { ok: true });
    } catch (error) { return json(res, 400, { error: error.message }); }
  }
  if (url.pathname === "/api/portrait" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      if (!body.person_internal_id || !body.source_file_id) return json(res, 400, { error: "person_internal_id et source_file_id sont requis" });
      const person = db.prepare(`SELECT id FROM personalities WHERE internal_id=?`).get(body.person_internal_id);
      if (!person) return json(res, 404, { error: "Personnalité introuvable" });
      db.prepare(`
        INSERT INTO portraits(person_id,source,source_file_id,image_url,page_url,author,license_name,license_url,attribution,width,height,sha256,quality_status,validation_status,rejected_reason)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(person_id,source_file_id) DO UPDATE SET
          image_url=excluded.image_url,page_url=excluded.page_url,author=excluded.author,
          license_name=excluded.license_name,license_url=excluded.license_url,attribution=excluded.attribution,
          width=excluded.width,height=excluded.height,sha256=excluded.sha256,
          quality_status=excluded.quality_status,validation_status=excluded.validation_status,rejected_reason=excluded.rejected_reason
      `).run(
        person.id, body.source || "wikimedia-commons", body.source_file_id,
        body.image_url || null, body.page_url || null, body.author || null,
        body.license_name || null, body.license_url || null, body.attribution || null,
        body.width || null, body.height || null, body.sha256 || null,
        body.quality_status || "candidate", body.validation_status || "pending",
        body.rejected_reason || null,
      );
      return json(res, 200, { ok: true });
    } catch (error) { return json(res, 400, { error: error.message }); }
  }
  if (url.pathname === "/api/descriptor" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      if (!body.person_internal_id || !body.source_file_id || !Array.isArray(body.descriptor) || body.descriptor.length !== 128) {
        return json(res, 400, { error: "Descriptor 128D, personne et portrait requis" });
      }
      const person = db.prepare(`SELECT id FROM personalities WHERE internal_id=?`).get(body.person_internal_id);
      if (!person) return json(res, 404, { error: "Personnalité introuvable" });
      const portrait = db.prepare(`SELECT id FROM portraits WHERE person_id=? AND source_file_id=?`).get(person.id, body.source_file_id);
      if (!portrait) return json(res, 404, { error: "Portrait introuvable" });
      db.prepare(`
        INSERT INTO descriptors(portrait_id,person_id,descriptor_json,model_name,model_version,status,generated_at)
        VALUES(?,?,?,?,?,'valid',CURRENT_TIMESTAMP)
        ON CONFLICT(portrait_id) DO UPDATE SET descriptor_json=excluded.descriptor_json,
          model_name=excluded.model_name,model_version=excluded.model_version,status='valid',generated_at=CURRENT_TIMESTAMP
      `).run(portrait.id, person.id, JSON.stringify(body.descriptor), body.model_name || "face-api", body.model_version || "1.7.13");
      db.prepare(`UPDATE portraits SET validation_status='validated',quality_status='validated' WHERE id=?`).run(portrait.id);
      db.prepare(`UPDATE personalities SET status='validated',updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(person.id);
      return json(res, 200, { ok: true });
    } catch (error) { return json(res, 400, { error: error.message }); }
  }
  if (url.pathname === "/api/import/start" && req.method === "POST") {
    if (importProcess) return json(res, 409, { error: "Un import est déjà en cours" });
    const count = db.prepare(`SELECT COUNT(*) AS count FROM personalities`).get().count;
    if (count >= IMPORT_TARGET) return json(res, 409, { error: `La cible de ${IMPORT_TARGET} personnalités est déjà atteinte` });
    startImport();
    return json(res, 202, { ok: true, status: "running", target: IMPORT_TARGET });
  }
  if (url.pathname === "/api/import/pause" && req.method === "POST") {
    if (!importProcess) return json(res, 409, { error: "Aucun import en cours" });
    importPaused = true;
    importProcess.kill("SIGTERM");
    return json(res, 202, { ok: true, status: "pausing" });
  }
  if (url.pathname === "/api/import/resume" && req.method === "POST") {
    if (importProcess) return json(res, 409, { error: "Un import est déjà en cours" });
    const job = db.prepare(`SELECT * FROM import_jobs ORDER BY id DESC LIMIT 1`).get();
    if (!job) return json(res, 404, { error: "Aucun job d'importation" });
    if (job.status === "completed") return json(res, 409, { error: "L'import et la préparation sont déjà terminés" });
    startImport();
    return json(res, 202, { ok: true, status: "running", cursor: job.cursor, source: job.source, target: IMPORT_TARGET });
  }

  const requested = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname).replace(/^\/+/, "");
  const filePath = path.normalize(path.join(root, requested));
  if (!filePath.startsWith(root)) return json(res, 403, { error: "Chemin interdit" });
  fs.stat(filePath, (error, stat) => {
    if (error || !stat.isFile()) return json(res, 404, { error: "Ressource introuvable" });
    res.writeHead(200, {
      "content-type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-cache",
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

if (process.env.NODE_ENV !== "test") {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`CelebrityMatch AI disponible sur http://127.0.0.1:${PORT}`);
  });
}

export { db, server };
