/**
 * Contrat d'un moteur d'analyse.
 *
 * analyze(image, { mode, signal, onProgress }) -> Promise<AnalysisResult>
 *   image      : { dataUrl: string, blob: Blob }
 *   mode       : "face" (défaut, top 5) | "eyes" (liste complète, selon les yeux)
 *   onProgress : (ratio 0..1, label: string) => void
 *
 * AnalysisResult = {
 *   demo: boolean,                 // true tant que les résultats sont simulés
 *   mode: "face" | "eyes",
 *   matches: [{ id, name, similarity /* 0..99 *\/, note? }]  // triés ; 5 éléments en "face", tous en "eyes"
 * }
 *
 * Pour brancher un vrai moteur : implémenter ce contrat (voir remote-engine.js)
 * puis changer la ligne `ACTIVE_ENGINE`.
 */
import { MockEngine } from "./mock-engine.js";
import { RemoteEngine } from "./remote-engine.js";
import { LocalEngine } from "./local-engine.js";

const ACTIVE_ENGINE = "local"; // "local" (navigateur) | "remote" (serveur) | "mock" (démo fictive)

export function createEngine() {
  if (ACTIVE_ENGINE === "remote") return new RemoteEngine({ endpoint: "/api/match" });
  if (ACTIVE_ENGINE === "mock") return new MockEngine();
  return new LocalEngine();
}
