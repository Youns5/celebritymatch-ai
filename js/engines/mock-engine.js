/** Moteur de démonstration : AUCUNE analyse faciale. Les profils sont fictifs. */
const PROFILES = ["Profil exemple A", "Profil exemple B", "Profil exemple C", "Profil exemple D", "Profil exemple E", "Profil exemple F", "Profil exemple G"];
const STEPS = ["Image préparée", "Simulation d'analyse (démo)", "Génération d'un classement fictif"];
const wait = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); rej(new DOMException("Annulé", "AbortError")); });
});

export class MockEngine {
  isDemo = true;
  async analyze(image, { mode = "face", signal, onProgress = () => {} } = {}) {
    for (let i = 0; i < STEPS.length; i++) {
      onProgress(i / STEPS.length, STEPS[i]);
      await wait(1100, signal);
    }
    onProgress(1, "Terminé");
    // Valeurs pseudo-aléatoires stables pour une même image (sans lien avec le visage).
    let seed = [...image.dataUrl.slice(-200)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const matches = [...PROFILES].sort(() => rnd() - 0.5).slice(0, mode === "eyes" ? PROFILES.length : 5)
      .map((name, i) => ({ id: `demo-${i}`, name, similarity: 0 }))
      .map((m, i) => ({ ...m, similarity: Math.round((92 - i * 6 - rnd() * 4) * 10) / 10 }))
      .sort((a, b) => b.similarity - a.similarity);
    return { demo: true, mode, matches };
  }
}
