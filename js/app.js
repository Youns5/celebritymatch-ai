import { createEngine } from "./engines/engine.js";
import { MultipleFacesError } from "./engines/local-engine.js";
import { startCamera, stopCamera } from "./camera.js";
import { toImage, frameFromVideo } from "./image.js";

const $ = id => document.getElementById(id);
const engine = createEngine();
$("demo-banner").hidden = !engine.isDemo;
let image = null, controller = null;
let pendingFaces = null;
let selectedFaceIndex = null;

function show(stage) {
  document.querySelectorAll(".stage").forEach(s => (s.hidden = s.dataset.stage !== stage));
  $("studio").scrollIntoView({ behavior: "smooth", block: "start" });
}
// Mode choisi dans l'interface : "face" (Visage entier) ou "eyes" (Yeux).
const currentMode = () => document.querySelector('input[name="mode"]:checked')?.value ?? "face";
function fail(msg) {
  const idleError = $("error");
  const previewError = $("preview-error");
  idleError.textContent = msg;
  idleError.hidden = !msg;
  if (previewError) {
    previewError.textContent = msg;
    previewError.hidden = !msg;
  }
}

async function loadFile(file) {
  fail("");
  if (!file?.type.startsWith("image/")) return fail("Ce fichier n'est pas une image. Choisissez un JPG, PNG ou WebP.");
  try { setImage(await toImage(file)); }
  catch { fail("Impossible de lire cette image. Essayez un autre fichier."); }
}
function setImage(img) {
  image = img;
  pendingFaces = null;
  selectedFaceIndex = null;
  $("preview").src = $("scan-img").src = img.dataUrl;
  $("consent").checked = false; $("analyze").disabled = true;
  show("preview");
}

// Import
$("file").addEventListener("change", e => loadFile(e.target.files[0]));
const drop = $("drop");
drop.addEventListener("keydown", e => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), $("file").click()));
["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", e => loadFile(e.dataTransfer.files[0]));

// Caméra
$("open-camera").addEventListener("click", async () => {
  fail("");
  try { show("camera"); await startCamera($("video")); }
  catch (e) { stopCamera($("video")); show("idle"); fail(e.name === "NotAllowedError" ? "Accès à la caméra refusé. Autorisez-le dans votre navigateur ou importez un fichier." : e.message); }
});
$("cancel-camera").addEventListener("click", () => { stopCamera($("video")); show("idle"); });
$("snap").addEventListener("click", async () => {
  const frame = await frameFromVideo($("video"));
  stopCamera($("video")); setImage(await toImage(frame));
});

// Prévisualisation
$("consent").addEventListener("change", e => ($("analyze").disabled = !e.target.checked));
$("change").addEventListener("click", () => { image = null; $("file").value = ""; show("idle"); });

// Analyse
$("analyze").addEventListener("click", async () => {
  await runAnalysis();
});

async function runAnalysis() {
  controller = new AbortController();
  $("bar").style.width = "0"; $("status").textContent = "Préparation…";
  show("analyzing");
  try {
    const result = await engine.analyze(image, {
      mode: currentMode(),
      signal: controller.signal,
      selectedFaceIndex,
      onProgress: (r, label) => { $("bar").style.width = `${Math.round(r * 100)}%`; $("status").textContent = label; },
    });
    pendingFaces = null;
    renderResults(result);
  } catch (e) {
    if (e.name === "AbortError") return show("preview");
    if (e instanceof MultipleFacesError || e.name === "MultipleFacesError") {
      pendingFaces = e.faces;
      renderFaceOptions();
      return;
    }
    show("preview");
    fail(e.message || "L'analyse a échoué.");
  }
}
$("abort").addEventListener("click", () => controller?.abort());

function renderFaceOptions() {
  const options = $("face-options");
  options.innerHTML = "";
  pendingFaces.forEach((face, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "face-option";
    button.textContent = `Visage ${index + 1}`;
    button.addEventListener("click", async () => {
      selectedFaceIndex = face.index;
      await runAnalysis();
    });
    options.append(button);
  });
  show("faces");
}
$("change-faces").addEventListener("click", () => { pendingFaces = null; selectedFaceIndex = null; show("idle"); });

// Résultats
const NOTE_FACE = "Ressemblances indicatives, à titre de divertissement. Le pourcentage est un score de similarité, pas une probabilité.";
const NOTE_EYES = "Ce pourcentage est un score de ressemblance de forme (proportions et inclinaison des yeux, écart entre les yeux, distance au sourcil), pas une probabilité. La couleur des yeux n'est pas prise en compte. Divertissement uniquement.";

function renderResults({ demo, mode = "face", matches, report, quality }) {
  const eyes = mode === "eyes";
  $("results-title").textContent = eyes ? "Vos meilleures ressemblances oculaires" : "Your Celebrity Match";
  $("engine-note").textContent = demo
    ? "Résultats fictifs de démonstration : aucun visage n'a été analysé."
    : (eyes ? NOTE_EYES : NOTE_FACE);
  const top = matches.slice(0, eyes ? 10 : 10);
  renderMatchHero(top[0], eyes);
  renderTopGrid(top, eyes);
  renderPremiumAnalysis(top[0], report, quality, eyes);
  show("results");
}

function portraitFor(match) {
  if (!match) return null;
  if (typeof match.image === "string" && match.image) return match.image;
  const photo = match.photos?.find(p => typeof p.image === "string" && p.image);
  return photo?.image || null;
}

function setImageFallback(img, label) {
  img.addEventListener("error", () => {
    img.removeAttribute("src");
    img.parentElement?.classList.add("portrait-unavailable");
  }, { once: true });
  img.alt = label;
}

function renderMatchHero(match, eyes) {
  const hero = $("match-hero");
  hero.innerHTML = "";
  if (!match) {
    hero.innerHTML = `<p class="empty-match">Aucune correspondance exploitable n'est disponible.</p>`;
    return;
  }
  const celebrityImage = portraitFor(match);
  hero.innerHTML = `
    <div class="match-heading">
      <p class="eyebrow">Meilleure correspondance</p>
      <h3>Votre <em>celebrity match</em></h3>
    </div>
    <div class="comparison">
      <figure class="portrait-card user-portrait">
        <div class="portrait-frame">${image ? `<img id="hero-user-image" alt="Votre photographie">` : `<div class="portrait-placeholder">Photographie utilisateur indisponible</div>`}</div>
        <figcaption><span>Vous</span></figcaption>
      </figure>
      <div class="match-score">
        <span class="rank-chip">N° 1</span>
        <strong>${match.similarity.toFixed(1)}<small>%</small></strong>
        <span>similarité calculée</span>
      </div>
      <figure class="portrait-card celebrity-portrait">
        <div class="portrait-frame">${celebrityImage ? `<img id="hero-celebrity-image" alt="${match.name}">` : `<div class="portrait-placeholder">Portrait réel indisponible</div>`}</div>
        <figcaption><span>${match.name}</span><small>${match.category || "Personnalité publique"}</small></figcaption>
      </figure>
    </div>
    <p class="match-caption">${match.name} présente la mesure la plus proche selon le vrai score calculé par le moteur${eyes ? " à partir des proportions des yeux" : " à partir des descripteurs faciaux"}. Il ne s'agit pas d'une probabilité d'identité.</p>`;
  if (image) {
    const userImg = $("hero-user-image");
    userImg.src = image.dataUrl;
  }
  if (celebrityImage) {
    const celebrityImg = $("hero-celebrity-image");
    setImageFallback(celebrityImg, `Portrait de ${match.name}`);
    celebrityImg.src = celebrityImage;
  }
}

function renderTopGrid(matches, eyes) {
  const grid = $("top-grid");
  grid.innerHTML = "";
  $("top-count").textContent = `${matches.length} correspondance${matches.length > 1 ? "s" : ""}`;
  matches.forEach((match, index) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "top-card";
    card.innerHTML = `
      <span class="top-rank">${String(index + 1).padStart(2, "0")}</span>
      <div class="top-photo"><img alt=""></div>
      <div class="top-meta"><h4></h4><p></p></div>
      <strong class="top-score">${match.similarity.toFixed(1)}%</strong>`;
    card.querySelector("h4").textContent = match.name;
    card.querySelector(".top-meta p").textContent = match.category || "Personnalité publique";
    const portrait = portraitFor(match);
    const img = card.querySelector("img");
    if (portrait) {
      setImageFallback(img, `Portrait de ${match.name}`);
      img.src = portrait;
    } else {
      img.parentElement.innerHTML = `<span class="portrait-placeholder compact">Portrait indisponible</span>`;
    }
    card.addEventListener("click", () => openCelebrityDetail(match, index + 1, eyes));
    grid.append(card);
  });
}

function renderPremiumAnalysis(match, report, quality, eyes) {
  const target = $("analysis-detail");
  target.innerHTML = "";
  if (!match) return;
  const geometric = report?.geometric;
  const rows = geometric ? [
    ["Forme du visage", geometric.faceRatio?.toFixed(2), "Ratio largeur/hauteur calculé"],
    ["Écartement des yeux", geometric.eyeGap?.toFixed(3), "Mesure normalisée"],
    ["Nez", geometric.noseWidth?.toFixed(3), "Largeur normalisée"],
    ["Bouche", geometric.mouthWidth?.toFixed(3), "Largeur normalisée"],
    ["Mâchoire", geometric.jawWidth?.toFixed(3), "Largeur normalisée"],
  ].filter(row => row[1] != null) : [];
  target.innerHTML = `
    <section class="analysis-section">
      <p class="eyebrow">Résultat vérifiable</p>
      <h3>Facial Similarity Analysis</h3>
      ${rows.length ? `<div class="analysis-grid">${rows.map(([name,value,unit]) => `<article><div><span>${name}</span><strong>${value}</strong></div><p>${unit}</p></article>`).join("")}</div>` :
        `<p class="analysis-empty">${eyes ? "Les données détaillées sont limitées aux proportions des yeux." : "Les mesures géométriques détaillées ne sont pas disponibles pour cette photographie."}</p>`}
      <div class="analysis-notes">
        <article><h4>Similarities</h4><p>${eyes ? "La correspondance repose sur les proportions observables des yeux." : "Le score repose sur la distance entre le descripteur facial calculé et les représentations enregistrées."}</p></article>
        <article><h4>Differences</h4><p>Les écarts de cadrage, d'âge, d'expression et d'éclairage ne sont pas isolés en pourcentages indépendants.</p></article>
      </div>
      ${quality ? `<p class="quality-note">Qualité vérifiée : ${quality.width} × ${quality.height} pixels.</p>` : ""}
    </section>`;
}

function openCelebrityDetail(match, rank, eyes) {
  const dialog = $("celebrity-dialog");
  const detail = $("celebrity-detail");
  const portrait = portraitFor(match);
  detail.innerHTML = `
    <button type="button" class="dialog-close" id="dialog-close" aria-label="Fermer">×</button>
    <div class="detail-layout">
      <div class="detail-user"><span>Vous</span>${image ? `<img src="${image.dataUrl}" alt="Votre photographie">` : `<div class="portrait-placeholder">Photo indisponible</div>`}</div>
      <div class="detail-celeb">${portrait ? `<img id="detail-celeb-image" alt="${match.name}">` : `<div class="portrait-placeholder">Portrait réel indisponible</div>`}<span>#${rank}</span></div>
      <div class="detail-copy">
        <p class="eyebrow">${match.category || "Personnalité publique"}</p>
        <h2></h2>
        <strong class="detail-score">${match.similarity.toFixed(1)}%</strong>
        <p>${eyes ? "Correspondance basée sur les proportions des yeux." : "Correspondance basée sur les descripteurs faciaux calculés réellement."}</p>
        <p class="note">Ce score mesure une ressemblance indicative, pas une probabilité ni une identification.</p>
      </div>
    </div>`;
  detail.querySelector("h2").textContent = match.name;
  if (portrait) {
    const img = $("detail-celeb-image");
    setImageFallback(img, `Portrait de ${match.name}`);
    img.src = portrait;
  }
  $("dialog-close").addEventListener("click", () => dialog.close());
  dialog.showModal();
}
$("restart").addEventListener("click", () => { image = null; $("file").value = ""; show("idle"); });
