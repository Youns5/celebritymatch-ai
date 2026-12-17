/**
 * Vrai moteur, 100 % dans le navigateur : la photo ne quitte jamais l'appareil.
 * 1) détecte le visage  2) calcule son descripteur (128 nombres)  3) le compare à data/celebrities.json
 * Mode "face" (défaut) : les 5 visages les plus proches.
 * Mode "eyes"          : profil des yeux (landmarks) comparé à TOUTE la base, liste complète triée.
 */
import { DB_URL, loadFaceApi, loadImage, detectFacesFallback } from "./face-config.js";
import { detectFacesRobust } from "./face-detection.js";
import { rankMatches, rankEyes } from "./matching.js";
import { computeEyeProfile } from "./eyes.js";
import { computeGeometricProfile } from "./eyes.js";
import { evaluateImageQuality } from "../image.js";

export class MultipleFacesError extends Error {
  constructor(faces) {
    super("Plusieurs visages ont été détectés.");
    this.name = "MultipleFacesError";
    this.faces = faces;
  }
}

let dbPromise = null;
function loadDb() {
  dbPromise ??= (async () => {
    try {
      const apiResponse = await fetch("/api/database/celebrities", { cache: "no-store" });
      if (apiResponse.ok) {
        const apiDatabase = await apiResponse.json();
        if (apiDatabase.length) return apiDatabase;
      }
    } catch {
      // The static deployment can fall back to the bundled JSON file.
    }
    const response = await fetch(DB_URL, { cache: "no-cache" });
    if (!response.ok) throw new Error(`Base de célébrités introuvable (${DB_URL}).`);
    return response.json();
  })().catch(e => { dbPromise = null; throw e; });
  return dbPromise;
}

export class LocalEngine {
  isDemo = false;

  async analyze(image, { mode = "face", signal, onProgress = () => {}, selectedFaceIndex } = {}) {
    const check = () => { if (signal?.aborted) throw new DOMException("Annulé", "AbortError"); };

    onProgress(0.1, "Chargement du moteur (quelques secondes la première fois)…");
    const [api, db] = await Promise.all([loadFaceApi(), loadDb()]);
    check();
    if (!db.length) {
      throw new Error("La base de célébrités est vide. Générez-la avec tools/build-descriptors.html (voir le README).");
    }

    onProgress(0.5, "Détection robuste du visage…");
    const img = await loadImage(image.dataUrl);
    const detection = await detectFacesRobust(api, img, detectFacesFallback);
    const faces = detection.faces;
    check();
    if (faces.length === 0) {
      if (detection.modelStatus === "mediapipe-unavailable") {
        throw new Error("Le modèle de détection n'a pas pu être chargé. Vérifiez votre connexion puis réessayez.");
      }
      throw new Error("Nous n'avons pas réussi à détecter un visage exploitable. Essayez une autre photographie de face, mieux éclairée.");
    }
    if (faces.length > 1 && selectedFaceIndex == null) {
      throw new MultipleFacesError(faces.map((face, index) => ({
        index,
        box: {
          x: face.box.x,
          y: face.box.y,
          width: face.box.width,
          height: face.box.height,
        },
        confidence: face.confidence,
      })));
    }
    const face = selectedFaceIndex == null ? faces[0] : faces[selectedFaceIndex];
    if (!face) throw new Error("Le visage sélectionné n'est plus disponible.");

    if (image.width < 320 || image.height < 240) {
      throw new Error("La photo est trop petite. Importez une image d'au moins 320 × 240 pixels.");
    }
    const quality = await evaluateImageQuality(image);
    if (quality.brightness < 20) {
      throw new Error("La photo est trop sombre. Prenez une image mieux éclairée.");
    }
    const box = face.box;
    if (box.width < 48 || box.height < 48) {
      throw new Error("Le visage est trop petit dans l'image. Rapprochez-vous ou recadrez votre photo.");
    }

    if (mode === "eyes") {
      onProgress(0.85, "Mesure de vos yeux…");
      const profile = computeEyeProfile(face.landmarks.positions);
      if (!profile) throw new Error("Impossible de mesurer vos yeux sur cette photo. Essayez de face, les yeux ouverts.");
      const matches = rankEyes(profile, db); // toutes les célébrités, triées
      if (!matches.length) {
        throw new Error("La base ne contient pas encore de profils des yeux. Régénérez-la avec tools/build-descriptors.html (voir le README).");
      }
      onProgress(1, "Terminé");
      return {
        demo: false,
        mode: "eyes",
        matches,
        quality,
        report: null,
      };
    }

    onProgress(0.85, `Comparaison avec ${db.length} personnalités…`);
    const matches = rankMatches(face.descriptor, db, 5);
    const geometric = computeGeometricProfile(face.landmarks.positions);
    onProgress(1, "Terminé");
    return {
      demo: false,
      mode: "face",
      matches,
      quality,
      geometric,
      report: matches[0] ? {
        name: matches[0].name,
        score: matches[0].similarity,
        level: matches[0].level,
        category: matches[0].category,
        referenceCount: matches[0].referenceCount,
        geometric,
        available: !!geometric,
      } : null,
    };
  }
}
