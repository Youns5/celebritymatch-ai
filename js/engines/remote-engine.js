/**
 * Moteur réel (à implémenter côté serveur). Contrat HTTP suggéré :
 *   POST {endpoint}  multipart/form-data, champ "image"
 *   200 -> { matches: [{ id, name, similarity }] }
 * Le serveur doit : vérifier le consentement, ne pas conserver l'image,
 * et ne renvoyer que des personnalités publiques dont les images sont licenciées.
 */
export class RemoteEngine {
  isDemo = false;
  constructor({ endpoint }) { this.endpoint = endpoint; }
  async analyze(image, { mode = "face", signal, onProgress = () => {} } = {}) {
    if (mode === "eyes") throw new Error("Le mode Yeux n'est disponible qu'avec le moteur local.");
    onProgress(0.2, "Envoi de l'image…");
    const body = new FormData();
    body.append("image", image.blob, "selfie.jpg");
    const res = await fetch(this.endpoint, { method: "POST", body, signal });
    if (!res.ok) throw new Error(`Le moteur a répondu ${res.status}.`);
    onProgress(1, "Terminé");
    const data = await res.json();
    return { demo: false, mode: "face", matches: data.matches.slice(0, 5) };
  }
}
