/**
 * Enrichissement des portraits : interroge l'API Wikimedia Commons pour
 * remplir les métadonnées de licence (auteur, licence, attribution, URL de
 * page, dimensions) des portraits importés depuis Wikidata P18.
 *
 * L'import SPARQL massif ne fournit que l'URL de l'image : la licence réelle
 * vit sur Commons. Cet outil la récupère par lots (50 images/requête) et
 * rejette (validation_status='rejected', reason='license') les images dont la
 * licence n'est pas libre — pour un usage public conforme, chaque portrait
 * conservé doit être CC0 / CC BY / CC BY-SA / domaine public.
 *
 * Usage :
 *   node tools/enrich-portraits.mjs                 # tous les portraits en attente
 *   LIMIT=2000 node tools/enrich-portraits.mjs      # limite le nombre d'images
 *   RECHECK=1 node tools/enrich-portraits.mjs       # re-traite même les rejetés
 * Variables : CELEBRITY_DB, LIMIT, RECHECK, MAX_MINUTES, WIKIDATA_UA
 */
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = process.env.CELEBRITY_DB || path.join(process.cwd(), "data", "celebritymatch.sqlite");
const UA = process.env.WIKIDATA_UA || "CelebrityMatchAI/1.0 (outillage base locale; contact: celebritymatch.ai.dev@gmail.com)";
const BATCH = 50; // titres par requête API Commons (maximum autorisé : 50)
const HARD_LIMIT = Number(process.env.LIMIT || 0); // 0 = illimité
const RECHECK = process.env.RECHECK === "1";
const MAX_MINUTES = Number(process.env.MAX_MINUTES || 0);
const DEADLINE = MAX_MINUTES > 0 ? Date.now() + MAX_MINUTES * 60_000 : Infinity;

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

const updatePortrait = db.prepare(`
UPDATE portraits SET image_url=@image_url, page_url=@page_url, author=@author,
  license_name=@license_name, license_url=@license_url, attribution=@attribution,
  width=@width, height=@height,
  quality_status='enriched', validation_status='enriched'
WHERE id=@id
`);
const rejectPortrait = db.prepare(`
UPDATE portraits SET rejected_reason=@reason, validation_status='rejected', quality_status='rejected'
WHERE id=@id
`);

/** Licences jugées compatibles avec une utilisation publique (libres). */
function licenseAllowed(ext) {
  const license = String(ext?.LicenseShortName?.value || "").toLowerCase().trim();
  const usage = String(ext?.UsageTerms?.value || "").toLowerCase().trim();
  if (!license && !usage) return false; // licence inconnue → rejet prudent
  return /^(cc0|cc by( |-sa)?( |\/|\d|$)|cc-by|public domain|pd|domaine public|attribution)/.test(license)
    || license.includes("public domain") || license.includes("domaine public")
    || usage.includes("public domain") || usage.includes("domaine public");
}

/** Titre de fichier Commons depuis l'URL Special:FilePath de l'import. */
function fileTitleFromUrl(url) {
  try {
    const u = new URL(url);
    if (!u.pathname.startsWith("/wiki/Special:FilePath/")) return null;
    return "File:" + decodeURIComponent(u.pathname.replace("/wiki/Special:FilePath/", "").split("?")[0]);
  } catch { return null; }
}

async function commonsBatch(titles) {
  const params = new URLSearchParams({
    action: "query",
    titles: titles.join("|"),
    prop: "imageinfo",
    iiprop: "url|size|extmetadata",
    format: "json",
  });
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const response = await fetch(`https://commons.wikimedia.org/w/api.php?${params}`, {
        headers: { "user-agent": UA, accept: "application/json" },
      });
      if (response.status === 429) {
        const wait = Number(response.headers.get("retry-after") || 10) * 1000;
        await new Promise(resolve => setTimeout(resolve, wait));
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
    }
  }
  throw new Error("Commons: échec après 4 tentatives");
}

function stripHtml(value) {
  return String(value || "").replace(/<[^>]*>/g, "").trim() || null;
}

async function main() {
  const where = RECHECK
    ? `source='wikidata-p18'`
    : `source='wikidata-p18' AND validation_status IN ('pending','candidate','enriched') AND license_name IS NULL`;
  const rows = db.prepare(`
    SELECT po.id, po.image_url FROM portraits po
    WHERE ${where}
    ORDER BY po.id
  `).all().filter(row => fileTitleFromUrl(row.image_url));
  console.log(`Portraits à enrichir : ${rows.length}${HARD_LIMIT ? ` (limité à ${HARD_LIMIT})` : ""}`);
  if (!rows.length) return;

  let processed = 0, enriched = 0, rejected = 0, errors = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    if (Date.now() > DEADLINE || (HARD_LIMIT && processed >= HARD_LIMIT)) break;
    const slice = rows.slice(i, i + BATCH);
    const byTitle = new Map(slice.map(row => [fileTitleFromUrl(row.image_url), row]));
    try {
      const data = await commonsBatch([...byTitle.keys()]);
      const pages = [
        ...Object.values(data.query?.pages || {}),
        ...(data.query?.normalized || []).map(n => ({ ...n, __normalized: true })),
      ];
      for (const page of Object.values(data.query?.pages || {})) {
        // Mapper les titres normalisés vers les titres demandés.
        let requestedTitle = page.title;
        for (const norm of data.query?.normalized || []) {
          if (norm.to === page.title) { requestedTitle = norm.from; break; }
        }
        const row = byTitle.get(requestedTitle) || byTitle.get(page.title);
        const info = page.imageinfo?.[0];
        if (!row) continue;
        processed++;
        if (!info) {
          // Image absente de Commons (renommée/supprimée) → rejet.
          rejectPortrait.run({ id: row.id, reason: "not-found-on-commons" });
          rejected++;
          continue;
        }
        const ext = info.extmetadata || {};
        const meta = {
          id: row.id,
          image_url: info.url,
          page_url: info.descriptionurl,
          author: stripHtml(ext.Artist?.value),
          license_name: ext.LicenseShortName?.value?.trim() || null,
          license_url: ext.LicenseUrl?.value?.trim() || null,
          attribution: stripHtml(ext.Attribution?.value) || stripHtml(ext.Artist?.value),
          width: info.width || null,
          height: info.height || null,
        };
        if (licenseAllowed(ext)) {
          updatePortrait.run(meta);
          enriched++;
        } else {
          rejectPortrait.run({ id: row.id, reason: "license-not-free-or-unknown" });
          rejected++;
        }
      }
    } catch (error) {
      errors++;
      console.error(`Lot ${Math.floor(i / BATCH)}: ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
    if ((i / BATCH) % 10 === 0) {
      process.stdout.write(`  ${processed}/${rows.length} traités — ${enriched} enrichis, ${rejected} rejetés\n`);
    }
    await new Promise(resolve => setTimeout(resolve, 350)); // ~3 req/s, politesse
  }
  console.log(JSON.stringify({ processed, enriched, rejected, errors }, null, 2));
}

main().catch(error => { console.error("Enrichissement interrompu :", error); process.exitCode = 1; });
