import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DB_PATH = process.env.CELEBRITY_DB || path.join(process.cwd(), "data", "celebritymatch.sqlite");
const ENDPOINT = process.env.WIKIDATA_SPARQL_URL || "https://query.wikidata.org/sparql";
const LIMIT = Math.max(1, Number(process.env.IMPORT_LIMIT || 100));
const OFFSET = Math.max(0, Number(process.env.IMPORT_OFFSET || 0));
const FETCH_PORTRAITS = process.env.IMPORT_PORTRAITS !== "0";
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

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
  id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER REFERENCES import_jobs(id) ON DELETE CASCADE,
  level TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

const insertPerson = db.prepare(`
INSERT INTO personalities(internal_id,wikidata_id,name,description,category,country,birth_date,death_date,wikipedia_url,status,source,updated_at)
VALUES(@internal_id,@wikidata_id,@name,@description,@category,@country,@birth_date,@death_date,@wikipedia_url,'discovered','wikidata',CURRENT_TIMESTAMP)
ON CONFLICT(internal_id) DO UPDATE SET
 wikidata_id=COALESCE(excluded.wikidata_id,wikidata_id), name=excluded.name,
 description=COALESCE(excluded.description,description), country=COALESCE(excluded.country,country),
 birth_date=COALESCE(excluded.birth_date,birth_date), death_date=COALESCE(excluded.death_date,death_date),
 wikipedia_url=COALESCE(excluded.wikipedia_url,wikipedia_url), updated_at=CURRENT_TIMESTAMP
`);

const insertPortrait = db.prepare(`
INSERT INTO portraits(person_id,source,source_file_id,image_url,page_url,author,license_name,license_url,attribution,width,height,quality_status,validation_status)
VALUES(@person_id,'wikimedia-commons',@source_file_id,@image_url,@page_url,@author,@license_name,@license_url,@attribution,@width,@height,'candidate','pending')
ON CONFLICT(person_id,source_file_id) DO UPDATE SET image_url=excluded.image_url,page_url=excluded.page_url,
author=excluded.author,license_name=excluded.license_name,license_url=excluded.license_url,
attribution=excluded.attribution,width=excluded.width,height=excluded.height
`);

function categoryOf(person) {
  const occupations = (person.occupations?.value || "").split("|").filter(Boolean);
  const map = [
    ["actor", "Acteur ou actrice"], ["actress", "Acteur ou actrice"],
    ["singer", "Chanteur ou chanteuse"], ["musician", "Musicien ou musicienne"],
    ["athlete", "Sportif ou sportive"], ["football", "Sportif ou sportive"],
    ["politician", "Personnalité politique"], ["scientist", "Scientifique"],
    ["writer", "Écrivain ou artiste"], ["artist", "Écrivain ou artiste"],
    ["entrepreneur", "Dirigeant public"], ["business", "Dirigeant public"],
  ];
  const text = occupations.join(" ").toLower();
  for (const [key, category] of map) if (text.includes(key)) return category;
  return "Personnalité publique";
}

function licenseAllowed(info) {
  const license = (info.extmetadata?.LicenseShortName?.value || "").toLowerCase();
  const usage = (info.extmetadata?.UsageTerms?.value || "").toLowerCase();
  return /^(cc0|cc by|cc-by|public domain|pd)/.test(license) ||
    license.includes("creative commons") ||
    license.includes("public domain") ||
    usage.includes("public domain");
}

async function findCommonsPortraits(name, personId) {
  const params = new URLSearchParams({
    action:"query",
    generator:"search",
    gsrsearch:`"${name}" portrait filetype:bitmap`,
    gsrnamespace:"6",
    gsrlimit:"8",
    prop:"imageinfo",
    iiprop:"url|size|extmetadata",
    format:"json",
  });
  const response = await fetch(`https://commons.wikimedia.org/w/api.php?${params}`, {
    headers: { "user-agent": "CelebrityMatchAI/1.0 (database builder)" },
  });
  if (!response.ok) return [];
  const data = await response.json();
  const found = [];
  for (const page of Object.values(data.query?.pages || {})) {
    const info = page.imageinfo?.[0];
    if (!info || !licenseAllowed(info)) continue;
    const meta = info.extmetadata || {};
    if ((info.width || 0) < 240 || (info.height || 0) < 240) continue;
    const sourceFileId = `commons:${page.title || page.pageid}`;
    insertPortrait.run({
      person_id: personId,
      source_file_id: sourceFileId,
      image_url: info.url,
      page_url: info.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title || "")}`,
      author: meta.Artist?.value || null,
      license_name: meta.LicenseShortName?.value || null,
      license_url: meta.LicenseUrl?.value || null,
      attribution: meta.Attribution?.value || null,
      width: info.width || null,
      height: info.height || null,
    });
    found.push(sourceFileId);
  }
  return found;
}

async function sparql(query) {
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const separator = ENDPOINT.includes("?") ? "&" : "?";
      const response = await fetch(`${ENDPOINT}${separator}query=${encodeURIComponent(query)}&format=json`, {
        headers: { accept: "application/sparql-results+json", "user-agent": "CelebrityMatchAI/1.0 (local database builder)" },
      });
      if (!response.ok) throw new Error(`Wikidata ${response.status}: ${await response.text()}`);
      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt < 4) await new Promise(resolve => setTimeout(resolve, attempt * 2000));
    }
  }
  throw lastError;
}

const query = `
SELECT DISTINCT ?person ?personLabel ?description ?image ?countryLabel ?dob ?dod ?wikipedia
WHERE {
  ?person wdt:P31 wd:Q5;
          wdt:P18 ?image.
  OPTIONAL { ?person wdt:P27 ?country. }
  OPTIONAL { ?person wdt:P569 ?dob. }
  OPTIONAL { ?person wdt:P570 ?dod. }
  OPTIONAL { ?wikipedia schema:about ?person; schema:isPartOf <https://en.wikipedia.org/>. }
  OPTIONAL { ?person schema:description ?description. FILTER(LANG(?description)="fr" || LANG(?description)="en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en". }
}
LIMIT ${LIMIT} OFFSET ${OFFSET}`;

let bindings = [];
try {
  if (ENDPOINT === "off") throw new Error("SPARQL désactivé");
  const data = await sparql(query);
  bindings = data.results?.bindings || [];
} catch (error) {
  console.error(`SPARQL indisponible (${error.message}); utilisation du repli catégories MediaWiki.`);
  const category = process.env.WIKIDATA_CATEGORY || "Living_people";
  const cmParams = new URLSearchParams({
    action:"query",
    generator:"categorymembers",
    gcmtitle:`Category:${category}`,
    gcmnamespace:"0",
    gcmlimit:String(LIMIT),
    prop:"pageprops|extracts",
    exintro:"1",
    explaintext:"1",
    format:"json",
  });
  let cmResponse;
  let cmError;
  for (let attempt = 1; attempt <= 5; attempt++) {
    cmResponse = await fetch(`https://en.wikipedia.org/w/api.php?${cmParams}`, {
      headers: { "user-agent": "CelebrityMatchAI/1.0 (local database builder)" },
    });
    if (cmResponse.ok) break;
    cmError = `Wikipedia API ${cmResponse.status}`;
    if (cmResponse.status === 429) await new Promise(resolve => setTimeout(resolve, attempt * 5000));
  }
  if (!cmResponse?.ok) throw new Error(cmError || "Wikipedia API indisponible");
  const cmData = await cmResponse.json();
  const members = Object.values(cmData.query?.pages || {});
  const qids = members.map(member => member.pageprops?.wikibase_item).filter(Boolean);
  if (qids.length) {
    const categoryLabels = {
      Actors:"Acteur ou actrice",Actresses:"Acteur ou actrice",Singers:"Chanteur ou chanteuse",
      Musicians:"Musicien ou musicienne",Sportspeople:"Sportif ou sportive",Footballers:"Sportif ou sportive",
      Politicians:"Personnalité politique",Scientists:"Scientifique",Artists:"Écrivain ou artiste",
      Entrepreneurs:"Dirigeant public",Writers:"Écrivain ou artiste",Living_people:"Personnalité publique"
    };
    const categoryLabel = categoryLabels[category] || "Personnalité publique";
    const entityParams = new URLSearchParams({
      action:"wbgetentities",
      ids:qids.join("|"),
      props:"claims|labels|sitelinks|descriptions",
      languages:"fr|en",
      format:"json",
      origin:"*",
    });
    const entityResponse = await fetch(`https://www.wikidata.org/w/api.php?${entityParams}`);
    if (entityResponse.ok) {
      const entityData = await entityResponse.json();
      for (const entity of Object.values(entityData.entities || {})) {
        const qid = entity.id;
        const label = entity.labels?.fr?.value || entity.labels?.en?.value;
        if (!qid || !label) continue;
        const isHuman = (entity.claims?.P31 || []).some(claim =>
          claim.mainsnak?.datavalue?.value?.id === "Q5"
        );
        if (!isHuman) continue;
        const imageClaim = entity.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
        bindings.push({
          person: { value: `http://www.wikidata.org/entity/${qid}` },
          personLabel: { value: label },
          category: { value: categoryLabel },
          description: entity.descriptions?.fr?.value ? { value: entity.descriptions.fr.value } : entity.descriptions?.en?.value ? { value: entity.descriptions.en.value } : undefined,
          image: imageClaim ? { value: `https://commons.wikimedia.org/wiki/Special:Redirect/file/${encodeURIComponent(imageClaim)}?width=900` } : undefined,
          wikipedia: entity.sitelinks?.enwiki?.url ? { value: entity.sitelinks.enwiki.url } : undefined,
        });
      }
    }
  }
}
const job = db.prepare(`INSERT INTO import_jobs(source,status,cursor,imported_count,started_at,updated_at) VALUES('wikidata','running',?,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`).run(String(OFFSET));
const jobId = job.lastInsertRowid;
let imported = 0;
let errors = 0;

for (const row of bindings) {
  try {
    const wikidataId = row.person?.value?.split("/").pop();
    if (!wikidataId) continue;
    const name = row.personLabel?.value;
    if (!name) continue;
    const internalId = crypto.createHash("sha1").update(wikidataId).digest("hex").slice(0, 20);
    insertPerson.run({
      internal_id: internalId,
      wikidata_id: wikidataId,
      name,
      description: row.description?.value || null,
      category: row.category?.value || "Personnalité publique",
      country: row.countryLabel?.value || null,
      birth_date: row.dob?.value?.slice(0, 10) || null,
      death_date: row.dod?.value?.slice(0, 10) || null,
      wikipedia_url: row.wikipedia?.value || null,
    });
    imported++;

    if (FETCH_PORTRAITS) {
      const person = db.prepare(`SELECT id FROM personalities WHERE wikidata_id=?`).get(wikidataId);
      if (row.image?.value && person) {
        const imageUrl = row.image.value;
        const fileName = decodeURIComponent(imageUrl.split("/").pop());
        insertPortrait.run({
          person_id: person.id,
          source_file_id: `commons:${fileName}`,
          image_url: imageUrl,
          page_url: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(fileName)}`,
          author: null,
          license_name: null,
          license_url: null,
          attribution: null,
          width: null,
          height: null,
        });
      }
      if (person) {
        try { await findCommonsPortraits(name, person.id); }
        catch (error) {
          db.prepare(`INSERT INTO import_log(job_id,level,message) VALUES(?,?,?)`).run(jobId, "warning", `Commons: ${name}: ${error.message}`);
        }
      }
    }
  } catch (error) {
    errors++;
    db.prepare(`INSERT INTO import_log(job_id,level,message) VALUES(?,?,?)`).run(jobId, "error", error.message);
  }
}

db.prepare(`UPDATE import_jobs SET status='completed',cursor=?,imported_count=?,error_count=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`)
  .run(String(OFFSET + LIMIT), imported, errors, jobId);
console.log(JSON.stringify({ endpoint: ENDPOINT, offset: OFFSET, limit: LIMIT, discovered: bindings.length, imported, errors, jobId }));
