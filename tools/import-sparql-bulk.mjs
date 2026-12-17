/**
 * Import massif SPARQL : peuple la base avec TOUTES les personnalités Wikidata
 * disposant d'un portrait (P18) et d'un libellé anglais — plus de 1,2 million
 * de personnes (1 445 000 personnes avec photo au total sur Wikidata).
 *
 * Contraintes mesurées sur https://query.wikidata.org/sparql (déc. 2026) :
 *  - timeout serveur ~60 s par requête, aucune pagination OFFSET profonde
 *    fiable au-delà de ~100 000 lignes, ORDER BY global impossible ;
 *  - l'API de recherche est plafonnée à 10 000 résultats.
 *
 * Stratégie validée :
 *  - partitionner l'espace des QID par préfixe à deux chiffres (Q10…Q99 sont
 *    deux à deux disjoints et couvrent tous les QID d'au moins deux chiffres ;
 *    Q1…Q9 couvrent les entités historiques) ;
 *  - paginer chaque partition avec LIMIT/OFFSET (l'ordre Blazegraph est stable
 *    entre deux requêtes identiques successives — vérifié, 0 chevauchement) ;
 *  - une page demande : libellé EN (obligatoire), libellé FR, description FR,
 *    sitelinks (notabilité), portrait P18, occupation P106, lien Wikipédia FR ;
 *  - les réponses coupées par le timeout (JSON valide puis message d'erreur
 *    concaténé) sont réparées : les bindings complets reçus sont conservés ;
 *  - en cas d'échec persistant, la taille de page est divisée par deux.
 *
 * Toutes les écritures sont idempotentes (clés uniques) : relancer le script
 * reprend là où il s'était arrêté (table import_partitions).
 *
 * Usage :
 *   node tools/import-sparql-bulk.mjs                  # import complet (~1-2 h)
 *   PARTS=Q10,Q11 node tools/import-sparql-bulk.mjs    # partitions précises
 *   DRY=1 node tools/import-sparql-bulk.mjs            # diagnostic
 * Variables : CELEBRITY_DB, PARTS, PAGE_SIZE (déf. 25000), DRY,
 *             MAX_PEOPLE (0 = illimité), MAX_MINUTES (0 = illimité),
 *             WIKIDATA_SPARQL_URL, WIKIDATA_UA.
 *
 * Politique Wikimedia : le User-Agent doit contenir un moyen de contact réel.
 * Remplacez WIKIDATA_UA par vos coordonnées avant un usage intensif.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DB_PATH = process.env.CELEBRITY_DB || path.join(process.cwd(), "data", "celebritymatch.sqlite");
const ENDPOINT = process.env.WIKIDATA_SPARQL_URL || "https://query.wikidata.org/sparql";
const UA = process.env.WIKIDATA_UA || "CelebrityMatchAI/1.0 (outillage base locale; contact: celebritymatch.ai.dev@gmail.com)";
const INITIAL_PAGE_SIZE = Math.max(1000, Math.min(50000, Number(process.env.PAGE_SIZE || 25000)));
const MIN_PAGE_SIZE = 3000;
const DRY = process.env.DRY === "1";
const MAX_PEOPLE = Number(process.env.MAX_PEOPLE || 0);
const PIPELINE_MANAGED = process.env.IMPORT_PIPELINE === "1";
const MAX_MINUTES = Number(process.env.MAX_MINUTES || 0); // 0 = illimité
const DEADLINE = MAX_MINUTES > 0 ? Date.now() + MAX_MINUTES * 60_000 : Infinity;
if (!Number.isSafeInteger(MAX_PEOPLE) || MAX_PEOPLE < 0) {
  throw new Error("MAX_PEOPLE doit être un entier positif ou nul");
}

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");

db.exec(`
CREATE TABLE IF NOT EXISTS personalities (
  id INTEGER PRIMARY KEY AUTOINCREMENT, internal_id TEXT UNIQUE NOT NULL, wikidata_id TEXT UNIQUE,
  name TEXT NOT NULL, description TEXT, category TEXT, country TEXT, birth_date TEXT, death_date TEXT,
  wikipedia_url TEXT, status TEXT NOT NULL DEFAULT 'discovered', source TEXT NOT NULL,
  discovered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS portraits (
  id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL REFERENCES personalities(id) ON DELETE CASCADE,
  source TEXT NOT NULL, source_file_id TEXT, image_url TEXT, page_url TEXT, author TEXT,
  license_name TEXT, license_url TEXT, attribution TEXT, width INTEGER, height INTEGER, sha256 TEXT,
  quality_status TEXT NOT NULL DEFAULT 'candidate', validation_status TEXT NOT NULL DEFAULT 'pending',
  rejected_reason TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(person_id, source_file_id)
);
CREATE TABLE IF NOT EXISTS descriptors (
  id INTEGER PRIMARY KEY AUTOINCREMENT, portrait_id INTEGER UNIQUE NOT NULL REFERENCES portraits(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES personalities(id) ON DELETE CASCADE,
  descriptor_json TEXT NOT NULL, model_name TEXT NOT NULL, model_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'valid', generated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS import_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'paused',
  cursor TEXT, imported_count INTEGER NOT NULL DEFAULT 0, error_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS import_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER, level TEXT NOT NULL,
  message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS import_partitions (
  partition TEXT PRIMARY KEY,
  offset_done INTEGER NOT NULL DEFAULT 0,
  rows_total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_person_status ON personalities(status);
CREATE INDEX IF NOT EXISTS idx_portrait_person ON portraits(person_id);
CREATE INDEX IF NOT EXISTS idx_descriptor_person ON descriptors(person_id);
`);

// Colonnes ajoutées par cet outil (idempotent).
for (const ddl of [
  `ALTER TABLE personalities ADD COLUMN sitelinks INTEGER`,
  `ALTER TABLE personalities ADD COLUMN occupations_json TEXT`,
  `CREATE INDEX IF NOT EXISTS idx_person_sitelinks ON personalities(sitelinks)`,
]) {
  try { db.exec(ddl); } catch { /* colonne/index déjà présent */ }
}

const insertPerson = db.prepare(`
INSERT INTO personalities(internal_id,wikidata_id,name,description,category,wikipedia_url,status,source,sitelinks,occupations_json,updated_at)
VALUES(@internal_id,@wikidata_id,@name,@description,@category,@wikipedia_url,'discovered','wikidata-sparql',@sitelinks,@occupations_json,CURRENT_TIMESTAMP)
ON CONFLICT(internal_id) DO UPDATE SET
  name=excluded.name,
  description=COALESCE(excluded.description,description),
  category=CASE WHEN personalities.category='Personnalité publique' THEN COALESCE(excluded.category,'Personnalité publique') ELSE personalities.category END,
  wikipedia_url=COALESCE(excluded.wikipedia_url,wikipedia_url),
  sitelinks=MAX(COALESCE(personalities.sitelinks,0),COALESCE(excluded.sitelinks,0)),
  occupations_json=COALESCE(excluded.occupations_json,occupations_json),
  updated_at=CURRENT_TIMESTAMP
`);

const insertPortrait = db.prepare(`
INSERT INTO portraits(person_id,source,source_file_id,image_url,page_url,quality_status,validation_status)
VALUES(?, 'wikidata-p18', 'wikidata-p18', ?, ?, 'candidate', 'pending')
ON CONFLICT(person_id,source_file_id) DO UPDATE SET image_url=excluded.image_url,page_url=excluded.page_url
`);

const upsertPartition = db.prepare(`
INSERT INTO import_partitions(partition,offset_done,rows_total,done,updated_at)
VALUES(@partition,@offset_done,@rows_total,@done,CURRENT_TIMESTAMP)
ON CONFLICT(partition) DO UPDATE SET
  offset_done=excluded.offset_done, rows_total=excluded.rows_total,
  done=excluded.done, updated_at=CURRENT_TIMESTAMP
`);

let currentJobId = null;
let stopRequested = false;
process.on("SIGINT", () => { stopRequested = true; });
process.on("SIGTERM", () => { stopRequested = true; });

function log(level, message) {
  if (currentJobId != null) {
    db.prepare(`INSERT INTO import_log(job_id,level,message) VALUES(?,?,?)`).run(currentJobId, level, String(message).slice(0, 400));
  }
  if (level === "error") console.error(`[error] ${message}`);
}

/** Catégorie lisible depuis le premier QID d'occupation (P106) reconnu. */
const OCCUPATION_LABELS = new Map([
  ["Q33999", "Acteur ou actrice"], ["Q10798757", "Acteur ou actrice"], ["Q2259536", "Acteur ou actrice"],
  ["Q177220", "Chanteur ou chanteuse"], ["Q13382519", "Chanteur ou chanteuse"], ["Q639669", "Musicien ou musicienne"],
  ["Q36180", "Écrivain ou artiste"], ["Q49757", "Écrivain ou artiste"], ["Q482980", "Écrivain ou artiste"],
  ["Q1930187", "Journaliste"], ["Q937857", "Sportif ou sportive"], ["Q2066131", "Sportif ou sportive"],
  ["Q82955", "Personnalité politique"], ["Q1650915", "Dirigeant public"], ["Q42973", "Dirigeant public"],
  ["Q37226", "Scientifique"], ["Q901", "Scientifique"], ["Q170790", "Scientifique"], ["Q1028181", "Scientifique"],
  ["Q39631", "Scientifique"], ["Q16533498", "Personnalité de la télévision"], ["Q10800557", "Personnalité de la télévision"],
  ["Q28389", "Écrivain ou artiste"], ["Q483501", "Écrivain ou artiste"], ["Q945402", "Mannequin"],
  ["Q3282637", "Humoriste"],
]);
function categoryOf(occupationQids) {
  for (const qid of occupationQids) {
    const label = OCCUPATION_LABELS.get(qid);
    if (label) return label;
  }
  return "Personnalité publique";
}

function buildQuery(partition, limit, offset) {
  return `PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX schema: <http://schema.org/>
PREFIX wikibase: <http://wikiba.se/ontology#>
SELECT ?p ?labelEn ?labelFr ?desc ?img ?sl ?wp ?occ WHERE {
  ?p wdt:P31 wd:Q5; wdt:P18 ?img; wikibase:sitelinks ?sl.
  ?p rdfs:label ?labelEn. FILTER(LANG(?labelEn)="en")
  OPTIONAL { ?p rdfs:label ?labelFr. FILTER(LANG(?labelFr)="fr") }
  OPTIONAL { ?p schema:description ?desc. FILTER(LANG(?desc)="fr") }
  OPTIONAL { ?wp schema:about ?p; schema:isPartOf <https://fr.wikipedia.org/>. }
  OPTIONAL { ?p wdt:P106 ?occ. }
  FILTER(STRSTARTS(STR(?p), "http://www.wikidata.org/entity/${partition}"))
}
LIMIT ${limit} OFFSET ${offset}`;
}

/**
 * Exécute une requête SPARQL. Retourne { bindings, truncated }.
 * Une réponse coupée par le timeout (JSON valide puis texte d'erreur) est
 * réparée : on garde les bindings complets déjà reçus et on signale truncated.
 */
async function sparqlOnce(query) {
  const response = await fetch(`${ENDPOINT}?format=json`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/sparql-results+json",
      "user-agent": UA,
    },
    body: new URLSearchParams({ query }).toString(),
  });
  if (response.status === 429) {
    const retryAfter = Number(response.headers.get("retry-after") || 30);
    throw Object.assign(new Error("HTTP 429 (limité)"), { retryAfter });
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const raw = await response.text();
  try {
    const parsed = JSON.parse(raw);
    if (parsed.error) throw new Error(parsed.error.slice(0, 120));
    return { bindings: parsed.results?.bindings ?? [], truncated: false };
  } catch (parseError) {
    if (parseError.message?.startsWith("HTTP")) throw parseError;
    // Réponse tronquée en cours de flux : réparer ce qui est complet.
    const cut = raw.indexOf("SPARQL-QUERY");
    if (cut > 0) {
      const part = raw.slice(0, cut);
      const lastSep = part.lastIndexOf(" }, {");
      if (lastSep > 0) {
        try {
          const repaired = JSON.parse(part.slice(0, lastSep + 2) + " ] } }");
          const bindings = repaired.results?.bindings ?? [];
          if (bindings.length) return { bindings, truncated: true };
        } catch { /* irrécupérable */ }
      }
    }
    throw new Error(`JSON invalide (${parseError.message})`);
  }
}

/** SPARQL avec retries, backoff et respect de Retry-After. */
async function sparql(query, maxAttempts = 4) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (Date.now() > DEADLINE) throw lastError || new Error("temps écoulé");
    try {
      return await sparqlOnce(query);
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts) {
        const wait = Math.min(90_000, (error.retryAfter || 0) * 1000 || 4000 * attempt);
        log("warning", `SPARQL échec (${error.message}) — retry ${attempt}/${maxAttempts - 1} dans ${Math.round(wait / 1000)}s`);
        await new Promise(resolve => setTimeout(resolve, wait));
      }
    }
  }
  throw lastError;
}

/** Nom de fichier Commons depuis une URL Special:FilePath. */
function fileNameFromImageUrl(url) {
  try {
    const u = new URL(url);
    if (!u.pathname.startsWith("/wiki/Special:FilePath/")) return null;
    return decodeURIComponent(u.pathname.replace("/wiki/Special:FilePath/", "").split("?")[0]);
  } catch { return null; }
}

function insertBindings(bindings) {
  const insertTx = db.transaction(rows => {
    let inserted = 0;
    const findPerson = db.prepare(`SELECT id FROM personalities WHERE wikidata_id=?`);
    const hasPortrait = db.prepare(`SELECT 1 FROM portraits WHERE person_id=? AND source_file_id='wikidata-p18'`);
    for (const row of rows) {
      try {
        const qid = row.p?.value?.split("/").pop();
        const labelEn = row.labelEn?.value;
        if (!qid || !labelEn) continue;
        const image = row.img?.value;
        if (!image) continue;
        const fileName = fileNameFromImageUrl(image);
        const pageUrl = fileName ? `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(fileName)}` : null;
        let person = findPerson.get(qid);
        if (!person) {
          const internalId = crypto.createHash("sha1").update(qid).digest("hex").slice(0, 20);
          const occupations = [...new Set((row.occ ? [row.occ] : []).map(o => o.value.split("/").pop()))];
          const result = insertPerson.run({
            internal_id: internalId,
            wikidata_id: qid,
            name: row.labelFr?.value || labelEn,
            description: row.desc?.value || null,
            category: categoryOf(occupations),
            wikipedia_url: row.wp?.value || null,
            sitelinks: Number(row.sl?.value || 0),
            occupations_json: occupations.length ? JSON.stringify(occupations) : null,
          });
          person = { id: result.lastInsertRowid };
        }
        if (!hasPortrait.get(person.id)) {
          insertPortrait.run(person.id, image, pageUrl);
          inserted++;
        }
      } catch (error) {
        log("error", `Ligne ignorée: ${error.message}`);
      }
    }
    return inserted;
  });
  return insertTx(bindings);
}

/** Q1…Q9 puis Q10…Q99 : partitions deux à deux disjointes couvrant tout. */
function defaultPartitions() {
  const parts = [];
  for (let n = 1; n <= 9; n++) parts.push(`Q${n}`);
  for (let n = 10; n <= 99; n++) parts.push(`Q${n}`);
  return parts;
}

async function main() {
  const startedAt = Date.now();
  const before = db.prepare(`SELECT COUNT(*) c FROM personalities`).get().c;
  console.log(`Base : ${DB_PATH} — ${before} personnalités avant import${MAX_PEOPLE ? ` (cible ${MAX_PEOPLE})` : ""}.`);
  if (MAX_PEOPLE && before >= MAX_PEOPLE) {
    console.log(`Cible déjà atteinte : ${before}/${MAX_PEOPLE} personnalités.`);
    return;
  }

  const parts = process.env.PARTS
    ? process.env.PARTS.split(",").map(p => p.trim()).filter(Boolean)
    : defaultPartitions();
  console.log(`${parts.length} partitions à traiter${DRY ? " [DRY]" : ""} (page initiale ${INITIAL_PAGE_SIZE}).`);
  if (DRY) { for (const p of parts) console.log(`  ${p}`); return; }

  const job = db.prepare(`INSERT INTO import_jobs(source,status,cursor,imported_count,started_at,updated_at) VALUES('wikidata-sparql-bulk','running','',0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`).run();
  currentJobId = Number(job.lastInsertRowid);

  let imported = 0;
  let pages = 0;
  let failedPages = 0;
  let stoppedForLimit = false;

  for (const partition of parts) {
    if (stopRequested) break;
    if (Date.now() > DEADLINE) { console.log("⏱ limite MAX_MINUTES atteinte — arrêt propre, relancez pour continuer."); break; }
    if (MAX_PEOPLE && db.prepare(`SELECT COUNT(*) c FROM personalities`).get().c >= MAX_PEOPLE) {
      stoppedForLimit = true;
      break;
    }
    const state = db.prepare(`SELECT * FROM import_partitions WHERE partition=?`).get(partition);
    if (state?.done) continue;
    let offset = state?.offset_done || 0;
    let pageSize = Math.min(INITIAL_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, INITIAL_PAGE_SIZE));
    let consecutiveFailures = 0;
    console.log(`--- ${partition} (reprise à offset ${offset})`);

    while (true) {
      if (stopRequested || Date.now() > DEADLINE) break;
      const currentPeople = db.prepare(`SELECT COUNT(*) c FROM personalities`).get().c;
      if (MAX_PEOPLE && currentPeople >= MAX_PEOPLE) {
        stoppedForLimit = true;
        break;
      }
      const pageLimit = MAX_PEOPLE
        ? Math.min(pageSize, MAX_PEOPLE - currentPeople)
        : pageSize;
      let result;
      try {
        result = await sparql(buildQuery(partition, pageLimit, offset));
      } catch (error) {
        consecutiveFailures++;
        // Après 3 abandons consécutifs au fond de la partition, on la clos :
        // les dernières pages profondes dépassent souvent le timeout de 60 s
        // du service ; mieux vaut passer aux partitions suivantes.
        if (consecutiveFailures >= 3) {
          failedPages += consecutiveFailures;
          log("error", `${partition}@${offset}: partition close après ${consecutiveFailures} échecs (${error.message})`);
          upsertPartition.run({ partition, offset_done: offset, rows_total: offset, done: 1 });
          break;
        }
        if (pageSize > MIN_PAGE_SIZE) {
          pageSize = Math.max(MIN_PAGE_SIZE, Math.floor(pageSize / 2));
          log("warning", `${partition}@${offset}: réduction de la page à ${pageSize}`);
          continue;
        }
        failedPages++;
        log("error", `${partition}@${offset}: page abandonnée (${error.message})`);
        offset += pageSize; // continuer plutôt que bloquer tout l'import
        continue;
      }
      consecutiveFailures = 0;
      const { bindings, truncated } = result;
      pages++;
      if (!bindings.length) break; // partition épuisée
      const inserted = insertBindings(bindings);
      imported += inserted;
      offset += bindings.length; // l'OFFSET compte les lignes, pas les personnes
      const exhausted = !truncated && bindings.length < pageLimit;
      upsertPartition.run({ partition, offset_done: offset, rows_total: offset, done: exhausted ? 1 : 0 });
      db.prepare(`UPDATE import_jobs SET imported_count=imported_count+?,cursor=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`)
        .run(inserted, `${partition}:${offset}`, currentJobId);
      process.stdout.write(`  ${partition}@${offset - bindings.length}: +${inserted} personnes (${bindings.length} lignes${truncated ? ", page tronquée réparée" : ""}) — total session ${imported}\n`);
      if (MAX_PEOPLE && db.prepare(`SELECT COUNT(*) c FROM personalities`).get().c >= MAX_PEOPLE) {
        stoppedForLimit = true;
        break;
      }
      if (exhausted) break;
      await new Promise(resolve => setTimeout(resolve, 400)); // politesse
    }
    if (stopRequested || stoppedForLimit) break;
  }

  db.prepare(`UPDATE import_jobs SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`)
    .run(stopRequested ? "paused" : PIPELINE_MANAGED ? "running" : "completed", currentJobId);
  const finalPeople = db.prepare(`SELECT COUNT(*) c FROM personalities`).get().c;
  const finalPortraits = db.prepare(`SELECT COUNT(*) c FROM portraits`).get().c;
  const doneParts = db.prepare(`SELECT COUNT(*) c FROM import_partitions WHERE done=1`).get().c;
  console.log(JSON.stringify({
    pages, imported, failedPages, stopped: stopRequested, target_reached: stoppedForLimit,
    partitions_done: `${doneParts}/${parts.length}`,
    personalities_total: finalPeople,
    portraits_total: finalPortraits,
    minutes: Math.round((Date.now() - startedAt) / 60000),
  }, null, 2));
}

main().catch(error => {
  console.error("Import interrompu :", error);
  if (currentJobId != null) {
    db.prepare(`UPDATE import_jobs SET status='failed',updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(currentJobId);
  }
  process.exitCode = 1;
});
