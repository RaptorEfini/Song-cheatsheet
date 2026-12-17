const scope = self.registration.scope;
const resolve = (path) => new URL(path, scope).href;
const cachePrefix = `neonbook:${scope}:`;
const cacheName = `${cachePrefix}v13`;
const catalogUrl = resolve("songs.json");
const shellFiles = new Set([
  "./",
  "app.js",
  "gaze.js",
  "styles.css",
  "manifest.webmanifest",
  "assets/space-grotesk.woff2",
  "assets/ibm-plex-mono.woff2",
  "assets/material-symbols.woff2",
  "assets/neonbook-192.png",
  "assets/neonbook-512.png",
  "assets/neonbook-maskable-512.png",
  "assets/neonbook-apple.png"
].map(resolve));

function requestFresh(url) {
  return new Request(url, { cache: "reload" });
}

async function storeCatalog(cache, response) {
  const previous = await cache.match(catalogUrl);
  const content = await response.clone().text();
  if (previous && (await previous.text()) === content) return;

  const charts = new Set(JSON.parse(content).map(({ file }) => resolve(file)));
  const localCharts = [...charts].filter((url) => url.startsWith(scope));
  // Make the new catalog available offline only after its chart files are ready.
  await cache.addAll(localCharts.map(requestFresh));
  await cache.put(catalogUrl, response);
}

async function prepareOffline() {
  const response = await fetch(requestFresh(catalogUrl));
  if (!response.ok) throw new Error(`No se pudo descargar el catálogo (${response.status}).`);
  const cache = await caches.open(cacheName);
  await Promise.all([
    cache.addAll([...shellFiles].map(requestFresh)),
    storeCatalog(cache, response)
  ]);
}

self.addEventListener("install", (event) => {
  event.waitUntil(prepareOffline());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const outdated = keys.filter((key) => key.startsWith(cachePrefix) && key !== cacheName);
    await Promise.all(outdated.map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function updateCache(key, response) {
  const cache = await caches.open(cacheName);
  if (key === catalogUrl) {
    await storeCatalog(cache, response);
  } else {
    await cache.put(key, response);
  }
}

async function networkOrCache(key, network) {
  const response = await network.catch(() => null);
  if (response?.ok) return response;
  return (await caches.match(key, { cacheName })) ?? response ?? Response.error();
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(scope)) return;

  const url = new URL(request.url);
  url.search = "";
  const isPage = request.mode === "navigate" && (url.href === scope || url.href === resolve("index.html"));
  const key = isPage ? scope : url.href;
  if (!isPage && !shellFiles.has(key) && !url.pathname.endsWith(".json")) return;

  const network = fetch(request);
  const cacheWrite = network.then(
    (response) => response.ok ? updateCache(key, response.clone()) : undefined,
    () => undefined
  );
  event.waitUntil(cacheWrite.catch((error) => console.warn("No se pudo actualizar la copia sin conexión.", error)));
  event.respondWith(networkOrCache(key, network));
});
