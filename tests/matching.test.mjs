// Lancer : node tests/matching.test.mjs
import assert from "node:assert/strict";
import { distance, toSimilarity, rankMatches } from "../js/engines/matching.js";

const vec = (v) => Array.from({ length: 128 }, (_, i) => (i === 0 ? v : 0));
const me = vec(0);

assert.equal(distance(vec(0), vec(0.5)), 0.5);
assert.equal(toSimilarity(0), 99);          // plafonné à 99 %
assert.equal(toSimilarity(2), 0);           // jamais négatif
assert.ok(toSimilarity(0.6) > toSimilarity(0.8));

const db = [
  { id: "a", name: "Loin",   descriptors: [vec(1.0)] },
  { id: "b", name: "Proche", descriptors: [vec(0.9), vec(0.4)] }, // 2 photos : la meilleure compte
  { id: "c", name: "Moyen",  descriptors: [vec(0.7)] },
  { id: "d", name: "Cassé",  descriptors: [[1, 2, 3]] },          // mauvaise taille : ignoré
];
const r = rankMatches(me, db, 5);
assert.deepEqual(r.map(m => m.name), ["Proche", "Moyen", "Loin"]);
assert.ok(r[0].similarity > r[1].similarity && r[1].similarity > r[2].similarity);
assert.equal(rankMatches(me, [], 5).length, 0);
console.log("OK", r);

/* ------------------------------------------------------------------ */
/* Mode « Yeux »                                                        */
/* ------------------------------------------------------------------ */
import { computeEyeProfile, computeGeometricProfile, isValidEyeProfile } from "../js/engines/eyes.js";
import { eyeDistance, toEyeSimilarity, rankEyes } from "../js/engines/matching.js";

// Visage synthétique à 68 points (largeur du visage = 100). `inclin` relève le coin externe des yeux.
function faceFictif({ hauteurOeil = 5, inclin = 0, ecart = 20, sourcil = 14 } = {}) {
  const p = Array.from({ length: 68 }, () => ({ x: 0, y: 0 }));
  p[0] = { x: 0, y: 50 }; p[16] = { x: 100, y: 50 };
  // un œil : coin dedans (xi), coin dehors (xo), 4 points de paupière, sourcil au-dessus
  const oeil = (dehors, dedans, sens, yc, idx, sourcilIdx) => {
    const [iDeh, iDed, iH1, iH2, iB1, iB2] = idx; // idx = [dehors, dedans, haut1, haut2, bas1, bas2] (haut1 au-dessus de bas1)
    const xDeh = dehors, xDed = dedans;
    p[iDeh] = { x: xDeh, y: yc - inclin };
    p[iDed] = { x: xDed, y: yc };
    const x1 = xDed + (xDeh - xDed) * 0.33, x2 = xDed + (xDeh - xDed) * 0.66;
    const y = yc - inclin / 2;
    p[iH1] = { x: x1, y: y - hauteurOeil / 2 }; p[iH2] = { x: x2, y: y - hauteurOeil / 2 };
    p[iB1] = { x: x1, y: y + hauteurOeil / 2 }; p[iB2] = { x: x2, y: y + hauteurOeil / 2 };
    p[sourcilIdx] = { x: (xDeh + xDed) / 2, y: y - sourcil };
  };
  // œil droit (à gauche sur l'image) : 36 dehors, 39 dedans, 37/38 haut, 41/40 bas, sourcil 19
  oeil(25, 50 - ecart / 2, 1, 40, [36, 39, 37, 38, 41, 40], 19);
  // œil gauche (à droite sur l'image) : 45 dehors, 42 dedans, 43/44 haut, 47/46 bas, sourcil 24
  oeil(75, 50 + ecart / 2, -1, 40, [45, 42, 43, 44, 47, 46], 24);
  return p;
}
// Applique zoom, rotation (en degrés) et décalage à tous les points.
const transformer = (pts, k, deg, dx, dy) => {
  const a = deg * Math.PI / 180;
  return pts.map(({ x, y }) => ({ x: k * (x * Math.cos(a) - y * Math.sin(a)) + dx, y: k * (x * Math.sin(a) + y * Math.cos(a)) + dy }));
};
const proche = (a, b, tol = 5e-3) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b}`);

// 1) Le profil a 4 valeurs correctes sur un visage connu : yeux 15 de large pour 5 de haut → ratio 3.
const base = computeEyeProfile(faceFictif());
assert.ok(isValidEyeProfile(base));
proche(base.ratio, 3, 0.01);
assert.ok(Math.abs(base.tilt) < 0.5, "yeux droits : inclinaison ≈ 0");
proche(base.gap, 0.2, 0.001); // 20 / largeur du visage 100
proche(base.brow, 0.14, 0.005);

// 2) Le profil ne dépend ni de la distance à la caméra, ni de la position, ni de l'inclinaison de la tête.
const variantes = [transformer(faceFictif(), 3.7, 0, 0, 0), transformer(faceFictif(), 1, 0, 200, -80), transformer(faceFictif(), 1.5, 17, 40, 10)];
for (const v of variantes) {
  const p = computeEyeProfile(v);
  for (const k of ["ratio", "tilt", "gap", "brow"]) proche(p[k], base[k]);
}

// 3) Un coin externe relevé donne une inclinaison positive, et sa distance au profil droit est > 0.
const releve = computeEyeProfile(faceFictif({ inclin: 4 }));
assert.ok(releve.tilt > 3, `tilt = ${releve.tilt}`);
assert.ok(eyeDistance(base, releve) > 0);
assert.equal(eyeDistance(base, base), 0);

// 4) Données impossibles → null (pas de plantage).
assert.equal(computeEyeProfile(null), null);
assert.equal(computeEyeProfile([{ x: 0, y: 0 }]), null);
assert.equal(computeEyeProfile(faceFictif({ hauteurOeil: 0 })), null); // œil fermé : hauteur nulle

// 5) Score : jamais 100 %, jamais négatif, décroissant.
assert.equal(toEyeSimilarity(0), 99);
assert.equal(toEyeSimilarity(50), 0);
assert.ok(toEyeSimilarity(1) > toEyeSimilarity(2));
assert.ok(toEyeSimilarity(0) < 100);

// 6) rankEyes renvoie TOUTES les personnes qui ont un profil, triées ; ignore l'ancien format.
const p0 = base;
const decale = (d) => ({ ...p0, ratio: p0.ratio + d });
const dbYeux = [
  { id: "a", name: "Loin",     descriptors: [vec(1)], eyes: [decale(1.2)] },
  { id: "b", name: "Jumeau",   descriptors: [vec(1)], eyes: [decale(1), { ...p0 }] }, // 2 photos : la meilleure compte
  { id: "c", name: "Moyen",    descriptors: [vec(1)], eyes: [decale(0.5)] },
  { id: "d", name: "AncienFormat", descriptors: [vec(1)] },                          // pas de champ "eyes" : ignoré
  { id: "e", name: "Nul",      descriptors: [vec(1)], eyes: [null] },                // photo sans yeux mesurés : ignoré
  { id: "f", name: "Cassé",    descriptors: [vec(1)], eyes: [{ ratio: NaN, tilt: 0, gap: 0, brow: 0 }] },
];
const ry = rankEyes(p0, dbYeux);
assert.deepEqual(ry.map(m => m.name), ["Jumeau", "Moyen", "Loin"]);
assert.equal(ry.length, 3);
assert.ok(ry[0].similarity >= 80 && ry[0].similarity < 100); // agrégation médiane, jamais 100
assert.ok(ry.every(m => m.similarity < 100));
assert.ok(ry[0].similarity >= ry[1].similarity && ry[1].similarity > ry[2].similarity);
assert.equal(rankEyes(p0, []).length, 0);
assert.equal(rankEyes(p0, [{ id: "x", name: "X", descriptors: [vec(0)] }]).length, 0); // base sans "eyes"

// 7) L'ancien mode « Visage entier » ignore le champ "eyes" et marche toujours.
const r2 = rankMatches(me, dbYeux, 10);
assert.equal(r2.length, dbYeux.length);

// 8) Agrégation robuste : une photo atypique ne remplace pas toute la représentation.
const robuste = rankMatches(me, [
  { id: "typical", name: "Stable", descriptors: [vec(0.5), vec(0.6)] },
  { id: "outlier", name: "Atypique", descriptors: [vec(0.1), vec(2.0)] },
], 5);
assert.equal(robuste[0].name, "Stable");
assert.equal(robuste[0].referenceCount, 2);

// 9) Profil géométrique : les mesures viennent des landmarks réels et restent en unités normalisées.
const geo = computeGeometricProfile(faceFictif());
assert.ok(geo);
assert.ok(Number.isFinite(geo.faceRatio));
assert.ok(geo.eyeGap > 0);
assert.equal(computeGeometricProfile([{ x: 0, y: 0 }]), null);
console.log("OK yeux", ry);
