let stream = null;
export async function startCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("La caméra n'est pas disponible sur ce navigateur.");
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 } }, audio: false });
  video.srcObject = stream;
  await video.play();
}
export function stopCamera(video) {
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  if (video) video.srcObject = null;
}
