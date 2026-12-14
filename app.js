const $ = (selector) => document.querySelector(selector);
const board = $("#sections");
const dialog = $("#section-dialog");
const menuDialog = $("#menu-dialog");
const menuList = $("#menu-list");
const createForm = $("#create-form") ?? $("#band-form");
const createName = createForm?.querySelector("input");
const sectionTemplate = $("#card-template");
const menuItemTemplate = $("#menu-item-template");
const cards = new Map();
const sessionBands = new Map();
const sessionSongs = new Map();
const pendingBlocks = new Map();
const pendingMeasures = new Map();

const palette = [
  { name: "Violeta", background: "#1b142c", textColor: "#c4a1ff" },
  { name: "Lima", background: "#171e17", textColor: "#d0fb83" },
  { name: "Turquesa", background: "#112122", textColor: "#7df6e2" },
  { name: "Rosa", background: "#23162a", textColor: "#f1a8f0" },
  { name: "Azul", background: "#151c2d", textColor: "#a5bbff" },
  { name: "Ámbar", background: "#241d17", textColor: "#ffd38d" }
];

const widthOptions = [2, 4, 6];
const limits = { fontSize: [80, 150], zoom: [80, 150] };
const colorPattern = /^#[0-9a-f]{6}$/i;
const activeSongKey = "neonbook:active-song";
const bandStoragePrefix = "neonbook:band:";
const songStoragePrefix = "neonbook:created-song:";
const blockStoragePrefix = "neonbook:created-block:";
const measureStoragePrefix = "neonbook:added-measure:";
const menuTitles = {
  home: "Menú",
  bands: "Bandas",
  newBand: "Nueva banda",
  songs: "Canciones",
  newSong: "Nueva canción",
  sections: "Secciones"
};
const emptyChartMessage = "Esta canción aún no tiene cifrado.";

let catalog = [];
let song;
let menuView = { name: "home", band: null };
let songRequest = null;
let sections = [];
let zoom = 100;
let mode = "read";
let editingId = null;
let drag = null;
let gestureFrame = 0;
let presentation = false;
let storageAvailable = true;
let hasSavedChanges = false;

function plural(count, singular, pluralForm) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function within(value, [min, max], fallback) {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function localId(prefix) {
  const nonce = crypto.getRandomValues(new Uint32Array(2)).join("-");
  return `${prefix}-${Date.now().toString(36)}-${nonce}`;
}

function loadPreferences() {
  try {
    return JSON.parse(localStorage.getItem(`neonbook:${song.id}`)) ?? {};
  } catch {
    return {};
  }
}

function setFooter() {
  $(".chart-footer").hidden = mode !== "edit" || !hasSavedChanges;
  $("#footer-status").textContent = storageAvailable
    ? "Cambios guardados en este dispositivo"
    : "Cambios disponibles durante esta sesión";
}

function savePreferences() {
  const layout = sections.map(({ id, width, appearance }) => ({ id, width, ...appearance }));
  hasSavedChanges = true;
  try {
    const prefix = songStorageKeyPrefix(song.id);
    for (const [storagePrefix, pending] of [[blockStoragePrefix, pendingBlocks], [measureStoragePrefix, pendingMeasures]]) {
      for (const [key, value] of pending) {
        if (!key.startsWith(prefix)) continue;
        localStorage.setItem(storagePrefix + key, value);
        pending.delete(key);
      }
    }
    localStorage.setItem(`neonbook:${song.id}`, JSON.stringify({ layout, zoom }));
    storageAvailable = true;
  } catch {
    storageAvailable = false;
  }
  setFooter();
}

function songStorageKeyPrefix(songId) {
  return `${encodeURIComponent(songId)}:`;
}

function createdBlocks(songId) {
  const prefix = songStorageKeyPrefix(songId);
  const blocks = [];
  for (const [key, value] of storedEntries(blockStoragePrefix, pendingBlocks)) {
    if (!key.startsWith(prefix)) continue;
    try {
      const block = JSON.parse(value);
      if (typeof block?.id !== "string" || key !== prefix + block.id) continue;
      const { name, code, width, appearance, measures } = block;
      if (typeof name !== "string" || typeof code !== "string" || !widthOptions.includes(width)) continue;
      if (!colorPattern.test(appearance?.background) || !colorPattern.test(appearance?.textColor)) continue;
      if (!Number.isFinite(appearance.fontSize) || !Array.isArray(measures)) continue;
      if (!measures.every((measure) => Array.isArray(measure) && measure.every((chord) => typeof chord === "string"))) continue;
      blocks.push(block);
    } catch {
      // Leave other blocks available if one saved record is invalid.
    }
  }
  return blocks.sort((first, second) => first.id.localeCompare(second.id));
}

function addedMeasures(songId) {
  const prefix = songStorageKeyPrefix(songId);
  const counts = new Map();
  for (const [key, sectionId] of storedEntries(measureStoragePrefix, pendingMeasures)) {
    if (key.startsWith(prefix)) counts.set(sectionId, (counts.get(sectionId) ?? 0) + 1);
  }
  return counts;
}

function restoreSections(preferences) {
  const layout = Array.isArray(preferences.layout) ? preferences.layout : [];
  const remaining = new Map(song.sections.map((section) => [
    section.id,
    { ...section, appearance: { ...section.appearance } }
  ]));
  const ordered = [];
  for (const entry of layout) {
    const section = remaining.get(entry?.id);
    if (!section) continue;
    if (widthOptions.includes(entry.width)) section.width = entry.width;
    for (const property of ["background", "textColor"]) {
      if (colorPattern.test(entry[property])) section.appearance[property] = entry[property];
    }
    section.appearance.fontSize = within(entry.fontSize, limits.fontSize, section.appearance.fontSize);
    ordered.push(section);
    remaining.delete(section.id);
  }
  return [...ordered, ...remaining.values()];
}

function renderChartControls() {
  const empty = sections.length === 0;
  const actions = $(".chart-actions");
  const addBlock = $("#add-block");
  const canCreate = mode === "edit" && Boolean(addBlock && $("#block-dialog"));
  if (addBlock) addBlock.hidden = !canCreate;
  actions.hidden = empty && !canCreate;
  actions.querySelector(".zoom").hidden = empty;
  $("#edit-hint").hidden = mode !== "edit" || empty;
  const emptyMessage = $("#chart-empty");
  if (emptyMessage) {
    emptyMessage.hidden = !empty;
    emptyMessage.textContent = canCreate ? "Añade el primer bloque para empezar el cifrado." : emptyChartMessage;
  }
}

function renderSong() {
  $("#song-title").textContent = song.title;
  $("#song-artist").textContent = song.artist;
  $("#song-style").textContent = song.style ?? "";
  $("#song-style").hidden = !song.style;
  $(".song-credit .separator").hidden = !song.style;
  $("#song-key").textContent = song.key ?? "—";
  $("#song-tempo").textContent = song.tempo ?? "—";
  $("#song-meter").textContent = song.meter ?? "—";
  $(".song-details").hidden = !song.key && !song.tempo && !song.meter;
  document.title = `${song.title} · NeonBook`;
  const total = sections.reduce((count, section) => count + section.measures.length, 0);
  const summary = $("#chart-summary");
  summary.textContent = `${plural(sections.length, "sección", "secciones")} · ${plural(total, "compás", "compases")}`;
  summary.hidden = sections.length === 0;
  renderChartControls();
}

function showSong(data) {
  const extra = addedMeasures(data.id);
  song = {
    ...data,
    sections: [...data.sections, ...createdBlocks(data.id)].map((section) => {
      const count = extra.get(section.id);
      return count
        ? { ...section, measures: [...section.measures, ...Array.from({ length: count }, () => [])] }
        : section;
    })
  };
  const preferences = loadPreferences();
  const prefix = songStorageKeyPrefix(song.id);
  storageAvailable = ![pendingBlocks, pendingMeasures].some(
    (pending) => Array.from(pending.keys()).some((key) => key.startsWith(prefix))
  );
  hasSavedChanges = Array.isArray(preferences.layout) || !storageAvailable;
  sections = restoreSections(preferences);
  renderSong();
  renderCards();
  setZoom(preferences.zoom, false);
  setFooter();
}

async function readJson(file, signal) {
  const response = await fetch(file, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${file}`);
  return response.json();
}

async function readSong(entry, signal) {
  const data = entry.file ? await readJson(entry.file, signal) : entry;
  if (data.id !== entry.id || !Array.isArray(data.sections)) {
    throw new Error(`Cifrado inválido: ${entry.id}`);
  }
  return data;
}

function savedSongId() {
  try {
    return localStorage.getItem(activeSongKey);
  } catch {
    return null;
  }
}

function setZoom(value, persist = true) {
  zoom = within(value, limits.zoom, 100);
  board.style.setProperty("--chart-zoom", zoom / 100);
  $("#zoom-level").value = `${zoom}%`;
  $("#zoom-out").disabled = zoom <= limits.zoom[0];
  $("#zoom-in").disabled = zoom >= limits.zoom[1];
  if (persist) savePreferences();
}

function setMode(value) {
  mode = value;
  board.classList.toggle("editing", mode === "edit");
  for (const button of document.querySelectorAll("[data-mode]")) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  }
  renderChartControls();
  setFooter();
}

function isLightColor(hex) {
  const [red, green, blue] = hex.slice(1).match(/.{2}/g).map((channel) => {
    const rgb = parseInt(channel, 16) / 255;
    return rgb <= 0.04045 ? rgb / 12.92 : ((rgb + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722 > 0.18;
}

function applyCardStyle(section, card) {
  const { background, textColor, fontSize } = section.appearance;
  const light = isLightColor(background);
  const measureColumns = section.width === 2 ? 2 : 4;
  card.dataset.measureColumns = measureColumns;
  card.style.setProperty("--card-fill", background);
  card.style.setProperty("--card-color", textColor);
  card.style.setProperty("--card-zoom", fontSize / 100);
  card.style.setProperty("--card-width", section.width);
  card.style.setProperty("--measure-columns", measureColumns);
  card.style.setProperty("--card-ink", light ? "#15121b" : "#f4f0fa");
  card.style.setProperty("--card-meta", light ? "#322b40" : "#b7b0c4");
}

function renderChord(value) {
  const chord = document.createElement("span");
  chord.className = "chord";
  const match = value.match(/^([A-G][♭♯#b]?)(.*)$/u);
  if (!match) {
    chord.textContent = value;
    return chord;
  }
  chord.textContent = match[1];
  if (match[2]) {
    const quality = document.createElement("span");
    quality.className = "chord-quality";
    quality.textContent = match[2];
    chord.append(quality);
  }
  return chord;
}

function renderMeasure(measure, number) {
  const item = document.createElement("li");
  item.className = "measure";
  const label = document.createElement("span");
  label.className = "bar-number";
  label.textContent = String(number).padStart(2, "0");
  label.setAttribute("aria-label", `Compás ${number}`);
  const chords = document.createElement("div");
  chords.className = "chords";
  chords.append(...measure.map(renderChord));
  item.append(label, chords);
  return item;
}

function renderCards() {
  const fragment = document.createDocumentFragment();
  cards.clear();
  let measureNumber = 1;
  for (const section of sections) {
    const card = sectionTemplate.content.firstElementChild.cloneNode(true);
    card.dataset.section = section.id;
    card.tabIndex = -1;
    card.querySelector(".section-code").textContent = section.code;
    card.querySelector("h3").textContent = section.name;
    card.querySelector(".bar-count").textContent = plural(section.measures.length, "compás", "compases");
    const measures = card.querySelector(".measures");
    measures.style.setProperty("--measure-count", Math.max(1, section.measures.length));
    measures.append(...section.measures.map((measure) => renderMeasure(measure, measureNumber++)));
    const customize = card.querySelector(".customize");
    customize.setAttribute("aria-label", `Personalizar ${section.name}`);
    customize.title = "Personalizar sección";
    const handle = card.querySelector(".drag-handle");
    handle.setAttribute("aria-label", `Mover ${section.name} con las flechas o arrastrar`);
    handle.title = "Arrastrar para mover";
    applyCardStyle(section, card);
    cards.set(section.id, card);
    fragment.append(card);
  }
  board.replaceChildren(fragment);
}

function getSection(id) {
  return sections.find((section) => section.id === id);
}

function moveSection(id, position) {
  const from = sections.findIndex((section) => section.id === id);
  if (from < 0 || from === position || position < 0 || position >= sections.length) return false;
  const [moved] = sections.splice(from, 1);
  sections.splice(position, 0, moved);
  savePreferences();
  renderCards();
  $("#announcement").textContent = `${moved.name}, sección ${position + 1} de ${sections.length}.`;
  return true;
}

function setupPalette(container, property, label) {
  for (const tone of palette) {
    const button = document.createElement("button");
    const icon = document.createElement("span");
    icon.className = "icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "check";
    button.type = "button";
    button.className = "swatch";
    button.dataset.color = tone[property];
    button.setAttribute("aria-label", `${label}: ${tone.name}`);
    button.title = tone.name;
    button.style.setProperty("--swatch", tone[property]);
    button.style.setProperty("--swatch-icon", isLightColor(tone[property]) ? "#141019" : "#fff");
    button.append(icon);
    button.addEventListener("click", () => updateAppearance({ [property]: tone[property] }));
    container.append(button);
  }
  const picker = document.createElement("input");
  picker.type = "color";
  picker.className = "custom-color";
  picker.title = `${label} personalizado`;
  picker.setAttribute("aria-label", `${label} personalizado`);
  picker.addEventListener("input", () => updateAppearance({ [property]: picker.value }));
  container.append(picker);
}

function renderEditor() {
  const section = getSection(editingId);
  applyCardStyle(section, $("#editor-sample"));
  const position = sections.indexOf(section);
  const { fontSize, background, textColor } = section.appearance;
  $("#dialog-title").textContent = section.name;
  $("#font-value").value = `${fontSize}%`;
  $("#font-down").disabled = fontSize <= limits.fontSize[0];
  $("#font-up").disabled = fontSize >= limits.fontSize[1];
  const measureCount = $("#section-measure-count");
  if (measureCount) measureCount.value = String(section.measures.length);
  $("#section-position").value = `${position + 1} / ${sections.length}`;
  $("#move-up").disabled = position === 0;
  $("#move-down").disabled = position === sections.length - 1;
  for (const button of document.querySelectorAll("[data-width]")) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.width) === section.width));
  }
  for (const [selector, color] of [["#background-options", background], ["#text-options", textColor]]) {
    const container = $(selector);
    container.querySelector(".custom-color").value = color;
    for (const button of container.querySelectorAll(".swatch")) {
      button.setAttribute("aria-pressed", String(button.dataset.color === color));
    }
  }
}

function updateAppearance(changes, width) {
  const section = getSection(editingId);
  Object.assign(section.appearance, changes);
  if (width !== undefined) section.width = width;
  applyCardStyle(section, cards.get(section.id));
  savePreferences();
  renderEditor();
}

function openEditor(id) {
  const card = cards.get(id);
  if (mode !== "edit" || dialog.open || !card) return;
  editingId = id;
  const sample = $("#editor-sample");
  sample.replaceChildren(
    card.querySelector(".section-code").cloneNode(true),
    card.querySelector(".chords")?.cloneNode(true) ?? ""
  );
  renderEditor();
  dialog.showModal();
}

function addMeasure() {
  const section = getSection(editingId);
  if (mode !== "edit" || !dialog.open || !section) return;
  pendingMeasures.set(songStorageKeyPrefix(song.id) + localId("measure"), section.id);
  section.measures = [...section.measures, []];
  savePreferences();
  renderSong();
  renderCards();
  renderEditor();
}

function registerBlockPress() {
  let press = null;
  function cancelPress() {
    if (!press) return;
    clearTimeout(press.timer);
    press = null;
  }

  board.addEventListener("pointerdown", (event) => {
    cancelPress();
    const card = event.target.closest(".section-card");
    if (mode !== "edit" || !event.isPrimary || event.button !== 0 || drag || !card || event.target.closest("button")) return;
    const { pointerId, clientX, clientY } = event;
    const timer = setTimeout(() => {
      press = null;
      if (card.isConnected && !drag && !document.querySelector("dialog[open]")) {
        openEditor(card.dataset.section);
      }
    }, 500);
    press = { pointerId, x: clientX, y: clientY, timer };
  });
  window.addEventListener("pointerdown", (event) => {
    if (press && event.pointerId !== press.pointerId) cancelPress();
  }, true);
  window.addEventListener("pointermove", (event) => {
    if (press?.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelPress();
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    window.addEventListener(type, (event) => {
      if (press?.pointerId === event.pointerId) cancelPress();
    });
  }
  window.addEventListener("scroll", cancelPress, { capture: true, passive: true });
  window.addEventListener("blur", cancelPress);
  board.addEventListener("contextmenu", (event) => {
    if (mode === "edit" && event.target.closest(".section-card") && (press || event.pointerType === "touch")) {
      event.preventDefault();
    }
  });
}

function changeFontSize(delta) {
  const { fontSize } = getSection(editingId).appearance;
  updateAppearance({ fontSize: within(fontSize + delta, limits.fontSize, 100) });
}

function moveFromEditor(delta) {
  const position = sections.findIndex((section) => section.id === editingId);
  if (moveSection(editingId, position + delta)) renderEditor();
}

function markDropTarget() {
  const current = document.elementFromPoint(drag.x, drag.y)?.closest(".section-card");
  const target = current?.dataset.section === drag.id ? null : current;
  if (target === drag.target) return;
  drag.target?.classList.remove("drop-target");
  target?.classList.add("drop-target");
  drag.target = target;
}

function scrollDuringDrag() {
  if (!drag?.active) return;
  const edge = 66;
  const distance = drag.y < edge ? drag.y - edge : Math.max(0, drag.y - window.innerHeight + edge);
  if (distance) window.scrollBy(0, Math.sign(distance) * Math.min(15, Math.ceil(Math.abs(distance) / 5)));
  markDropTarget();
  const x = Math.max(0, Math.min(drag.x + 14, window.innerWidth - drag.preview.offsetWidth - 8));
  const y = Math.max(0, Math.min(drag.y + 14, window.innerHeight - drag.preview.offsetHeight - 8));
  drag.preview.style.transform = `translate(${x}px, ${y}px)`;
  gestureFrame = requestAnimationFrame(scrollDuringDrag);
}

function startDrag(event) {
  if (mode !== "edit" || !event.isPrimary || event.button !== 0 || drag) return;
  const handle = event.target.closest(".drag-handle");
  if (!handle) return;
  const card = handle.closest(".section-card");
  drag = {
    id: card.dataset.section, card, handle, pointer: event.pointerId,
    x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY,
    active: false, target: null
  };
  handle.setPointerCapture(event.pointerId);
}

function updateDrag(event) {
  if (drag?.pointer !== event.pointerId) return;
  drag.x = event.clientX;
  drag.y = event.clientY;
  if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 7) {
    drag.active = true;
    drag.preview = document.createElement("div");
    drag.preview.className = "drag-preview";
    drag.preview.setAttribute("aria-hidden", "true");
    drag.preview.append(
      drag.card.querySelector(".section-code").cloneNode(true),
      getSection(drag.id).name
    );
    applyCardStyle(getSection(drag.id), drag.preview);
    document.body.append(drag.preview);
    document.body.classList.add("dragging");
    drag.card.classList.add("is-dragging");
    scrollDuringDrag();
  }
}

function finishDrag(event) {
  if (drag?.pointer !== event.pointerId) return;
  if (drag.active && event.type === "pointerup") {
    drag.x = event.clientX;
    drag.y = event.clientY;
    markDropTarget();
  }
  const { id, card, target, handle, pointer, preview } = drag;
  drag = null;
  if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  cancelAnimationFrame(gestureFrame);
  preview?.remove();
  card.classList.remove("is-dragging");
  target?.classList.remove("drop-target");
  document.body.classList.remove("dragging");
  if (event.type === "pointerup" && target) {
    const position = sections.findIndex((section) => section.id === target.dataset.section);
    moveSection(id, position);
  }
}

function setPresentation(active) {
  presentation = active;
  document.body.classList.toggle("presentation", active);
  if (active) setMode("read");
  const button = $("#fullscreen");
  const label = active ? "Salir de pantalla completa" : "Pantalla completa";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(active));
  button.querySelector(".icon").textContent = active ? "fullscreen_exit" : "fullscreen";
}

async function togglePresentation() {
  if (presentation) {
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    setPresentation(false);
    return;
  }
  setPresentation(true);
  await document.documentElement.requestFullscreen?.().catch(() => {});
}

function setMenuStatus(message) {
  const status = $("#menu-status");
  status.textContent = message;
  status.hidden = !message;
}

function cancelSongRequest() {
  songRequest?.abort();
  songRequest = null;
  menuList.removeAttribute("aria-busy");
}

async function selectSong(entry) {
  if (songRequest) return;
  if (entry.id === song.id) {
    menuDialog.close();
    return;
  }

  const request = new AbortController();
  songRequest = request;
  menuList.setAttribute("aria-busy", "true");
  setMenuStatus("Cargando canción…");
  try {
    const data = await readSong(entry, request.signal);
    if (request.signal.aborted || !menuDialog.open) return;
    showSong(data);
    try {
      localStorage.setItem(activeSongKey, song.id);
    } catch {
      // Song selection still works when the browser blocks storage.
    }
    menuDialog.close();
    window.scrollTo(0, 0);
    $("#announcement").textContent = `Canción seleccionada: ${song.title}.`;
  } catch (error) {
    if (!request.signal.aborted) {
      setMenuStatus("No se pudo cargar la canción. Tócala de nuevo para reintentar.");
      console.error(error);
    }
  } finally {
    if (songRequest === request) {
      songRequest = null;
      menuList.removeAttribute("aria-busy");
    }
  }
}

function makeMenuItem(title, detail) {
  const item = menuItemTemplate.content.firstElementChild.cloneNode(true);
  item.querySelector(".navigation-title").textContent = title;
  const description = item.querySelector(".navigation-detail");
  description.textContent = detail;
  description.hidden = !detail;
  return item;
}

function creationMenuItem(id, title, activate) {
  const item = makeMenuItem(title, "");
  const button = item.firstElementChild;
  const icon = item.querySelector(".navigation-icon");
  icon.classList.add("icon");
  icon.textContent = "add";
  button.id = id;
  button.classList.add("create-action");
  button.addEventListener("click", activate);
  return item;
}

function songMenuItem(entry) {
  const detail = entry.style ?? (entry.sections?.length === 0 ? "Sin cifrado" : "");
  const item = makeMenuItem(entry.title, detail);
  const button = item.firstElementChild;
  button.dataset.song = entry.id;
  const icon = item.querySelector(".navigation-icon");
  icon.classList.add("icon");
  icon.textContent = "music_note";
  if (entry.id === song.id) {
    button.setAttribute("aria-current", "true");
    item.querySelector(".navigation-end").textContent = "check";
  }
  button.addEventListener("click", () => selectSong(entry));
  return item;
}

function nameKey(name) {
  return name.trim().toLocaleLowerCase("es").normalize("NFC");
}

function storedEntries(prefix, sessionEntries) {
  const entries = new Map(sessionEntries);
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const value = localStorage.getItem(key);
      if (value) entries.set(key.slice(prefix.length), value);
    }
  } catch {
    // The menu can use session data when local storage is unavailable.
  }
  return entries;
}

function saveEntry(prefix, sessionEntries, key, value) {
  sessionEntries.set(key, value);
  try {
    localStorage.setItem(prefix + key, value);
    return true;
  } catch {
    return false;
  }
}

function availableSongs() {
  const songs = [...catalog];
  for (const [id, value] of storedEntries(songStoragePrefix, sessionSongs)) {
    try {
      const chart = JSON.parse(value);
      if (chart?.id === id && typeof chart.title === "string" && typeof chart.artist === "string" && Array.isArray(chart.sections)) {
        songs.push(chart);
      }
    } catch {
      // Keep other songs available if one saved entry is invalid.
    }
  }
  return songs;
}

function getBands() {
  const bands = new Map();
  for (const entry of availableSongs()) {
    const key = nameKey(entry.artist);
    if (!bands.has(key)) bands.set(key, { name: entry.artist, songs: [] });
    bands.get(key).songs.push(entry);
  }
  for (const [key, name] of storedEntries(bandStoragePrefix, sessionBands)) {
    if (!bands.has(key)) bands.set(key, { name, songs: [] });
  }
  return bands;
}

function bandMenuItem(band) {
  const { name, songs } = band;
  const item = makeMenuItem(name, plural(songs.length, "canción", "canciones"));
  const button = item.firstElementChild;
  const icon = item.querySelector(".navigation-icon");
  icon.classList.add("icon");
  icon.textContent = "library_music";
  item.querySelector(".navigation-end").textContent = "chevron_right";
  button.dataset.band = nameKey(name);
  button.addEventListener("click", () => showMenuView("songs", band));
  return item;
}

function bandMenuItems() {
  const items = Array.from(getBands().values(), bandMenuItem);
  if (createForm) {
    items.unshift(creationMenuItem("band-create-action", "Crear banda", () => showMenuView("newBand")));
  }
  return items;
}

function songMenuItems(band) {
  const items = band.songs.map(songMenuItem);
  // The installed PWA may still be showing the earlier form during an update.
  if (createForm?.id === "create-form") {
    items.unshift(creationMenuItem("song-create-action", "Crear canción", () => showMenuView("newSong", band)));
  }
  return items;
}

function bandButton(name) {
  const key = nameKey(name);
  return Array.from(menuList.querySelectorAll("[data-band]")).find((button) => button.dataset.band === key);
}

function setCreationError(message = "") {
  const error = createForm.querySelector('[role="alert"]');
  error.textContent = message;
  error.hidden = !message;
  createName.setAttribute("aria-invalid", String(Boolean(message)));
  if (message) createName.focus();
}

function createBand(name) {
  const key = nameKey(name);
  if (getBands().has(key)) {
    setCreationError("Ya existe una banda con ese nombre.");
    return;
  }

  const saved = saveEntry(bandStoragePrefix, sessionBands, key, name);
  showMenuView("bands");
  setMenuStatus(saved ? "Banda creada." : "Banda creada para esta sesión. El navegador no permitió guardarla.");
  bandButton(name)?.focus();
}

function createSong(title, previousBand) {
  const bandKey = nameKey(previousBand.name);
  const band = getBands().get(bandKey) ?? previousBand;
  const titleKey = nameKey(title);
  if (band.songs.some((entry) => nameKey(entry.title) === titleKey)) {
    setCreationError("Ya existe una canción con ese título en esta banda.");
    return;
  }

  const id = `local-song:${JSON.stringify([bandKey, titleKey])}`;
  const chart = { id, title, artist: band.name, sections: [] };
  const saved = saveEntry(songStoragePrefix, sessionSongs, id, JSON.stringify(chart));
  showMenuView("songs", { ...band, songs: [...band.songs, chart] });
  setMenuStatus(saved ? "Canción creada." : "Canción creada para esta sesión. El navegador no permitió guardarla.");
  Array.from(menuList.querySelectorAll("[data-song]"))
    .find((button) => button.dataset.song === id)?.focus();
}

function submitCreation(event) {
  event.preventDefault();
  const { name, band } = menuView;
  const value = createName.value.trim().normalize("NFC");
  if (!value) {
    const message = name === "newSong" ? "Escribe el título de la canción." : "Escribe el nombre de la banda.";
    setCreationError(message);
  } else if (name === "newSong") {
    createSong(value, band);
  } else {
    createBand(value);
  }
}

function sectionMenuItem(section) {
  const item = makeMenuItem(section.name, plural(section.measures.length, "compás", "compases"));
  const code = item.querySelector(".navigation-icon");
  code.classList.add("navigation-code");
  code.textContent = section.code;
  code.style.setProperty("--navigation-icon-bg", section.appearance.background);
  code.style.setProperty("--navigation-icon-ink", section.appearance.textColor);
  item.querySelector(".navigation-end").textContent = "chevron_right";
  item.firstElementChild.addEventListener("click", () => {
    const card = cards.get(section.id);
    menuDialog.close();
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: "nearest" });
  });
  return item;
}

function showMenuView(name, band = null) {
  cancelSongRequest();
  setMenuStatus("");
  menuView = { name, band };
  const home = name === "home";
  const creatingSong = name === "newSong";
  const creating = name === "newBand" || creatingSong;
  const title = $("#menu-title");
  const context = $("#menu-context");
  title.textContent = menuTitles[name];
  context.textContent = band?.name ?? "";
  context.hidden = !band;
  const back = $("#menu-back");
  back.hidden = home;
  let backLabel = "Volver al menú";
  if (creatingSong) backLabel = "Volver a canciones";
  else if (band || creating) backLabel = "Volver a bandas";
  back.setAttribute("aria-label", backLabel);
  $("#menu-home").hidden = !home;
  menuList.hidden = home || creating;
  if (createForm) createForm.hidden = !creating;
  switch (name) {
    case "bands":
      menuList.replaceChildren(...bandMenuItems());
      break;
    case "songs":
      menuList.replaceChildren(...songMenuItems(band));
      if (band.songs.length === 0) setMenuStatus("Todavía no hay canciones en esta banda.");
      break;
    case "sections":
      menuList.replaceChildren(...sections.map(sectionMenuItem));
      if (sections.length === 0) setMenuStatus(emptyChartMessage);
      break;
    default:
      menuList.replaceChildren();
  }
  if (creating) {
    createForm.reset();
    createForm.querySelector("label").textContent = creatingSong ? "Título de la canción" : "Nombre de la banda";
    const submitLabel = $("#create-submit-label");
    if (submitLabel) submitLabel.textContent = creatingSong ? "Crear canción" : "Crear banda";
    setCreationError();
  }
  menuDialog.scrollTop = 0;
  if (menuDialog.open) {
    const target = creating ? createName : title;
    target.focus({ preventScroll: !creating });
  }
}

function goBackInMenu() {
  const { name, band } = menuView;
  if (name === "newSong") {
    showMenuView("songs", getBands().get(nameKey(band.name)) ?? band);
    $("#song-create-action")?.focus();
  } else if (name === "songs" || name === "newBand") {
    showMenuView("bands");
    const previous = band ? bandButton(band.name) : $("#band-create-action");
    previous?.focus();
  } else {
    showMenuView("home");
    menuDialog.querySelector(`[data-menu-view="${name}"]`)?.focus();
  }
}

function registerMenu() {
  const toggle = $("#menu-toggle");
  toggle.addEventListener("click", () => {
    showMenuView("home");
    menuDialog.showModal();
    toggle.setAttribute("aria-expanded", "true");
    $("#menu-title").focus({ preventScroll: true });
  });
  for (const item of document.querySelectorAll("[data-menu-view]")) {
    item.addEventListener("click", () => showMenuView(item.dataset.menuView));
  }
  $("#menu-back").addEventListener("click", goBackInMenu);
  createForm?.addEventListener("submit", submitCreation);
  createName?.addEventListener("input", () => setCreationError());
  menuDialog.addEventListener("close", () => {
    cancelSongRequest();
    toggle.setAttribute("aria-expanded", "false");
  });
}

function createBlock(name, count) {
  const id = localId("local-block");
  const words = name.split(/\s+/u);
  const code = words.length === 1
    ? Array.from(name).slice(0, 2).join("")
    : words.slice(0, 3).map((word) => Array.from(word)[0]).join("");
  const { background, textColor } = palette[sections.length % palette.length];
  let width = 4;
  if (count < 3) width = 2;
  else if (count > 4) width = 6;
  const block = {
    id,
    name,
    code: code.toLocaleUpperCase("es"),
    width,
    appearance: { background, textColor, fontSize: 100 },
    measures: Array.from({ length: count }, () => [])
  };

  pendingBlocks.set(songStorageKeyPrefix(song.id) + id, JSON.stringify(block));
  song.sections.push(block);
  sections.push({ ...block, appearance: { ...block.appearance } });
  savePreferences();
  renderSong();
  renderCards();
  $("#announcement").textContent = `Se añadió el bloque «${name}».`;
  return cards.get(id);
}

function registerBlockCreator() {
  const opener = $("#add-block");
  const blockDialog = $("#block-dialog");
  if (!opener || !blockDialog) return;
  const form = $("#block-form");
  const nameInput = $("#block-name");
  const measuresInput = $("#block-measures");
  const error = $("#block-error");
  const min = Number(measuresInput.min);
  const max = Number(measuresInput.max);

  function clearError() {
    error.textContent = "";
    error.hidden = true;
    nameInput.removeAttribute("aria-invalid");
    measuresInput.removeAttribute("aria-invalid");
  }

  function showError(field, message) {
    error.textContent = message;
    error.hidden = false;
    field.setAttribute("aria-invalid", "true");
    field.focus();
  }

  opener.addEventListener("click", () => {
    if (mode !== "edit") return;
    form.reset();
    clearError();
    blockDialog.showModal();
    nameInput.focus();
  });
  form.addEventListener("input", clearError);
  for (const button of blockDialog.querySelectorAll("[data-close-block]")) {
    button.addEventListener("click", () => blockDialog.close());
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (mode !== "edit" || !blockDialog.open) return;
    const name = nameInput.value.trim().normalize("NFC");
    if (!name) {
      showError(nameInput, "Escribe el nombre del bloque.");
      return;
    }
    const count = measuresInput.valueAsNumber;
    if (!Number.isInteger(count) || count < min || count > max) {
      showError(measuresInput, `Escribe un número entero de compases entre ${min} y ${max}.`);
      return;
    }
    const card = createBlock(name, count);
    blockDialog.close();
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: "nearest" });
  });
}

function registerControls() {
  registerMenu();
  registerBlockCreator();
  registerBlockPress();
  for (const button of document.querySelectorAll("[data-mode]")) {
    button.addEventListener("click", () => setMode(button.dataset.mode));
  }
  $("#zoom-out").addEventListener("click", () => setZoom(zoom - 10));
  $("#zoom-in").addEventListener("click", () => setZoom(zoom + 10));
  $("#fullscreen").addEventListener("click", togglePresentation);
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && presentation) setPresentation(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && presentation && !document.fullscreenElement) setPresentation(false);
  });

  setupPalette($("#background-options"), "background", "Fondo");
  setupPalette($("#text-options"), "textColor", "Color de letra");
  $("#font-down").addEventListener("click", () => changeFontSize(-10));
  $("#font-up").addEventListener("click", () => changeFontSize(10));
  $("#add-measure")?.addEventListener("click", addMeasure);
  $("#move-up").addEventListener("click", () => moveFromEditor(-1));
  $("#move-down").addEventListener("click", () => moveFromEditor(1));
  $("#reset-section").addEventListener("click", () => {
    const original = song.sections.find((section) => section.id === editingId);
    updateAppearance(original.appearance, original.width);
  });
  $("#width-options").addEventListener("click", (event) => {
    const button = event.target.closest("[data-width]");
    if (button) updateAppearance({}, Number(button.dataset.width));
  });

  dialog.addEventListener("close", () => {
    cards.get(editingId)?.querySelector(".customize").focus({ preventScroll: true });
    editingId = null;
  });
  board.addEventListener("click", (event) => {
    const button = event.target.closest(".customize");
    if (button) openEditor(button.closest(".section-card").dataset.section);
  });
  board.addEventListener("keydown", (event) => {
    const handle = event.target.closest(".drag-handle");
    const directions = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 };
    const direction = directions[event.key];
    if (!handle || !direction) return;
    event.preventDefault();
    const id = handle.closest(".section-card").dataset.section;
    const position = sections.findIndex((section) => section.id === id);
    if (moveSection(id, position + direction)) cards.get(id).querySelector(".drag-handle").focus();
  });
  board.addEventListener("pointerdown", startDrag);
  board.addEventListener("pointermove", updateDrag);
  board.addEventListener("pointerup", finishDrag);
  board.addEventListener("pointercancel", finishDrag);
  board.addEventListener("lostpointercapture", finishDrag);
}

async function initialize() {
  try {
    catalog = await readJson("songs.json");
    const first = catalog[0];
    const activeId = savedSongId();
    const selected = availableSongs().find((entry) => entry.id === activeId) ?? first;
    const initial = await readSong(selected).catch((error) => {
      if (selected === first) throw error;
      return readSong(first);
    });
    showSong(initial);
    registerControls();
    $("#menu-toggle").hidden = false;
    $("#header-controls").hidden = false;
    $("#song").hidden = false;
    $("#load-message").hidden = true;
  } catch (error) {
    $("#load-message").textContent = "No se pudo cargar el cifrado. Recarga la página para intentarlo de nuevo.";
    console.error(error);
  }
}

initialize();

if ("serviceWorker" in navigator) {
  const worker = new URL("service-worker.js", import.meta.url);
  navigator.serviceWorker.register(worker, { updateViaCache: "none" }).catch((error) => {
    console.warn("No se pudo preparar NeonBook para usarlo sin conexión.", error);
  });
}
