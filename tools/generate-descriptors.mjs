/**
 * Génération de descripteurs 128D côté serveur : produit de vrais descripteurs
 * face-api (faceRecognitionNet, modèle identique à celui du navigateur) pour
 * les personnalités les plus notables de la base.
 *
 * Pipeline par personnalité :
 *  1. sélection : sitelinks décroissants, portrait enrichi avec licence libre
 *     (Commons) et pas encore de descripteur ;
 *  2. téléchargement du portrait via le thumbail Commons (largeur 640) ;
 *  3. détection SSDLite-ish (ssdMobilenetv1, minConfidence 0.5) : exactement
 *     un visage requis, avec landmarks ;
 *  4. descripteur 128D enregistré (descriptors) + portrait passé à
 *     validation_status='validated' (licence déjà vérifiée par
 *     tools/enrich-portraits.mjs) + personnalité 'validated'.
 *
 * Tout est idempotent et reprend là où il s'est arrêté.
 *
 * Usage :
 *   node tools/generate-descriptors.mjs                # 500 par défaut
 *   COUNT=2000 node tools/generate-descriptors.mjs     # plus de personnes
 *   TOP=1 node tools/generate-descriptors.mjs          # re-calcul même si déjà fait
 * Variables : CELEBRITY_DB, COUNT, TOP, MAX_MINUTES, THUMB_WIDTH
 */
import Database from "better-sqlite3";
import path from "node:path";
import util from "node:util";

// Node >= 22 a retiré util.isNullOrUndefined, encore utilisé par tfjs-node 4.x.
if (typeof util.isNullOrUndefined !== "function") {
  util.isNullOrUndefined = value => value === null || value === undefined;
}
const { default: tf } = await import("@tensorflow/tfjs-node");
const { default: faceapi } = await import("@vladmandic/face-api");
const { default: jpeg } = await import("jpeg-js");
const { PNG } = await import("pngjs");

/** Décode JPEG ou PNG en tenseur RGB (tf.node.decodeImage est cassé sur Node 24). */
function decodeImage(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    const raw = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: false });
    if (!raw.width || !raw.height) throw new Error("JPEG illisible");
    return tf.tensor3d(raw.data, [raw.height, raw.width, 3]);
  }
  if (buffer[0] === 0x89 && buffer[1] === 0x50) {
    const png = PNG.sync.read(buffer);
    const rgb = new Uint8Array(png.width * png.height * 3); // RGBA -> RGB
    for (let i = 0, j = 0; i < png.data.length; i += 4, j += 3) {
      rgb[j] = png.data[i]; rgb[j + 1] = png.data[i + 1]; rgb[j + 2] = png.data[i + 2];
    }
    return tf.tensor3d(rgb, [png.height, png.width, 3]);
  }
  throw new Error("format d'image non supporté (JPEG/PNG attendus)");
}

const DB_PATH = process.env.CELEBRITY_DB || path.join(process.cwd(), "data", "celebritymatch.sqlite");
const COUNT = Number(process.env.COUNT || 500);
const TOP = process.env.TOP === "1"; // recalculer les personnes déjà validées
const THUMB_WIDTH = Number(process.env.THUMB_WIDTH || 640);
const MAX_MINUTES = Number(process.env.MAX_MINUTES || 0);
const DEADLINE = MAX_MINUTES > 0 ? Date.now() + MAX_MINUTES * 60_000 : Infinity;
const UA = "CelebrityMatchAI/1.0 (descripteurs; contact: celebritymatch.ai.dev@gmail.com)";

const MODELS_DIR = path.join(process.cwd(), "node_modules", "@vladmandic", "face-api", "model");

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

const insertDescriptor = db.prepare(`
INSERT INTO descriptors(portrait_id,person_id,descriptor_json,model_name,model_version,status,generated_at)
VALUES(?,?,?,?,?,'valid',CURRENT_TIMESTAMP)
ON CONFLICT(portrait_id) DO UPDATE SET descriptor_json=excluded.descriptor_json,
  model_name=excluded.model_name, model_version=excluded.model_version,
  status='valid', generated_at=CURRENT_TIMESTAMP
`);
const validatePortrait = db.prepare(`UPDATE portraits SET validation_status='validated', quality_status='validated' WHERE id=?`);
const validatePerson = db.prepare(`UPDATE personalities SET status='validated', updated_at=CURRENT_TIMESTAMP WHERE id=?`);

function selectCandidates() {
  const alreadyClause = TOP ? "" : "AND d.id IS NULL";
  return db.prepare(`
    SELECT p.id AS person_id, p.name, p.sitelinks, po.id AS portrait_id,
           po.image_url, po.page_url, po.license_name, po.author
    FROM personalities p
    JOIN portraits po ON po.person_id = p.id
      AND po.source = 'wikidata-p18'
      AND po.validation_status = 'enriched'
      AND po.license_name IS NOT NULL
      AND po.rejected_reason IS NULL
    LEFT JOIN descriptors d ON d.portrait_id = po.id
    WHERE p.status IN ('discovered', 'validated')
      ${alreadyClause}
    ORDER BY COALESCE(p.sitelinks, 0) DESC, p.id ASC
    LIMIT ?
  `).all(COUNT * 3); // marge pour les échecs de détection
}

/** URL de vignette Commons : accepte Special:FilePath… et upload.wikimedia.org. */
function thumbnailUrl(imageUrl) {
  const filePath = imageUrl.match(/Special:FilePath\/(.+)$/);
  if (filePath) {
    const fileName = decodeURIComponent(filePath[1].split("?")[0]);
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(fileName)}?width=${THUMB_WIDTH}`;
  }
  // URL directe upload.wikimedia.org/.../wikipedia/commons/a/ab/File.jpg
  const upload = imageUrl.match(/\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?]+)/);
  if (upload) {
    const fileName = decodeURIComponent(upload[1]);
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(fileName)}?width=${THUMB_WIDTH}`;
  }
  return null;
}

async function fetchImage(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow" });
      if (response.status === 429) {
        await new Promise(resolve => setTimeout(resolve, Number(response.headers.get("retry-after") || 15) * 1000));
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length) throw new Error("image vide");
      return decodeImage(buffer);
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 3000 * attempt));
    }
  }
}

async function main() {
  console.log(`Chargement des modèles face-api (${MODELS_DIR})…`);
  await faceapi.tf.setBackend("tensorflow");
  await faceapi.nets.ssdMobilenetv1.loadFromDisk(MODELS_DIR);
  await faceapi.nets.faceLandmark68Net.loadFromDisk(MODELS_DIR);
  await faceapi.nets.faceRecognitionNet.loadFromDisk(MODELS_DIR);
  console.log("Modèles chargés.");
  console.log(`Backend tfjs : ${faceapi.tf.getBackend()}`);

  const candidates = selectCandidates();
  console.log(`${candidates.length} candidats (cible ${COUNT} descripteurs).`);

  let generated = 0, noFace = 0, multiFace = 0, fetchErrors = 0;
  const seen = new Set();

  for (const candidate of candidates) {
    if (generated >= COUNT || Date.now() > DEADLINE) break;
    if (seen.has(candidate.person_id)) continue;
    seen.add(candidate.person_id);

    let tensor = null;
    try {
      const url = thumbnailUrl(candidate.image_url);
      if (!url) { fetchErrors++; continue; }
      tensor = await fetchImage(url);
      const detection = await faceapi
        .detectSingleFace(tensor, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
        .withFaceLandmarks()
        .withFaceDescriptor();
      if (!detection) { noFace++; continue; }
      const descriptor = Array.from(detection.descriptor, value => Number(value.toFixed(6)));
      insertDescriptor.run(candidate.portrait_id, candidate.person_id, JSON.stringify(descriptor), "face-api face-recognition-net 128d", "1.7.13");
      validatePortrait.run(candidate.portrait_id);
      validatePerson.run(candidate.person_id);
      generated++;
      if (generated % 25 === 0) {
        process.stdout.write(`  ${generated}/${COUNT} — ${candidate.name} (sitelinks ${candidate.sitelinks})\n`);
      }
    } catch (error) {
      fetchErrors++;
      if (fetchErrors <= 5) console.error(`  échec ${candidate.name}: ${error.message}`);
      if (String(error.message).includes("HTTP 4")) db.prepare(`UPDATE portraits SET rejected_reason='fetch-failed', validation_status='rejected' WHERE id=?`).run(candidate.portrait_id);
    } finally {
      tensor?.dispose();
    }
    await new Promise(resolve => setTimeout(resolve, 250)); // politesse
  }

  const peopleValidated = db.prepare(`SELECT COUNT(*) c FROM personalities WHERE status='validated'`).get().c;
  const descriptorsTotal = db.prepare(`SELECT COUNT(*) c FROM descriptors WHERE status='valid'`).get().c;
  console.log(JSON.stringify({ generated, noFace, multiFace, fetchErrors, peopleValidated, descriptorsTotal }, null, 2));
  process.exit(0);
}

main().catch(error => { console.error("Génération interrompue :", error); process.exitCode = 1; process.exit(1); });
