/**
 * Réglages et chargement de face-api, partagés par le site ET par l'outil de génération
 * (tools/build-descriptors.html) : les deux doivent absolument utiliser les mêmes modèles.
 *
 * Pour héberger vous-même la bibliothèque et les modèles (recommandé en production) :
 * copiez dist/face-api.js et le dossier model/ du paquet @vladmandic/face-api dans /vendor/
 * puis changez FACE_API_URL et MODELS_URL.
 */
const VERSION = "1.7.13";
const BASE = `https://cdn.jsdelivr.net/npm/@vladmandic/face-api@${VERSION}`;
export const FACE_API_URL = `${BASE}/dist/face-api.js`;
export const MODELS_URL = `${BASE}/model/`;
export const DB_URL = "data/celebrities.json";
export const MIN_CONFIDENCE = 0.6;
export const FALLBACK_MIN_CONFIDENCE = 0.42;

let loading = null;
/** Charge la bibliothèque (global `faceapi`) puis les 3 modèles, une seule fois. */
export function loadFaceApi() {
  loading ??= (async () => {
    if (!window.faceapi) {
      await new Promise((ok, ko) => {
        const s = document.createElement("script");
        s.src = FACE_API_URL;
        s.onload = ok;
        s.onerror = () => ko(new Error("Impossible de charger le moteur d'analyse. Vérifiez votre connexion."));
        document.head.append(s);
      });
    }
    const api = window.faceapi;
    await Promise.all([
      api.nets.ssdMobilenetv1.loadFromUri(MODELS_URL),
      api.nets.tinyFaceDetector.loadFromUri(MODELS_URL),
      api.nets.faceLandmark68Net.loadFromUri(MODELS_URL),
      api.nets.faceRecognitionNet.loadFromUri(MODELS_URL),
    ]);
    await api.tf?.ready?.();
    return api;
  })().catch(e => { loading = null; throw e; });
  return loading;
}

export function loadImage(src) {
  return new Promise((ok, ko) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => ko(new Error("Image illisible."));
    i.src = src;
  });
}

/** Détecte tous les visages d'une image et calcule leur descripteur. */
export function detectFaces(api, imgEl) {
  return api
    .detectAllFaces(imgEl, new api.SsdMobilenetv1Options({ minConfidence: MIN_CONFIDENCE }))
    .withFaceLandmarks()
    .withFaceDescriptors();
}

export async function detectFacesFallback(api, imgEl) {
  const ssd = await api
    .detectAllFaces(imgEl, new api.SsdMobilenetv1Options({ minConfidence: FALLBACK_MIN_CONFIDENCE }))
    .withFaceLandmarks()
    .withFaceDescriptors();
  if (ssd.length) return ssd;
  return api
    .detectAllFaces(imgEl, new api.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.45 }))
    .withFaceLandmarks()
    .withFaceDescriptors();
}
