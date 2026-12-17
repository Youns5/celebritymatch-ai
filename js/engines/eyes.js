/**
 * Profil des yeux : logique pure (aucun accès au DOM, donc testable avec Node).
 *
 * Entrée : les 68 points de repère (landmarks) de face-api, sous la forme [{ x, y }, ...].
 * Numérotation standard « 68 points » :
 *   0–16 contour du visage · 17–21 sourcil droit · 22–26 sourcil gauche
 *   36–41 œil droit · 42–47 œil gauche  (« droit » = à gauche sur l'image)
 *
 * Sortie : { ratio, tilt, gap, brow }
 *   ratio : largeur / hauteur de l'œil (plus c'est grand, plus l'œil est « allongé »)
 *   tilt  : inclinaison en degrés, coin interne -> coin externe (positif = coin externe plus haut)
 *   gap   : écart entre les deux yeux (entre les coins internes), en largeurs de visage
 *   brow  : distance entre le milieu du sourcil et le centre de l'œil, en largeurs de visage
 * Les valeurs sont la moyenne des deux yeux (sauf `gap`, qui est déjà unique).
 */

// Quels points utiliser pour chaque œil.
const OEIL_DROIT  = { dehors: 36, dedans: 39, contour: [36, 37, 38, 39, 40, 41], haut: [37, 38], bas: [41, 40], sourcil: 19 };
const OEIL_GAUCHE = { dehors: 45, dedans: 42, contour: [42, 43, 44, 45, 46, 47], haut: [43, 44], bas: [47, 46], sourcil: 24 };

export const EYE_KEYS = ["ratio", "tilt", "gap", "brow"];

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const centre = (pts) => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });
const arrondi = (v) => Math.round(v * 1e4) / 1e4;

/**
 * Remet les points « à plat » : on enlève la rotation de la tête (ligne des yeux horizontale)
 * puis on divise tout par la largeur du visage (points 0 et 16).
 * Résultat : ni la distance à la caméra, ni l'inclinaison de la tête ne changent le profil.
 */
function normaliser(pts) {
  const largeur = dist(pts[0], pts[16]);
  if (!(largeur > 0)) return null;
  const cd = centre(OEIL_DROIT.contour.map(i => pts[i]));
  const cg = centre(OEIL_GAUCHE.contour.map(i => pts[i]));
  const angle = Math.atan2(cg.y - cd.y, cg.x - cd.x); // inclinaison de la ligne des yeux
  const mx = (cd.x + cg.x) / 2, my = (cd.y + cg.y) / 2;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return pts.map(p => {
    const dx = p.x - mx, dy = p.y - my;
    // rotation de -angle, puis mise à l'échelle (largeur du visage = 1)
    return { x: (dx * cos + dy * sin) / largeur, y: (-dx * sin + dy * cos) / largeur };
  });
}

/** Mesures d'un seul œil (points déjà normalisés). */
function mesurerOeil(pts, o) {
  const dehors = pts[o.dehors], dedans = pts[o.dedans];
  const largeur = dist(dehors, dedans);
  const hauteur = (dist(pts[o.haut[0]], pts[o.bas[0]]) + dist(pts[o.haut[1]], pts[o.bas[1]])) / 2;
  // y augmente vers le bas : coin externe plus haut => dedans.y - dehors.y > 0 => inclinaison positive.
  const tilt = Math.atan2(dedans.y - dehors.y, Math.abs(dehors.x - dedans.x)) * 180 / Math.PI;
  const brow = dist(pts[o.sourcil], centre(o.contour.map(i => pts[i])));
  return { ratio: largeur / hauteur, tilt, brow };
}

/** Vrai si le profil a bien les 4 nombres (sert aussi à ignorer les anciennes entrées de la base). */
export function isValidEyeProfile(p) {
  return !!p && EYE_KEYS.every(k => Number.isFinite(p[k]));
}

/**
 * Calcule le profil des yeux, ou `null` si la mesure est impossible
 * (moins de 68 points, œil fermé, points absurdes…).
 */
export function computeEyeProfile(landmarks) {
  if (!landmarks || landmarks.length < 68) return null;
  const pts = normaliser(landmarks);
  if (!pts) return null;
  const d = mesurerOeil(pts, OEIL_DROIT), g = mesurerOeil(pts, OEIL_GAUCHE);
  const profil = {
    ratio: arrondi((d.ratio + g.ratio) / 2),
    tilt: arrondi((d.tilt + g.tilt) / 2),
    gap: arrondi(dist(pts[OEIL_DROIT.dedans], pts[OEIL_GAUCHE.dedans])),
    brow: arrondi((d.brow + g.brow) / 2),
  };
  return isValidEyeProfile(profil) ? profil : null;
}

/** Mesures géométriques simples disponibles à partir des 68 landmarks. */
export function computeGeometricProfile(landmarks) {
  if (!landmarks || landmarks.length < 68) return null;
  const pts = landmarks;
  const faceWidth = dist(pts[0], pts[16]);
  const top = Math.min(...pts.slice(17, 27).map(p => p.y), pts[27].y);
  const chin = pts[8];
  const faceHeight = dist({ x: (pts[0].x + pts[16].x) / 2, y: top }, chin);
  if (!(faceWidth > 0 && faceHeight > 0)) return null;

  const eyeCenters = [
    centre(OEIL_DROIT.contour.map(i => pts[i])),
    centre(OEIL_GAUCHE.contour.map(i => pts[i])),
  ];
  const eyeGap = dist(pts[39], pts[42]) / faceWidth;
  const jawWidth = dist(pts[4], pts[12]) / faceWidth;
  const cheekWidth = dist(pts[2], pts[14]) / faceWidth;
  const noseWidth = dist(pts[31], pts[35]) / faceWidth;
  const mouthWidth = dist(pts[48], pts[54]) / faceWidth;
  const eyeLevel = dist(eyeCenters[0], eyeCenters[1]) / faceWidth;

  return {
    faceRatio: arrondi(faceHeight / faceWidth),
    eyeGap: arrondi(eyeGap),
    jawWidth: arrondi(jawWidth),
    cheekWidth: arrondi(cheekWidth),
    noseWidth: arrondi(noseWidth),
    mouthWidth: arrondi(mouthWidth),
    eyeLevel: arrondi(eyeLevel),
  };
}
