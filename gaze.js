// MediaPipe runs inference in the browser. Only runtime assets are downloaded.
const library = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304";
const model = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const get = id => document.getElementById(id);
const toggle = get("gaze-toggle");
const dialog = get("gaze-dialog");
const message = get("gaze-message");
const start = get("gaze-start");
const point = get("gaze-point");
const video = get("gaze-video");
const targets = [[.12,.15],[.5,.15],[.88,.15],[.88,.5],[.5,.5],[.12,.5],[.12,.85],[.5,.85],[.88,.85]];
let session;
let highlighted;

function highlight(chord) {
  if (highlighted === chord) return;
  highlighted?.classList.remove("gaze-current");
  highlighted = chord;
  chord?.classList.add("gaze-current");
}

function release() {
  if (session) {
    cancelAnimationFrame(session.frame);
    session.stream?.getTracks().forEach(track => track.stop());
    session.detector?.close();
  }
  video.srcObject = null;
  session = null;
  highlight(null);
  toggle.textContent = "Seguir mirada";
  toggle.setAttribute("aria-pressed", "false");
}

export function stopGaze() {
  release();
  dialog.close();
}

function promptUser(text, button) {
  message.textContent = text;
  start.textContent = button;
  start.hidden = false;
  point.hidden = true;
  dialog.classList.remove("calibrating");
}

function fail(text) {
  release();
  promptUser(text, "Reintentar");
  if (!dialog.open) dialog.showModal();
}

// Eye corners provide a reference that stays steady as the eyelids move.
function eyeSignal(face) {
  const eyes = [[468,33,133,159,145],[473,362,263,386,374]];
  let x = 0, y = 0;
  for (const [iris,left,right,top,bottom] of eyes) {
    // Project the iris onto the eye's own axes in pixels. Offsets, scale
    // changes and small head rolls then cancel in calibration and reading.
    const dx = (face[right].x-face[left].x)*video.videoWidth;
    const dy = (face[right].y-face[left].y)*video.videoHeight;
    const lengthSquared = dx*dx + dy*dy;
    if (lengthSquared < 16) return null;
    const irisX = (face[iris].x-face[left].x)*video.videoWidth;
    const irisY = (face[iris].y-face[left].y)*video.videoHeight;
    const lidX = (face[bottom].x-face[top].x)*video.videoWidth;
    const lidY = (face[bottom].y-face[top].y)*video.videoHeight;
    if ((lidY*dx-lidX*dy)/lengthSquared < .05) return null;
    x += (irisX*dx + irisY*dy)/lengthSquared;
    y += (irisY*dx - irisX*dy)/lengthSquared;
  }
  return [x / 2, y / 2];
}

function mean(values) { return values.reduce((a,b) => a+b, 0) / values.length; }

// Fit in centered coordinates so camera scale alone cannot invalidate a fit.
function fit(samples, skip = -1) {
  const indices = samples.map((_, i) => i).filter(i => i !== skip);
  const average = fn => mean(indices.map(fn));
  const mx = average(i => samples[i][0]), my = average(i => samples[i][1]);
  const centered = samples.map(([x,y]) => [x-mx,y-my]);
  const xx = average(i => centered[i][0]**2);
  const yy = average(i => centered[i][1]**2);
  const xy = average(i => centered[i][0]*centered[i][1]);
  const det = xx*yy - xy*xy;
  if (xx < 1e-8 || yy < 1e-8 || det < .01*xx*yy) return null;
  const axes = [0,1].map(k => {
    const origin = average(i => targets[i][k]);
    const tx = average(i => centered[i][0]*(targets[i][k]-origin));
    const ty = average(i => centered[i][1]*(targets[i][k]-origin));
    return [origin,(yy*tx-xy*ty)/det,(xx*ty-xy*tx)/det];
  });
  return ([x,y]) => axes.map(([origin,a,b]) => origin+a*(x-mx)+b*(y-my));
}

function assess(samples) {
  // Fit with one point held out, then score all nine. A single accidental
  // fixation should not pull the map away from the other eight targets.
  let best;
  for (let skip = -1; skip < samples.length; skip++) {
    const predict = fit(samples, skip);
    if (!predict) continue;
    const errors = samples.map((sample,i) => {
      const [x,y] = predict(sample);
      return Math.hypot(x-targets[i][0], y-targets[i][1]);
    });
    const worst = Math.max(...errors);
    const score = (errors.reduce((a,b) => a+b, 0)-worst)/(errors.length-1);
    if (!best || score < best.score) best = {predict, score, worst, index: errors.indexOf(worst)};
  }
  return best;
}

function nextPoint(s) {
  const i = s.index;
  const [x,y] = targets[i];
  point.style.left = x*100+"%";
  point.style.top = y*100+"%";
  dialog.style.setProperty("--panel-top", y < .5 ? "56%" : "2%");
  point.hidden = false;
  const label = s.repairs ? "Ajuste del punto " : "Punto ";
  s.pointLabel = label+(i+1)+" de 9. ";
  message.textContent = s.pointLabel+"Mira el círculo. Cuando se llene, parpadea.";
  point.style.setProperty("--capture", "0%");
  s.capture = {begin:performance.now()+450, values:[], closedAt:null, lastTime:0};
}

function blinkPhase(categories) {
  const left = categories?.find(c => c.categoryName === "eyeBlinkLeft")?.score;
  const right = categories?.find(c => c.categoryName === "eyeBlinkRight")?.score;
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null;
  if (left >= .45 && right >= .45) return "closed";
  if (left <= .30 && right <= .30) return "open";
  return "partial";
}

function sample(s, signal, phase, time) {
  const capture = s.capture;
  if (time < capture.begin) return;
  if (!signal && phase === "open") phase = null;
  if (!phase || (capture.lastTime && time-capture.lastTime > 400)) {
    capture.values = [];
    capture.closedAt = null;
    point.style.setProperty("--capture", "0%");
    message.textContent = s.pointLabel+"Vuelve a mirar el círculo con ambos ojos visibles.";
  }
  capture.lastTime = time;
  if (!phase) return;

  // Freeze the open-eye samples at closure. A missing face or a wink
  // cannot confirm a target, and a held blink advances at most once.
  if (phase === "closed" && capture.closedAt === null) {
    capture.closedAt = time;
    capture.values = capture.values.filter(v => time-v.time <= 650);
  }
  if (phase !== "open") return;
  if (capture.closedAt !== null) {
    const duration = time-capture.closedAt;
    capture.closedAt = null;
    if (signal && capture.values.length >= 4 && duration >= 45 && duration <= 1000) {
      const axes = [0,1].map(k => capture.values.map(v => v.signal[k]).sort((a,b) => a-b));
      s.samples[s.index] = axes.map(axis => axis[Math.floor(axis.length/2)]);
      return confirmPoint(s);
    }
    capture.values = [];
  }
  if (!signal) return;
  capture.values = capture.values.filter(v => time-v.time <= 550);
  capture.values.push({signal,time});
  const ready = capture.values.length >= 4;
  point.style.setProperty("--capture", Math.min(100,capture.values.length*25)+"%");
  const instruction = ready ? "Parpadea una vez para confirmar." : "Mira el círculo hasta que se llene.";
  if (message.textContent !== s.pointLabel+instruction) message.textContent = s.pointLabel+instruction;
}

function confirmPoint(s) {
  if (s.samples.length < targets.length) {
    s.index++;
    return nextPoint(s);
  }
  const result = assess(s.samples);
  if (!result || result.score >= .14 || result.worst >= .24) {
    if (++s.repairs > 4) {
      return fail("La cámara aún no distingue bien los puntos. Coloca la pantalla a la altura de los ojos, ilumina el rostro de frente y vuelve a calibrar.");
    }
    s.index = result?.index ?? [0,8,2,6][s.repairs-1];
    return nextPoint(s);
  }
  s.predict = result.predict;
  s.capture = null;
  dialog.close();
  toggle.setAttribute("aria-pressed","true");
  toggle.textContent = "Detener mirada";
}

function track(s, signal) {
  if (!signal || document.querySelector("dialog[open]")) {
    s.position = null;
    return highlight(null);
  }
  const pos = s.predict(signal);
  s.position = pos.map((v,i) => s.position ? .65*s.position[i]+.35*v : v);
  const [x,y] = s.position.map((v,i) => v*(i ? innerHeight : innerWidth));
  const measure = document.elementFromPoint(x,y)?.closest("#sections .measure");
  let nearest = null, distance = 32;
  for (const chord of measure?.querySelectorAll(".chord") ?? []) {
    const r = chord.getBoundingClientRect();
    const d = Math.hypot(Math.max(r.left-x,0,x-r.right),Math.max(r.top-y,0,y-r.bottom));
    if (d < distance && chord.textContent.trim()) { nearest = chord; distance = d; }
  }
  highlight(nearest);
}

function loop(s, time) {
  if (session !== s) return;
  try {
    if (video.readyState >= 2 && video.currentTime !== s.lastFrame && time-s.lastRun >= 45) {
      s.lastFrame = video.currentTime;
      s.lastRun = time;
      const result = s.detector.detectForVideo(video,time);
      const face = result.faceLandmarks[0];
      const signal = face ? eyeSignal(face) : null;
      if (s.predict) track(s,signal);
      else sample(s,signal,face ? blinkPhase(result.faceBlendshapes?.[0]?.categories) : null,time);
    }
  } catch {
    return fail("Se interrumpió el seguimiento. Vuelve a activar la cámara.");
  }
  if (session === s) s.frame = requestAnimationFrame(t => loop(s,t));
}

start.onclick = async () => {
  if (!navigator.mediaDevices?.getUserMedia) return fail("La cámara requiere HTTPS o localhost y un navegador compatible.");
  const s = {samples:[],index:0,repairs:0,lastRun:0};
  session = s;
  start.hidden = true;
  message.textContent = "Esperando permiso para usar la cámara…";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:"user"},audio:false});
    if (session !== s) { stream.getTracks().forEach(t => t.stop()); return; }
    s.stream = stream;
    stream.getVideoTracks()[0].onended = () => { if (session === s) fail("Se desconectó la cámara."); };
    video.srcObject = stream;
    await video.play();
    if (session !== s) return;
    message.textContent = "Preparando el seguimiento ocular…";
    const {FaceLandmarker, FilesetResolver} = await import(library+"/vision_bundle.mjs");
    const files = await FilesetResolver.forVisionTasks(library+"/wasm");
    if (session !== s) return;
    const detector = await FaceLandmarker.createFromOptions(files,{
      baseOptions:{modelAssetPath:model}, runningMode:"VIDEO", numFaces:1, outputFaceBlendshapes:true
    });
    if (session !== s) { detector.close(); return; }
    s.detector = detector;
    dialog.classList.add("calibrating");
    nextPoint(s);
    s.frame = requestAnimationFrame(t => loop(s,t));
  } catch (e) {
    if (session !== s) return;
    fail(e.name === "NotAllowedError" ? "Permite el acceso a la cámara desde los ajustes del navegador y vuelve a intentarlo." :
      s.stream ? "No se pudo iniciar el seguimiento. Comprueba la conexión para cargar el modelo." : "No se pudo abrir la cámara. Comprueba que esté conectada y disponible.");
  }
};

toggle.onclick = () => {
  if (session) return stopGaze();
  promptUser("La cámara estima qué acorde miras. Las imágenes se procesan en tu dispositivo. Para calibrar, mira cada círculo y confirma con un parpadeo cuando se llene. Puedes mover un poco la cabeza.", "Activar cámara");
  dialog.showModal();
};
get("gaze-cancel").onclick = stopGaze;
dialog.addEventListener("cancel", stopGaze);
window.addEventListener("pagehide", stopGaze);
document.addEventListener("visibilitychange", () => { if (document.hidden) stopGaze(); });
