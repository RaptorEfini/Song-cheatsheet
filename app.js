import { stopGaze } from "./gaze.js";
const $ = (selector) => document.querySelector(selector);
const board = $("#sections");
const dialog = $("#section-dialog");
const measureDialog = $("#measure-dialog");
const menuDialog = $("#menu-dialog");
const menuList = $("#menu-list");
const createForm = $("#create-form") ?? $("#band-form");
const createName = createForm?.querySelector("input");
const songFields = $("#song-fields");
const editSongButton = $("#edit-song");
const backupImport = $("#backup-import");
const sectionTemplate = $("#card-template");
const restTemplate = $("#rest-template");
const menuItemTemplate = $("#menu-item-template");
const cards = new Map();
const sessionBands = new Map();
const sessionSongs = new Map();
const pendingSongDetails = new Map();
const pendingBlocks = new Map();
const pendingMeasures = new Map();
const pendingChords = new Map();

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
const appStoragePrefix = "neonbook:";
const activeSongKey = "neonbook:active-song";
const setlistKey = "neonbook:setlist";
const bandStoragePrefix = "neonbook:band:";
const songStoragePrefix = "neonbook:created-song:";
const songDetailsPrefix = "neonbook:song-details:";
const blockStoragePrefix = "neonbook:created-block:";
const measureStoragePrefix = "neonbook:added-measure:";
const chordStoragePrefix = "neonbook:measure-chords:";
const pendingWrites = [[blockStoragePrefix, pendingBlocks], [measureStoragePrefix, pendingMeasures], [chordStoragePrefix, pendingChords]];
const sessionRecords = [[bandStoragePrefix, sessionBands], [songStoragePrefix, sessionSongs],
  [songDetailsPrefix, pendingSongDetails], ...pendingWrites];
const backupFormat = "NeonBook";
const backupVersion = 1;
const menuTitles = {
  home: "Menú",
  bands: "Bandas",
  newBand: "Nueva banda",
  songs: "Canciones",
  newSong: "Nueva canción",
  editSong: "Editar canción",
  setlist: "Setlist",
  setlistSongs: "Elegir canciones",
  sections: "Secciones",
  data: "Data",
  import: "Importar"
};
const emptyChartMessage = "Esta canción aún no tiene cifrado.";

let catalog = [];
let song;
let menuView = { name: "home", band: null };
let songRequest = null;
let setlist = { songIds: [], playing: false };
let setlistRequest = null;
let backupRead = 0;
let selectedBackup = null;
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
  const pendingDetails = pendingSongDetails.has(song.id);
  $(".chart-footer").hidden = mode !== "edit" || (!hasSavedChanges && !pendingDetails);
  $("#footer-status").textContent = storageAvailable && !pendingDetails
    ? "Cambios guardados en este dispositivo"
    : "Cambios disponibles durante esta sesión";
}

function currentPreferences() {
  const layout = sections.map(({ id, width, appearance }) => ({ id, width, ...appearance }));
  return { layout, zoom };
}

function savePreferences() {
  hasSavedChanges = true;
  try {
    const prefix = songStorageKeyPrefix(song.id);
    for (const [storagePrefix, pending] of pendingWrites) {
      for (const [key, value] of pending) {
        if (!key.startsWith(prefix)) continue;
        localStorage.setItem(storagePrefix + key, value);
        pending.delete(key);
      }
    }
    localStorage.setItem(appStoragePrefix + song.id, JSON.stringify(currentPreferences()));
    storageAvailable = true;
  } catch {
    storageAvailable = false;
  }
  setFooter();
}

function songStorageKeyPrefix(songId) {
  return `${encodeURIComponent(songId)}:`;
}

function isChartSection(section) {
  const appearance = section?.appearance;
  return typeof section?.id === "string"
    && typeof section.name === "string"
    && typeof section.code === "string"
    && widthOptions.includes(section.width)
    && colorPattern.test(appearance?.background)
    && colorPattern.test(appearance?.textColor)
    && Number.isFinite(appearance.fontSize)
    && Array.isArray(section.measures)
    && section.measures.every((measure) => Array.isArray(measure) && measure.every((chord) => typeof chord === "string"));
}

function createdBlocks(songId) {
  const prefix = songStorageKeyPrefix(songId);
  const blocks = [];
  for (const [key, value] of storedEntries(blockStoragePrefix, pendingBlocks)) {
    if (!key.startsWith(prefix)) continue;
    try {
      const block = JSON.parse(value);
      if (isChartSection(block) && key === prefix + block.id) blocks.push(block);
    } catch {
      // Leave other blocks available if one saved record is invalid.
    }
  }
  return blocks.sort((first, second) => first.id.localeCompare(second.id));
}

function addedMeasures(songId) {
  const prefix = songStorageKeyPrefix(songId);
  const idsBySection = new Map();
  for (const [key, sectionId] of storedEntries(measureStoragePrefix, pendingMeasures)) {
    if (!key.startsWith(prefix)) continue;
    if (!idsBySection.has(sectionId)) idsBySection.set(sectionId, []);
    idsBySection.get(sectionId).push(key.slice(prefix.length));
  }
  for (const ids of idsBySection.values()) ids.sort();
  return idsBySection;
}

function originalMeasureIds(section) {
  return section.measures.map((_, index) => String(index));
}

function chordStorageKey(songId, sectionId, measureId) {
  return songStorageKeyPrefix(songId) + JSON.stringify([sectionId, measureId]);
}

function readSavedChords(value) {
  if (!value) return null;
  try {
    const chords = JSON.parse(value);
    return Array.isArray(chords) && chords.every((chord) => typeof chord === "string") ? chords : null;
  } catch {
    return null;
  }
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
  const gaze = $("#gaze-toggle");
  gaze.hidden = empty || mode !== "read";
  if (gaze.hidden) stopGaze();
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
  $(".song-details small").hidden = song.tempo == null;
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
  const savedChords = storedEntries(chordStoragePrefix, pendingChords);
  const details = loadSongDetails(data.id);
  song = {
    ...data,
    ...details,
    sections: [...data.sections, ...createdBlocks(data.id)].map((section) => {
      const measureIds = [...originalMeasureIds(section), ...(extra.get(section.id) ?? [])];
      const measures = measureIds.map((id, index) => {
        const key = chordStorageKey(data.id, section.id, id);
        return readSavedChords(savedChords.get(key)) ?? section.measures[index] ?? [];
      });
      return { ...section, measures, measureIds };
    })
  };
  const preferences = loadPreferences();
  const prefix = songStorageKeyPrefix(song.id);
  storageAvailable = !pendingWrites.some(
    ([, pending]) => Array.from(pending.keys()).some((key) => key.startsWith(prefix))
  );
  hasSavedChanges = Array.isArray(preferences.layout) || !storageAvailable || Boolean(details);
  sections = restoreSections(preferences);
  renderSong();
  renderCards();
  setZoom(preferences.zoom, false);
  setFooter();
  renderSetlistPlayer();
}

async function readJson(file, signal) {
  const response = await fetch(file, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${file}`);
  return response.json();
}

async function readSong(entry, signal) {
  const data = Array.isArray(entry.sections) ? entry : await readJson(entry.file, signal);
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
  const regroup = value !== mode && sections.some(isSilentSection);
  mode = value;
  board.classList.toggle("editing", mode === "edit");
  if (editSongButton) editSongButton.hidden = mode !== "edit";
  if (regroup) {
    if (drag) clearDrag();
    renderCards();
  }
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

function applyCardWidth(width, card) {
  const measureColumns = width === 2 ? 2 : 4;
  card.dataset.measureColumns = measureColumns;
  card.style.setProperty("--card-width", width);
  card.style.setProperty("--measure-columns", measureColumns);
}

function applyCardStyle(section, card) {
  const { background, textColor, fontSize } = section.appearance;
  const light = isLightColor(background);
  applyCardWidth(section.width, card);
  card.style.setProperty("--card-fill", background);
  card.style.setProperty("--card-color", textColor);
  card.style.setProperty("--card-zoom", fontSize / 100);
  card.style.setProperty("--card-ink", light ? "#15121b" : "#f4f0fa");
  card.style.setProperty("--card-meta", light ? "#322b40" : "#b7b0c4");
}

function chordParts(value) {
  const match = value.match(/^([A-G])([♭♯♮#b]?)(.*)$/u);
  return match
    ? { note: match[1], accidental: match[2], suffix: match[3], raw: "" }
    : { note: "", accidental: "", suffix: "", raw: value };
}

function renderChord(value) {
  const chord = document.createElement("span");
  chord.className = "chord";
  const { note, accidental, suffix, raw } = chordParts(value);
  if (!note) {
    chord.textContent = raw;
    return chord;
  }
  chord.textContent = note + accidental;
  if (suffix) {
    const quality = document.createElement("span");
    quality.className = "chord-quality";
    quality.textContent = suffix;
    chord.append(quality);
  }
  return chord;
}

function renderMeasure(measure, number, id) {
  const item = document.createElement("li");
  item.className = "measure";
  item.dataset.measure = id;
  const label = document.createElement("span");
  label.className = "bar-number";
  label.textContent = String(number).padStart(2, "0");
  label.setAttribute("aria-label", `Compás ${number}`);
  const chords = document.createElement("div");
  chords.className = "chords";
  chords.append(...measure.map(renderChord));
  item.append(label, chords);
  if (measureDialog) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "measure-edit";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-label", `Editar compás ${number}`);
    button.dataset.number = number;
    if (measure.length === 0) {
      const icon = document.createElement("span");
      icon.className = "icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = "add";
      button.append(icon);
    }
    item.append(button);
  }
  return item;
}

function isSilentSection(section) {
  return section.measures.every((measure) => measure.every((chord) => !chord.trim()));
}

function renderRestGroup(run) {
  const group = restTemplate.content.firstElementChild.cloneNode(true);
  const list = group.querySelector("ul");
  let width = 0;
  let total = 0;
  for (const { section, start } of run) {
    const count = section.measures.length;
    width += section.width;
    total += count;

    const item = document.createElement("li");
    item.className = "rest-section";
    item.tabIndex = -1;
    const name = document.createElement("span");
    name.className = "rest-name";
    name.textContent = section.name;
    item.append(name);
    if (count > 0) {
      const range = document.createElement("span");
      range.className = "rest-range";
      const end = start + count - 1;
      const first = String(start).padStart(2, "0");
      range.textContent = count === 1 ? first : `${first}–${String(end).padStart(2, "0")}`;
      range.title = count === 1 ? `Compás ${start}` : `Compases ${start} a ${end}`;
      item.append(range);
    }
    list.append(item);
    cards.set(section.id, item);
  }
  group.style.setProperty("--rest-width", Math.min(width, Math.max(...widthOptions)));
  group.querySelector(".rest-count").textContent = plural(total, "compás", "compases");
  return group;
}

function renderCards() {
  const fragment = document.createDocumentFragment();
  const silentRun = [];
  cards.clear();
  let measureNumber = 1;
  for (const section of sections) {
    const start = measureNumber;
    measureNumber += section.measures.length;
    const silent = isSilentSection(section);
    if (mode === "read" && silent) {
      silentRun.push({ section, start });
      continue;
    }
    if (silentRun.length) {
      fragment.append(renderRestGroup(silentRun));
      silentRun.length = 0;
    }
    const card = sectionTemplate.content.firstElementChild.cloneNode(true);
    card.classList.toggle("is-silent", silent);
    card.dataset.section = section.id;
    card.tabIndex = -1;
    card.querySelector(".section-code").textContent = section.code;
    card.querySelector("h3").textContent = section.name;
    card.querySelector(".bar-count").textContent = plural(section.measures.length, "compás", "compases");
    const measures = card.querySelector(".measures");
    measures.style.setProperty("--measure-count", Math.max(1, section.measures.length));
    measures.append(...section.measures.map((measure, index) => renderMeasure(measure, start + index, section.measureIds[index])));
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
  if (silentRun.length) fragment.append(renderRestGroup(silentRun));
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
  const measureId = localId("measure");
  pendingMeasures.set(songStorageKeyPrefix(song.id) + measureId, section.id);
  section.measureIds = [...section.measureIds, measureId];
  section.measures = [...section.measures, []];
  savePreferences();
  renderSong();
  renderCards();
  renderEditor();
}

function chordValue({ note, accidental, suffix, raw }) {
  return note ? note + accidental + suffix.trim() : raw;
}

function registerMeasureEditor() {
  if (!measureDialog) return;
  const form = $("#measure-form");
  const preview = $("#measure-preview-list");
  const suffix = $("#chord-suffix");
  const addChord = $("#add-chord");
  const removeChord = $("#remove-chord");
  const controls = form.querySelectorAll("[data-chord-field]");
  let draft = null;

  function renderDraft() {
    const active = draft.chords[draft.selected];
    const accidentals = { b: "♭", "#": "♯", "♮": "" };
    const values = { ...active, accidental: accidentals[active.accidental] ?? active.accidental };
    for (const control of controls) {
      control.setAttribute("aria-pressed", String(control.dataset.value === values[control.dataset.chordField]));
    }
    if (suffix.value !== active.suffix) suffix.value = active.suffix;
    addChord.disabled = !chordValue(active);
    removeChord.disabled = draft.chords.length === 1 && !chordValue(active);

    const focusPreview = preview.contains(document.activeElement);
    const scrollLeft = preview.scrollLeft;
    const buttons = draft.chords.map((chord, index) => {
      const value = chordValue(chord);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "measure-chord";
      button.dataset.index = index;
      button.setAttribute("aria-pressed", String(index === draft.selected));
      button.setAttribute("aria-label", `Acorde ${index + 1} ${value || "sin nota"}`);
      if (value) {
        button.append(renderChord(value));
      } else {
        const placeholder = document.createElement("span");
        placeholder.className = "chord-placeholder";
        placeholder.textContent = "Elige una nota";
        button.append(placeholder);
      }
      return button;
    });
    preview.replaceChildren(...buttons);
    preview.scrollLeft = scrollLeft;
    const selected = buttons[draft.selected];
    if (focusPreview) selected.focus({ preventScroll: true });
    const bounds = preview.getBoundingClientRect();
    const activeBounds = selected.getBoundingClientRect();
    if (activeBounds.left < bounds.left) preview.scrollLeft += activeBounds.left - bounds.left - 2;
    else if (activeBounds.right > bounds.right) preview.scrollLeft += activeBounds.right - bounds.right + 2;
  }

  board.addEventListener("click", (event) => {
    const button = event.target.closest(".measure-edit");
    if (!button || mode !== "edit" || document.querySelector("dialog[open]")) return;
    const sectionId = button.closest(".section-card").dataset.section;
    const measureId = button.closest(".measure").dataset.measure;
    const section = getSection(sectionId);
    const index = section?.measureIds.indexOf(measureId) ?? -1;
    if (index < 0) return;
    const chords = section.measures[index].map(chordParts);
    if (!chords.length) chords.push(chordParts(""));
    draft = { sectionId, measureId, number: button.dataset.number, chords, selected: 0 };
    $("#measure-title").textContent = `Compás ${draft.number}`;
    $("#measure-section").textContent = section.name;
    applyCardStyle(section, $("#measure-preview"));
    preview.scrollLeft = 0;
    renderDraft();
    measureDialog.scrollTop = 0;
    measureDialog.showModal();
  });

  preview.addEventListener("click", (event) => {
    const button = event.target.closest("[data-index]");
    if (!button) return;
    draft.selected = Number(button.dataset.index);
    renderDraft();
  });
  form.addEventListener("click", (event) => {
    const button = event.target.closest("[data-chord-field]");
    if (!button) return;
    draft.chords[draft.selected][button.dataset.chordField] = button.dataset.value;
    renderDraft();
  });
  suffix.addEventListener("input", () => {
    draft.chords[draft.selected].suffix = suffix.value;
    renderDraft();
  });
  addChord.addEventListener("click", () => {
    const empty = draft.chords.findIndex((chord) => !chordValue(chord));
    if (empty >= 0) {
      draft.selected = empty;
    } else {
      draft.selected = draft.chords.length;
      draft.chords.push(chordParts(""));
    }
    renderDraft();
    form.querySelector('[data-chord-field="note"]').focus({ preventScroll: true });
  });
  removeChord.addEventListener("click", () => {
    draft.chords.splice(draft.selected, 1);
    if (!draft.chords.length) draft.chords.push(chordParts(""));
    draft.selected = Math.min(draft.selected, draft.chords.length - 1);
    renderDraft();
    preview.children[draft.selected].focus({ preventScroll: true });
  });
  $("#cancel-measure").addEventListener("click", () => measureDialog.close());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!draft || mode !== "edit") return;
    const section = getSection(draft.sectionId);
    const index = section?.measureIds.indexOf(draft.measureId) ?? -1;
    if (index < 0) return;
    const chords = draft.chords.map(chordValue).filter(Boolean);
    const previous = section.measures[index];
    if (chords.length !== previous.length || chords.some((chord, position) => chord !== previous[position])) {
      const key = chordStorageKey(song.id, section.id, draft.measureId);
      pendingChords.set(key, JSON.stringify(chords));
      section.measures = section.measures.map((measure, position) => position === index ? chords : measure);
      savePreferences();
      renderCards();
      $("#announcement").textContent = `Se actualizó el cifrado del compás ${draft.number}.`;
    }
    measureDialog.close();
  });
  measureDialog.addEventListener("close", () => {
    if (!draft || measureDialog.open) return;
    const card = cards.get(draft.sectionId);
    const measure = Array.from(card?.querySelectorAll(".measure") ?? [])
      .find((item) => item.dataset.measure === draft.measureId);
    measure?.querySelector(".measure-edit").focus({ preventScroll: true });
    draft = null;
  });
}

function registerBlockGestures() {
  let press = null;
  let resize = null;
  const resizeTouches = new Set();

  function cancelPress() {
    if (!press) return;
    clearTimeout(press.timer);
    press = null;
  }

  board.addEventListener("pointerdown", (event) => {
    cancelPress();
    const card = event.target.closest(".section-card");
    if (mode !== "edit" || !event.isPrimary || event.button !== 0 || drag || resizeTouches.size || !card || event.target.closest("button:not(.measure-edit)")) return;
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
  window.addEventListener("blur", () => {
    cancelPress();
    finishResize(false);
    resizeTouches.clear();
  });
  board.addEventListener("contextmenu", (event) => {
    if (mode === "edit" && event.target.closest(".section-card") && (press || event.pointerType === "touch")) {
      event.preventDefault();
    }
  });

  function distanceBetween(first, second) {
    return Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
  }

  function finishResize(commit) {
    if (!resize) return;
    const { card, section, width } = resize;
    resize = null;
    card.classList.remove("is-resizing");
    if (width === section.width) return;
    if (commit && mode === "edit" && card.isConnected) {
      section.width = width;
      savePreferences();
      $("#announcement").textContent = `${section.name}, ancho ${widthOptions.indexOf(width) + 1} de ${widthOptions.length}.`;
    } else {
      applyCardWidth(section.width, card);
    }
  }

  board.addEventListener("touchstart", (event) => {
    if (resizeTouches.size && event.touches.length === 1) {
      // The previous touch targets may have been removed during a chart change.
      resizeTouches.clear();
      finishResize(false);
    }
    if (resizeTouches.size) {
      event.preventDefault();
      for (const touch of Array.from(event.changedTouches)) resizeTouches.add(touch.identifier);
      if (event.touches.length > 2) finishResize(false);
      return;
    }
    if (mode !== "edit" || event.touches.length !== 2 || !event.cancelable || drag?.active || document.querySelector("dialog[open]")) return;
    const [first, second] = Array.from(event.touches);
    const card = first.target.closest(".section-card");
    if (!card || card !== second.target.closest(".section-card")) return;
    const section = getSection(card.dataset.section);
    const startDistance = distanceBetween(first, second);
    if (!section || !startDistance) return;

    event.preventDefault();
    cancelPress();
    if (drag) clearDrag();
    resizeTouches.add(first.identifier);
    resizeTouches.add(second.identifier);
    resize = { card, section, startDistance, step: Math.max(24, startDistance / 4), width: section.width };
    card.classList.add("is-resizing");
  }, { passive: false });

  board.addEventListener("touchmove", (event) => {
    if (!resizeTouches.size) return;
    if (event.cancelable) event.preventDefault();
    if (!resize) return;
    const { card, section, startDistance, step } = resize;
    if (!event.cancelable || mode !== "edit" || !card.isConnected || event.touches.length !== 2) {
      finishResize(false);
      return;
    }

    const distance = distanceBetween(...Array.from(event.touches));
    const offset = Math.trunc((startDistance - distance) / step);
    const index = within(widthOptions.indexOf(section.width) + offset, [0, widthOptions.length - 1], 0);
    const width = widthOptions[index];
    if (width === resize.width) return;
    resize.width = width;
    applyCardWidth(width, card);
  }, { passive: false });

  for (const type of ["touchend", "touchcancel"]) {
    board.addEventListener(type, (event) => {
      let released = false;
      for (const touch of Array.from(event.changedTouches)) {
        if (resizeTouches.delete(touch.identifier)) released = true;
      }
      if (!released) return;
      if (event.cancelable) event.preventDefault();
      finishResize(type === "touchend");
    }, { passive: false });
  }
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

function clearDrag() {
  const { card, target, handle, pointer, preview } = drag;
  drag = null;
  if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  cancelAnimationFrame(gestureFrame);
  preview?.remove();
  card.classList.remove("is-dragging");
  target?.classList.remove("drop-target");
  document.body.classList.remove("dragging");
}

function finishDrag(event) {
  if (drag?.pointer !== event.pointerId) return;
  if (drag.active && event.type === "pointerup") {
    drag.x = event.clientX;
    drag.y = event.clientY;
    markDropTarget();
  }
  const { id, target } = drag;
  clearDrag();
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

function activateSong(data) {
  showSong(data);
  try {
    localStorage.setItem(activeSongKey, song.id);
  } catch {
    // Song selection still works when the browser blocks storage.
  }
  window.scrollTo(0, 0);
  $("#announcement").textContent = `Se seleccionó «${song.title}».`;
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
    stopSetlist();
    activateSong(data);
    menuDialog.close();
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

function* localEntries(prefix) {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix)) continue;
    const value = localStorage.getItem(key);
    if (value !== null) yield [key, value];
  }
}

function storedEntries(prefix, sessionEntries) {
  const entries = new Map(sessionEntries);
  try {
    for (const [key, value] of localEntries(prefix)) {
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

function readLocalSong(id, value) {
  if (!value) return null;
  try {
    const chart = JSON.parse(value);
    return chart?.id === id && typeof chart.title === "string" && typeof chart.artist === "string"
      && Array.isArray(chart.sections) && chart.sections.every(isChartSection) ? chart : null;
  } catch {
    return null;
  }
}

function readSongDetails(value) {
  if (!value) return null;
  try {
    const { title, artist, style, key, tempo, meter } = JSON.parse(value);
    const valid = typeof title === "string" && title.trim() && typeof artist === "string" && artist.trim()
      && [style, key, meter].every((field) => field === null || typeof field === "string")
      && (tempo === null || (Number.isFinite(tempo) && tempo > 0));
    return valid ? { title, artist, style, key, tempo, meter } : null;
  } catch {
    return null;
  }
}

function loadSongDetails(id) {
  try {
    const value = pendingSongDetails.get(id) ?? localStorage.getItem(songDetailsPrefix + id);
    return readSongDetails(value);
  } catch {
    return null;
  }
}

function availableSongs() {
  const songs = [...catalog];
  for (const [id, value] of storedEntries(songStoragePrefix, sessionSongs)) {
    const chart = readLocalSong(id, value);
    if (chart) songs.push(chart);
  }
  return songs.map((entry) => ({ ...entry, ...loadSongDetails(entry.id) }));
}

async function loadActiveChart(songs, activeId) {
  const first = catalog[0];
  const active = songs.find((entry) => entry.id === activeId) ?? first;
  try {
    return await readSong(active);
  } catch (error) {
    if (active === first) throw error;
    return readSong(first);
  }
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
  for (const { artist } of catalog) {
    const key = nameKey(artist);
    if (!bands.has(key)) bands.set(key, { name: artist, songs: [] });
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

function setCreationError(message = "", field = createName) {
  const error = createForm.querySelector('[role="alert"]');
  error.textContent = message;
  error.hidden = !message;
  createForm.querySelector('[aria-invalid="true"]')?.removeAttribute("aria-invalid");
  if (message) {
    field.setAttribute("aria-invalid", "true");
    field.focus();
  }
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

function createSong(details, band) {
  const id = localId("local-song");
  const chart = { id, ...details, sections: [] };
  const saved = saveEntry(songStoragePrefix, sessionSongs, id, JSON.stringify(chart));
  showMenuView("songs", { ...band, songs: [...band.songs, chart] });
  setMenuStatus(saved ? "Canción creada." : "Canción creada para esta sesión. El navegador no permitió guardarla.");
  Array.from(menuList.querySelectorAll("[data-song]"))
    .find((button) => button.dataset.song === id)?.focus();
}

function editSongDetails(details) {
  if (!pendingSongDetails.has(song.id)
    && Object.entries(details).every(([field, value]) => value === (song[field] ?? null))) {
    menuDialog.close();
    return;
  }
  const saved = saveEntry(songDetailsPrefix, pendingSongDetails, song.id, JSON.stringify(details));
  if (saved) pendingSongDetails.delete(song.id);
  Object.assign(song, details);
  hasSavedChanges = true;
  renderSong();
  setFooter();
  menuDialog.close();
  $("#announcement").textContent = saved
    ? `Se guardaron los datos de «${song.title}».`
    : `Los cambios de «${song.title}» se conservarán durante esta sesión.`;
}

function fillSongFields(artist, details) {
  const fields = createForm.elements;
  fields.artist.replaceChildren(...Array.from(getBands(), ([key, band]) => new Option(band.name, key)));
  fields.artist.value = nameKey(artist);
  for (const field of ["style", "key", "tempo", "meter"]) {
    fields[field].value = details?.[field] ?? "";
  }
}

function submitCreation(event) {
  event.preventDefault();
  const { name, band } = menuView;
  const title = createName.value.trim().normalize("NFC");
  if (name === "newBand") {
    if (title) createBand(title);
    else setCreationError("Escribe el nombre de la banda.");
    return;
  }
  const editing = name === "editSong";
  if (!title) {
    setCreationError("Escribe el título de la canción.");
    return;
  }

  const fields = createForm.elements;
  const bands = getBands();
  const target = songFields ? bands.get(fields.artist.value) : bands.get(nameKey(band.name)) ?? band;
  if (!target) {
    setCreationError("Elige una banda para la canción.", fields.artist);
    return;
  }
  const currentId = editing ? song.id : null;
  if (target.songs.some((entry) => entry.id !== currentId && nameKey(entry.title) === nameKey(title))) {
    setCreationError("Ya existe una canción con ese título en esta banda.");
    return;
  }

  const tempo = fields.tempo?.value ? fields.tempo.valueAsNumber : null;
  if (fields.tempo?.validity.badInput || (tempo !== null && (!Number.isFinite(tempo) || tempo <= 0))) {
    setCreationError("Escribe un tempo mayor que cero en BPM.", fields.tempo);
    return;
  }
  const details = { title, artist: target.name, tempo };
  for (const field of ["style", "key", "meter"]) {
    details[field] = fields[field]?.value.trim().normalize("NFC") || null;
  }
  if (editing) editSongDetails(details);
  else createSong(details, target);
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

function readSetlist(value) {
  try {
    const saved = JSON.parse(value);
    if (Array.isArray(saved?.songIds) && saved.songIds.every((id) => typeof id === "string" && id)) {
      return { songIds: [...new Set(saved.songIds)], playing: saved.playing === true };
    }
  } catch {
    // A malformed setlist can be replaced without affecting the songs.
  }
  return null;
}

function loadSetlist() {
  setlist = { songIds: [], playing: false };
  try {
    setlist = readSetlist(localStorage.getItem(setlistKey)) ?? setlist;
  } catch {
    // The setlist can still be used during the current session.
  }
}

function saveSetlist() {
  try {
    localStorage.setItem(setlistKey, JSON.stringify(setlist));
    return true;
  } catch {
    return false;
  }
}

function setlistEntries() {
  const catalogById = new Map(availableSongs().map((entry) => [entry.id, entry]));
  return setlist.songIds.map((id) => catalogById.get(id)).filter(Boolean);
}

function renderSetlistPlayer() {
  const player = $("#setlist-player");
  if (!player) return;
  const entries = setlist.playing ? setlistEntries() : [];
  const position = entries.findIndex((entry) => entry.id === song?.id);
  player.hidden = position < 0;
  document.body.classList.toggle("setlist-playing", !player.hidden);
  if (player.hidden) return;

  const progress = $("#setlist-progress");
  progress.max = entries.length;
  progress.value = position + 1;
  $("#setlist-position").value = `${position + 1} de ${entries.length}`;
  $("#setlist-prev").disabled = Boolean(setlistRequest) || position === 0;
  $("#setlist-next").disabled = Boolean(setlistRequest) || position === entries.length - 1;
}

function setSetlistStatus(message = "") {
  const status = $("#setlist-player-status");
  if (!status) return;
  status.textContent = message;
  status.hidden = !message;
}

function cancelSetlistRequest() {
  if (!setlistRequest) return;
  setlistRequest.abort();
  setlistRequest = null;
  renderSetlistPlayer();
}

function stopSetlist() {
  cancelSetlistRequest();
  if (setlist.playing) {
    setlist.playing = false;
    saveSetlist();
  }
  setSetlistStatus();
  renderSetlistPlayer();
}

async function playSetlistPage(entry, starting = false) {
  if (!entry || setlistRequest) return;
  const request = new AbortController();
  setlistRequest = request;
  const startButton = $("#start-setlist");
  if (starting) {
    startButton.disabled = true;
    setMenuStatus("Cargando canción…");
  }
  setSetlistStatus();
  renderSetlistPlayer();

  try {
    const data = entry.id === song.id ? null : await readSong(entry, request.signal);
    if (request.signal.aborted) return;
    if (starting) {
      setlist.playing = true;
      saveSetlist();
      setMode("read");
    }
    if (data) activateSong(data);
    else window.scrollTo(0, 0);
    if (starting) menuDialog.close();
  } catch (error) {
    if (!request.signal.aborted) {
      const message = "No se pudo cargar la canción. Vuelve a intentarlo.";
      if (starting) setMenuStatus(message);
      else setSetlistStatus(message);
      console.error(error);
    }
  } finally {
    if (setlistRequest === request) {
      setlistRequest = null;
      if (starting) startButton.disabled = false;
      renderSetlistPlayer();
    }
  }
}

function changeSetlistPage(offset) {
  if (!setlist.playing) return;
  const entries = setlistEntries();
  const position = entries.findIndex((entry) => entry.id === song.id);
  if (position >= 0) playSetlistPage(entries[position + offset]);
}

function setSetlistMenuCount(count) {
  const context = $("#menu-context");
  context.textContent = plural(count, "canción", "canciones");
  context.hidden = false;
}

function renderSetlistOrder() {
  const entries = setlistEntries();
  const choose = creationMenuItem("choose-setlist-songs", "Elegir canciones", () => showMenuView("setlistSongs"));
  menuList.replaceChildren(choose, ...entries.map((entry, index) => setlistOrderRow(entry, index, entries.length)));
  setSetlistMenuCount(entries.length);
  $("#setlist-menu-actions").hidden = entries.length === 0;
  $("#start-setlist").hidden = entries.length === 0;
  $("#start-setlist").disabled = Boolean(setlistRequest);
}

function moveSetlistSong(id, offset) {
  const songIds = setlistEntries().map((entry) => entry.id);
  const from = songIds.indexOf(id);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= songIds.length) return;
  [songIds[from], songIds[to]] = [songIds[to], songIds[from]];
  setlist.songIds = songIds;
  const saved = saveSetlist();
  renderSetlistOrder();
  renderSetlistPlayer();
  setMenuStatus(saved ? "" : "El setlist se conserva durante esta sesión.");

  const row = Array.from(menuList.children).find((item) => item.dataset.setlistSong === id);
  const control = row?.querySelector(`[data-setlist-move="${offset}"]:not(:disabled)`)
    ?? row?.querySelector("button:not(:disabled)");
  control?.focus();
}

function setlistOrderRow(entry, index, total) {
  const row = $("#setlist-row-template").content.firstElementChild.cloneNode(true);
  row.dataset.setlistSong = entry.id;
  row.querySelector(".navigation-code").textContent = String(index + 1);
  row.querySelector(".navigation-title").textContent = entry.title;
  row.querySelector(".navigation-detail").textContent = entry.artist;
  if (setlist.playing && entry.id === song?.id) row.setAttribute("aria-current", "true");
  for (const button of row.querySelectorAll("[data-setlist-move]")) {
    const offset = Number(button.dataset.setlistMove);
    button.setAttribute("aria-label", `${offset < 0 ? "Subir" : "Bajar"} ${entry.title}`);
    button.disabled = index + offset < 0 || index + offset >= total;
    button.addEventListener("click", () => moveSetlistSong(entry.id, offset));
  }
  return row;
}

function setlistChoice(entry) {
  const item = makeMenuItem(entry.title, entry.artist);
  const button = item.firstElementChild;
  const selected = item.querySelector(".navigation-end");
  const icon = item.querySelector(".navigation-icon");
  icon.classList.add("icon");
  icon.textContent = "music_note";
  button.classList.add("setlist-choice");

  function updateChoice() {
    const checked = setlist.songIds.includes(entry.id);
    button.setAttribute("aria-pressed", String(checked));
    selected.textContent = checked ? "check" : "";
  }
  updateChoice();
  button.addEventListener("click", () => {
    const songIds = setlistEntries().map((song) => song.id);
    setlist.songIds = songIds.includes(entry.id)
      ? songIds.filter((id) => id !== entry.id)
      : [...songIds, entry.id];
    if (!setlist.songIds.includes(song.id)) setlist.playing = false;
    const saved = saveSetlist();
    updateChoice();
    setSetlistMenuCount(setlist.songIds.length);
    renderSetlistPlayer();
    setMenuStatus(saved ? "" : "El setlist se conserva durante esta sesión.");
  });
  return item;
}

function exportBackup() {
  const entries = new Map();
  let message = "Respaldo JSON generado.";
  try {
    for (const [key, value] of localEntries(appStoragePrefix)) entries.set(key, value);
  } catch {
    message = "Se exportaron los datos disponibles en esta sesión.";
  }
  for (const [prefix, records] of sessionRecords) {
    for (const [key, value] of records) {
      if (prefix === songDetailsPrefix || !entries.has(prefix + key)) entries.set(prefix + key, value);
    }
  }
  if (hasSavedChanges && !storageAvailable) {
    entries.set(appStoragePrefix + song.id, JSON.stringify(currentPreferences()));
  }
  if (setlist.songIds.length || entries.has(setlistKey)) entries.set(setlistKey, JSON.stringify(setlist));
  entries.set(activeSongKey, song.id);

  const now = new Date();
  const backup = {
    app: backupFormat,
    version: backupVersion,
    exportedAt: now.toISOString(),
    entries: Object.fromEntries(entries)
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }));
  const download = document.createElement("a");
  download.href = url;
  download.download = `NeonBook-respaldo-${now.toLocaleDateString("sv-SE")}.json`;
  download.hidden = true;
  menuDialog.append(download);
  download.click();
  download.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  setMenuStatus(message);
}

function isBackupEntry(key, value) {
  if (!key.startsWith(appStoragePrefix) || key === appStoragePrefix || typeof value !== "string") return false;
  if (key === activeSongKey || key.startsWith(bandStoragePrefix) || key.startsWith(measureStoragePrefix)) return Boolean(value.trim());
  if (key === setlistKey) return readSetlist(value) !== null;
  if (key.startsWith(songStoragePrefix)) return Boolean(readLocalSong(key.slice(songStoragePrefix.length), value));
  if (key.startsWith(songDetailsPrefix)) return readSongDetails(value) !== null;
  if (key.startsWith(chordStoragePrefix)) return readSavedChords(value) !== null;
  try {
    const record = JSON.parse(value);
    if (key.startsWith(blockStoragePrefix)) return isChartSection(record) && key.endsWith(`:${record.id}`);
    return record !== null && typeof record === "object" && !Array.isArray(record);
  } catch {
    return false;
  }
}

function readBackup(text) {
  const invalid = "El archivo no es un respaldo válido de NeonBook.";
  let backup;
  try {
    backup = JSON.parse(text);
  } catch {
    throw new Error(invalid);
  }
  if (backup?.app !== backupFormat) throw new Error(invalid);
  if (backup.version !== backupVersion) throw new Error("Esta versión del respaldo no es compatible con NeonBook.");
  if (!backup.entries || typeof backup.entries !== "object" || Array.isArray(backup.entries)) throw new Error(invalid);
  const entries = new Map(Object.entries(backup.entries));
  for (const [key, value] of entries) {
    if (!isBackupEntry(key, value)) throw new Error(invalid);
  }
  return entries;
}

function writeBackupEntries(previous, next) {
  // Free space from replaced entries before writing the new snapshot.
  for (const [key, value] of previous) {
    if (next.get(key) !== value) localStorage.removeItem(key);
  }
  for (const [key, value] of next) {
    if (previous.get(key) !== value) localStorage.setItem(key, value);
  }
}

function replaceBackupEntries(entries) {
  let previous;
  try {
    previous = new Map(localEntries(appStoragePrefix));
  } catch {
    throw new Error("No se pudo acceder al almacenamiento del dispositivo.");
  }
  try {
    writeBackupEntries(previous, entries);
  } catch {
    try {
      writeBackupEntries(entries, previous);
    } catch {
      throw new Error("La restauración se interrumpió. Conserva el archivo de respaldo para reintentar.");
    }
    throw new Error("No se pudo restaurar el respaldo. Se conservaron los datos anteriores.");
  }
}

function setBackupReady(ready) {
  $("#restore-backup").disabled = !ready;
  $("#backup-replace").hidden = !ready;
}

function resetBackupImport() {
  backupRead++;
  selectedBackup = null;
  if (backupImport) {
    backupImport.reset();
    setBackupReady(false);
  }
}

async function selectBackup(event) {
  const read = ++backupRead;
  const file = event.target.files[0];
  selectedBackup = null;
  setBackupReady(false);
  setMenuStatus("");
  if (!file) return;

  setMenuStatus("Leyendo respaldo…");
  try {
    const entries = readBackup(await file.text());
    if (read !== backupRead) return;
    selectedBackup = entries;
    setBackupReady(true);
    setMenuStatus("");
  } catch (error) {
    if (read === backupRead) {
      setMenuStatus(error instanceof DOMException ? "No se pudo leer el archivo." : error.message);
    }
  }
}

async function restoreBackup(event) {
  event.preventDefault();
  const entries = selectedBackup;
  if (!entries || $("#restore-backup").disabled) return;
  $("#restore-backup").disabled = true;
  setMenuStatus("Restaurando respaldo…");

  const active = entries.get(activeSongKey);
  const local = readLocalSong(active, entries.get(songStoragePrefix + active));
  let restored;
  try {
    restored = await loadActiveChart(local ? [...catalog, local] : catalog, active);
  } catch {
    if (selectedBackup === entries) {
      setBackupReady(true);
      setMenuStatus("No se pudo cargar el cifrado del respaldo. Se conservaron los datos anteriores.");
    }
    return;
  }
  if (selectedBackup !== entries) return;
  try {
    replaceBackupEntries(entries);
  } catch (error) {
    setBackupReady(true);
    setMenuStatus(error.message);
    return;
  }

  for (const [, records] of sessionRecords) records.clear();
  loadSetlist();
  setSetlistStatus();
  showSong(restored);
  showMenuView("data");
  setMenuStatus("Respaldo restaurado.");
}

function dataMenuItems() {
  const actions = [
    { id: "export-backup-action", title: "Exportar", detail: "Descargar respaldo JSON", icon: "arrow_downward", run: exportBackup },
    { id: "import-backup-action", title: "Importar", detail: "Restaurar desde un archivo JSON", icon: "arrow_upward", run: () => {
      showMenuView("import");
      $("#backup-file")?.click();
    } }
  ];
  return actions.map(({ id, title, detail, icon, run }) => {
    const item = makeMenuItem(title, detail);
    const button = item.firstElementChild;
    const mark = item.querySelector(".navigation-icon");
    mark.classList.add("icon");
    mark.textContent = icon;
    button.id = id;
    button.addEventListener("click", run);
    return item;
  });
}

function showMenuView(name, band = null) {
  cancelSongRequest();
  cancelSetlistRequest();
  resetBackupImport();
  setMenuStatus("");
  menuView = { name, band };
  const home = name === "home";
  const creatingSong = name === "newSong";
  const editingSong = name === "editSong";
  const songForm = creatingSong || editingSong;
  const showingForm = name === "newBand" || songForm;
  const importing = name === "import";
  const choosingSetlist = name === "setlistSongs";
  const title = $("#menu-title");
  const context = $("#menu-context");
  title.textContent = menuTitles[name];
  context.textContent = band?.name ?? "";
  context.hidden = !band;
  const back = $("#menu-back");
  back.hidden = home || editingSong;
  let backLabel = "Volver al menú";
  if (importing) backLabel = "Volver a Data";
  else if (choosingSetlist) backLabel = "Volver a Setlist";
  else if (creatingSong) backLabel = "Volver a canciones";
  else if (band || showingForm) backLabel = "Volver a bandas";
  back.setAttribute("aria-label", backLabel);
  $("#menu-home").hidden = !home;
  menuList.hidden = home || showingForm || importing;
  if (createForm) createForm.hidden = !showingForm;
  if (backupImport) backupImport.hidden = !importing;
  const setlistActions = $("#setlist-menu-actions");
  if (setlistActions) {
    setlistActions.hidden = name !== "setlist" && !choosingSetlist;
    $("#start-setlist").hidden = true;
    $("#setlist-picker-done").hidden = !choosingSetlist;
  }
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
    case "setlist":
      renderSetlistOrder();
      break;
    case "setlistSongs":
      menuList.replaceChildren(...availableSongs().map(setlistChoice));
      setSetlistMenuCount(setlistEntries().length);
      break;
    case "data":
      menuList.replaceChildren(...dataMenuItems());
      break;
    default:
      menuList.replaceChildren();
  }
  if (showingForm) {
    createForm.reset();
    if (editingSong) createName.value = song.title;
    createForm.querySelector("label").textContent = songForm ? "Título de la canción" : "Nombre de la banda";
    if (songFields) {
      songFields.hidden = !songForm;
      songFields.disabled = !songForm;
      if (songForm) fillSongFields(editingSong ? song.artist : band.name, editingSong ? song : null);
    }
    const submitLabel = $("#create-submit-label");
    if (submitLabel) {
      submitLabel.textContent = editingSong ? "Guardar cambios" : creatingSong ? "Crear canción" : "Crear banda";
      submitLabel.nextElementSibling.textContent = editingSong ? "check" : "add";
    }
    setCreationError();
  }
  menuDialog.scrollTop = 0;
  if (menuDialog.open) {
    const target = showingForm ? createName : title;
    target.focus({ preventScroll: !showingForm });
  }
}

function goBackInMenu() {
  const { name, band } = menuView;
  if (name === "import") {
    showMenuView("data");
    $("#import-backup-action")?.focus();
  } else if (name === "setlistSongs") {
    showMenuView("setlist");
    $("#choose-setlist-songs")?.focus();
  } else if (name === "newSong") {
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
  editSongButton?.addEventListener("click", () => {
    if (mode !== "edit") return;
    showMenuView("editSong");
    menuDialog.showModal();
    createName.focus({ preventScroll: true });
  });
  for (const item of document.querySelectorAll("[data-menu-view]")) {
    item.addEventListener("click", () => showMenuView(item.dataset.menuView));
  }
  $("#menu-back").addEventListener("click", goBackInMenu);
  createForm?.addEventListener("submit", submitCreation);
  createForm?.addEventListener("input", () => setCreationError());
  $("#backup-file")?.addEventListener("change", selectBackup);
  backupImport?.addEventListener("submit", restoreBackup);
  $("#start-setlist")?.addEventListener("click", () => playSetlistPage(setlistEntries()[0], true));
  $("#setlist-picker-done")?.addEventListener("click", goBackInMenu);
  menuDialog.addEventListener("close", () => {
    cancelSongRequest();
    cancelSetlistRequest();
    resetBackupImport();
    toggle.setAttribute("aria-expanded", "false");
    if (menuView.name === "editSong") editSongButton?.focus({ preventScroll: true });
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
  sections.push({ ...block, measureIds: originalMeasureIds(block), appearance: { ...block.appearance } });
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
  registerMeasureEditor();
  registerBlockGestures();
  for (const button of document.querySelectorAll("[data-mode]")) {
    button.addEventListener("click", () => setMode(button.dataset.mode));
  }
  $("#zoom-out").addEventListener("click", () => setZoom(zoom - 10));
  $("#zoom-in").addEventListener("click", () => setZoom(zoom + 10));
  $("#setlist-prev")?.addEventListener("click", () => changeSetlistPage(-1));
  $("#setlist-next")?.addEventListener("click", () => changeSetlistPage(1));
  $("#setlist-exit")?.addEventListener("click", stopSetlist);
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
    loadSetlist();
    const initial = await loadActiveChart(availableSongs(), savedSongId());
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
