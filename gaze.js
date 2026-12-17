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

// Average each iris position relative to that eye's width and lid opening.
function eyeSignal(face) {
  const eyes = [[468,33,133,159,145],[473,362,263,386,374]];
  let x = 0, y = 0;
  for (const [iris,left,right,top,bottom] of eyes) {
    const width = face[right].x - face[left].x;
    const height = face[bottom].y - face[top].y;
    if (width < .01 || height < .06 * width) return null;
    x += (face[iris].x - face[left].x) / width;
    y += (face[iris].y - face[top].y) / height;
  }
  return [x / 2, y / 2];
}

function mean(values) { return values.reduce((a,b) => a+b, 0) / values.length; }

// Fit a two-dimensional affine map using the nine observed fixation points.
function fit(samples) {
  const mx = mean(samples.map(s => s[0])), my = mean(samples.map(s => s[1]));
  const centered = samples.map(([x,y]) => [x-mx,y-my]);
  const xx = mean(centered.map(([x]) => x*x));
  const yy = mean(centered.map(([,y]) => y*y));
  const xy = mean(centered.map(([x,y]) => x*y));
  const det = xx*yy - xy*xy;
  if (det < 1e-9) return null;
  const axes = [0,1].map(k => {
    const tx = mean(centered.map(([x],i) => x*(targets[i][k]-.5)));
    const ty = mean(centered.map(([,y],i) => y*(targets[i][k]-.5)));
    return [(yy*tx-xy*ty)/det, (xx*ty-xy*tx)/det];
  });
  const predict = ([x,y]) => axes.map(([a,b]) => .5+a*(x-mx)+b*(y-my));
  const error = mean(samples.map((s,i) => Math.hypot(...predict(s).map((v,k) => v-targets[i][k]))));
  return error < .18 ? predict : null;
}

function nextPoint(s) {
  const i = s.samples.length;
  const [x,y] = targets[i];
  point.style.left = x*100+"%";
  point.style.top = y*100+"%";
  dialog.style.setProperty("--panel-top", y < .5 ? "56%" : "2%");
  point.hidden = false;
  point.disabled = false;
  message.textContent = 'Punto '+(i+1)+' de 9. Míralo, púlsalo y mantén la mirada hasta que se mueva.';
  point.focus({preventScroll:true});
}

function sample(s, signal, time) {
  if (!s.capture || time < s.capture.begin) return;
  if (signal) s.capture.values.push(signal);
  if (s.capture.values.length < 10) {
    if (time-s.capture.begin > 4500) {
      s.capture = null;
      point.disabled = false;
      message.textContent = "Acerca el rostro a la cámara, mejora la iluminación y vuelve a pulsar el punto.";
    }
    return;
  }
  const median = k => s.capture.values.map(v => v[k]).sort((a,b) => a-b)[5];
  s.samples.push([median(0),median(1)]);
  s.capture = null;
  if (s.samples.length < targets.length) return nextPoint(s);
  s.predict = fit(s.samples);
  if (!s.predict) return fail("La calibración fue imprecisa. Mantén la cabeza quieta y mira el centro de cada punto.");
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
      const face = s.detector.detectForVideo(video,time).faceLandmarks[0];
      const signal = face ? eyeSignal(face) : null;
      if (s.predict) track(s,signal);
      else sample(s,signal,time);
    }
  } catch {
    return fail("Se interrumpió el seguimiento. Vuelve a activar la cámara.");
  }
  if (session === s) s.frame = requestAnimationFrame(t => loop(s,t));
}

start.onclick = async () => {
  if (!navigator.mediaDevices?.getUserMedia) return fail("La cámara requiere HTTPS o localhost y un navegador compatible.");
  const s = {samples:[],lastRun:0};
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
      baseOptions:{modelAssetPath:model}, runningMode:"VIDEO", numFaces:1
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
  promptUser("La cámara estima qué acorde miras. Las imágenes se procesan en tu dispositivo. Para calibrar, mantén la cabeza quieta y sigue los nueve puntos.", "Activar cámara");
  dialog.showModal();
};
point.onclick = () => {
  if (!session || session.capture) return;
  point.disabled = true;
  session.capture = {begin:performance.now()+350,values:[]};
};
get("gaze-cancel").onclick = stopGaze;
dialog.addEventListener("cancel", stopGaze);
window.addEventListener("pagehide", stopGaze);
document.addEventListener("visibilitychange", () => { if (document.hidden) stopGaze(); });
