import assert from "node:assert/strict";
import {
  MEDIAPIPE_VERSION,
  MEDIAPIPE_BUNDLE,
  MEDIAPIPE_WASM,
  FACE_DETECTOR_MODEL,
  FACE_LANDMARKER_MODEL,
} from "../js/engines/face-detection.js";

assert.equal(MEDIAPIPE_VERSION, "1.4.0");
assert.ok(MEDIAPIPE_BUNDLE.includes("@1.4.0/"));
assert.ok(MEDIAPIPE_WASM.includes("/wasm"));
assert.ok(FACE_DETECTOR_MODEL.includes("face_detector"));
assert.ok(FACE_LANDMARKER_MODEL.includes("face_landmarker"));

console.log("OK configuration du détecteur hybride");
