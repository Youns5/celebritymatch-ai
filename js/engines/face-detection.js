export const MEDIAPIPE_VERSION = "1.4.0";
export const MEDIAPIPE_BUNDLE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/vision_bundle.mjs`;
export const MEDIAPIPE_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
export const FACE_DETECTOR_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";
export const FACE_LANDMARKER_MODEL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

let mediaPipePromise = null;
let detectorPromise = null;
let landmarkerPromise = null;

async function loadMediaPipe() {
  mediaPipePromise ??= import(/* @vite-ignore */ MEDIAPIPE_BUNDLE);
  return mediaPipePromise;
}

export async function loadMediaPipeDetectors() {
  const { FilesetResolver, FaceDetector, FaceLandmarker } = await loadMediaPipe();
  if (!detectorPromise || !landmarkerPromise) {
    const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);
    [detectorPromise, landmarkerPromise] = await Promise.all([
      FaceDetector.createFromOptions(vision, {
        baseOptions: { modelAssetPath: FACE_DETECTOR_MODEL, delegate: "GPU" },
        runningMode: "IMAGE",
        minDetectionConfidence: 0.35,
      }).catch(() => FaceDetector.createFromOptions(vision, {
        baseOptions: { modelAssetPath: FACE_DETECTOR_MODEL, delegate: "CPU" },
        runningMode: "IMAGE",
        minDetectionConfidence: 0.35,
      })),
      FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: FACE_LANDMARKER_MODEL, delegate: "GPU" },
        runningMode: "IMAGE",
        numFaces: 10,
        minFaceDetectionConfidence: 0.35,
        minFacePresenceConfidence: 0.35,
        minTrackingConfidence: 0.35,
      }).catch(() => FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: FACE_LANDMARKER_MODEL, delegate: "CPU" },
        runningMode: "IMAGE",
        numFaces: 10,
        minFaceDetectionConfidence: 0.35,
        minFacePresenceConfidence: 0.35,
        minTrackingConfidence: 0.35,
      })),
    ]);
  }
  return { detector: await detectorPromise, landmarker: await landmarkerPromise };
}

function toPixelBox(detection, width, height) {
  const box = detection.boundingBox;
  if (!box) return null;
  const x = Math.max(0, box.originX);
  const y = Math.max(0, box.originY);
  const right = Math.min(width, x + box.width);
  const bottom = Math.min(height, y + box.height);
  if (right - x < 32 || bottom - y < 32) return null;
  return { x, y, width: right - x, height: bottom - y };
}

function boxArea(a) {
  return Math.max(0, a.width) * Math.max(0, a.height);
}

function overlap(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return intersection / (boxArea(a) + boxArea(b) - intersection || 1);
}

export function cropFace(image, box, padding = 0.35) {
  const canvas = document.createElement("canvas");
  const padX = box.width * padding;
  const padY = box.height * padding;
  const x = Math.max(0, box.x - padX);
  const y = Math.max(0, box.y - padY);
  const right = Math.min(image.naturalWidth || image.width, box.x + box.width + padX);
  const bottom = Math.min(image.naturalHeight || image.height, box.y + box.height + padY);
  canvas.width = Math.max(1, Math.round(right - x));
  canvas.height = Math.max(1, Math.round(bottom - y));
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, x, y, right - x, bottom - y, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function correctedVariant(image, factor = 1.18) {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const ctx = canvas.getContext("2d");
  ctx.filter = `brightness(${factor * 100}%) contrast(105%)`;
  ctx.drawImage(image, 0, 0);
  return canvas;
}

export async function detectFacesRobust(api, imgEl, detectFacesFallback) {
  let mediaPipe;
  try {
    mediaPipe = await loadMediaPipeDetectors();
  } catch (error) {
    const fallback = await detectFacesFallback(api, imgEl);
    return {
      source: "face-api-fallback",
      faces: fallback.map((face, index) => ({
        index,
        box: face.detection.box,
        confidence: face.detection.score,
        faceScore: face.detection.score,
        descriptor: face.descriptor,
        face,
        landmarks: face.landmarks,
      })),
      modelStatus: "mediapipe-unavailable",
      error,
    };
  }

  const width = imgEl.naturalWidth || imgEl.width;
  const height = imgEl.naturalHeight || imgEl.height;
  const candidates = [];
  const detectResult = mediaPipe.detector.detect(imgEl);
  for (const detection of detectResult.detections || []) {
    const box = toPixelBox(detection, width, height);
    if (!box) continue;
    const confidence = detection.categories?.[0]?.score ?? 0;
    if (confidence < 0.35) continue;
    candidates.push({ box, confidence, source: "mediapipe", mediapipe: detection });
  }

  const landmarkResult = mediaPipe.landmarker.detect(imgEl);
  if (landmarkResult.faceLandmarks?.length) {
    landmarkResult.faceLandmarks.forEach((points, index) => {
      if (!points?.length) return;
      const xs = points.map(p => p.x * width);
      const ys = points.map(p => p.y * height);
      const box = {
        x: Math.max(0, Math.min(...xs)),
        y: Math.max(0, Math.min(...ys)),
        width: Math.min(width, Math.max(...xs)) - Math.max(0, Math.min(...xs)),
        height: Math.min(height, Math.max(...ys)) - Math.max(0, Math.min(...ys)),
      };
      let target = candidates.find(c => overlap(c.box, box) > 0.15);
      if (!target) target = { box, confidence: 0.35, source: "mediapipe" };
      target.mpLandmarks = points;
      if (!candidates.includes(target)) candidates.push(target);
    });
  }

  let faceApiFaces = await detectFacesFallback(api, imgEl);
  if (!faceApiFaces.length) {
    const corrected = await correctedVariant(imgEl);
    faceApiFaces = await detectFacesFallback(api, corrected);
  }

  candidates.forEach(candidate => {
    candidate.face = faceApiFaces.find(face => overlap(candidate.box, face.detection.box) > 0.12);
  });

  if (faceApiFaces.length && candidates.length) {
    faceApiFaces.forEach(face => {
      if (!candidates.some(candidate => candidate.face === face)) {
        const box = face.detection.box;
        candidates.push({ box, confidence: face.detection.score, source: "face-api", face, landmarks: face.landmarks });
      }
    });
  }

  for (const candidate of candidates) {
    if (candidate.face) continue;
    const crop = cropFace(imgEl, candidate.box);
    try {
      const cropFaces = await detectFacesFallback(api, crop);
      if (cropFaces.length === 1) {
        candidate.face = cropFaces[0];
        candidate.landmarks = cropFaces[0].landmarks;
      }
    } catch {
      // The candidate remains visible to the user, but cannot provide an identity embedding.
    }
  }

  const usable = candidates
    .filter(candidate => candidate.face?.descriptor)
    .map((candidate, index) => ({
      index,
      box: candidate.box,
      confidence: candidate.confidence,
      faceScore: candidate.face.detection.score,
      source: candidate.source,
      face: candidate.face,
      descriptor: candidate.face.descriptor,
      landmarks: candidate.face.landmarks,
      mpLandmarks: candidate.mpLandmarks,
    }));

  return { source: "hybrid", faces: usable, rawFaces: candidates.length, modelStatus: "loaded" };
}
