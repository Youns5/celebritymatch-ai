/**
 * Logique pure de comparaison (aucun accès au DOM, donc testable avec Node).
 * Un descripteur = 128 nombres décrivant un visage (face-api).
 * Plus la distance euclidienne entre deux descripteurs est petite, plus les visages se ressemblent.
 */
import { EYE_KEYS, isValidEyeProfile } from "./eyes.js";

export const D_BEST = 0.35;  // distance <= D_BEST  -> score maximal
export const D_WORST = 1.15; // distance >= D_WORST -> 0 %
export const MAX_SCORE = 99; // on n'affiche jamais 100 % : ce n'est pas la même personne

export const SCORE_THRESHOLDS = Object.freeze({ high: 70, medium: 45 });
export function scoreLevel(similarity) {
  if (similarity >= SCORE_THRESHOLDS.high) return "Relativement élevée";
  if (similarity >= SCORE_THRESHOLDS.medium) return "Intermédiaire";
  return "Faible";
}

export function distance(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}

/** Convertit une distance en score 0..99 (linéaire) entre deux bornes « meilleur » et « pire ». */
function score(d, best, worst) {
  const k = (worst - d) / (worst - best);
  return Math.round(Math.min(MAX_SCORE / 100, Math.max(0, k)) * 1000) / 10;
}

/** Visage entier : distance -> score 0..99. C'est un score de similarité, pas une probabilité. */
export function toSimilarity(d) {
  return score(d, D_BEST, D_WORST);
}

/**
 * db : [{ id, name, descriptors: [[128 nombres], ...] }]  (plusieurs photos possibles par personne)
 * Retourne les n personnes les plus proches, triées, avec leur pourcentage.
 */
export function rankMatches(descriptor, db, n = 5) {
  return db
    .map(c => {
      const ds = (c.descriptors ?? [])
        .filter(x => x?.length === descriptor.length)
        .map(x => distance(descriptor, x))
        .sort((a, b) => a - b);
      if (!ds.length) return { id: c.id, name: c.name, d: Infinity, referenceCount: 0 };
      // Median is more resistant than a minimum to an atypical, out-of-frame or old reference.
      const middle = Math.floor(ds.length / 2);
      const d = ds.length % 2 ? ds[middle] : (ds[middle - 1] + ds[middle]) / 2;
      return {
        id: c.id,
        name: c.name,
        d,
        referenceCount: ds.length,
        category: c.category ?? "Personnalité publique",
        image: c.image ?? null,
        photos: c.photos ?? [],
      };
    })
    .filter(m => Number.isFinite(m.d))
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .map((m, i) => ({
      id: m.id,
      name: m.name,
      rank: i + 1,
      similarity: toSimilarity(m.d),
      distance: m.d,
      referenceCount: m.referenceCount,
      category: m.category,
      image: m.image,
      photos: m.photos,
      level: scoreLevel(toSimilarity(m.d)),
    }));
}

/* ------------------------------------------------------------------ */
/* Mode « Yeux » : comparaison des profils d'yeux (voir eyes.js)        */
/* ------------------------------------------------------------------ */

/**
 * « Taille » d'une différence normale pour chaque mesure (ordre de grandeur de l'écart entre
 * deux personnes). On divise chaque écart par cette valeur pour que les 4 mesures pèsent
 * à peu près pareil. Ce sont des estimations : à ajuster quand votre base est remplie.
 */
export const EYE_SCALES = { ratio: 0.6, tilt: 4, gap: 0.02, brow: 0.02 };
export const EYE_D_BEST = 0.4;  // distance <= EYE_D_BEST  -> score maximal (99 %)
export const EYE_D_WORST = 3.5; // distance >= EYE_D_WORST -> 0 %

/** Distance entre deux profils d'yeux (chaque écart est divisé par EYE_SCALES). */
export function eyeDistance(a, b) {
  let s = 0;
  for (const k of EYE_KEYS) { const d = (a[k] - b[k]) / EYE_SCALES[k]; s += d * d; }
  return Math.sqrt(s);
}

/** Yeux : distance -> score 0..99 (jamais 100 %). Score de ressemblance de forme, pas une probabilité. */
export function toEyeSimilarity(d) {
  return score(d, EYE_D_BEST, EYE_D_WORST);
}

/**
 * db : [{ id, name, descriptors, eyes: [{ ratio, tilt, gap, brow }, ...] }]
 * Compare le profil à TOUTE la base et renvoie TOUTES les personnes, de la plus proche à la plus
 * éloignée. Les entrées sans profil d'yeux (ancien format) sont simplement ignorées.
 * Plusieurs photos par personne : la meilleure compte.
 */
export function rankEyes(profile, db) {
  return db
    .map(c => {
      const ds = (c.eyes ?? [])
        .filter(isValidEyeProfile)
        .map(p => eyeDistance(profile, p))
        .sort((a, b) => a - b);
      if (!ds.length) return { id: c.id, name: c.name, d: Infinity, referenceCount: 0 };
      const middle = Math.floor(ds.length / 2);
      const d = ds.length % 2 ? ds[middle] : (ds[middle - 1] + ds[middle]) / 2;
      return {
        id: c.id,
        name: c.name,
        d,
        referenceCount: ds.length,
        category: c.category ?? "Personnalité publique",
        image: c.image ?? null,
        photos: c.photos ?? [],
      };
    })
    .filter(m => Number.isFinite(m.d))
    .sort((a, b) => a.d - b.d)
    .map((m, i) => {
      const similarity = toEyeSimilarity(m.d);
      return {
        id: m.id,
        name: m.name,
        rank: i + 1,
        similarity,
        distance: m.d,
        referenceCount: m.referenceCount,
        category: m.category,
        image: m.image,
        photos: m.photos,
        level: scoreLevel(similarity),
      };
    });
}
