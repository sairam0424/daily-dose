// Service worker for The Daily Dose: keeps opened pages readable offline.
// Plain JavaScript, served as written; tests/sw.test.ts runs this same file.
//
// To switch it off for everyone, set KILL to true and deploy. Never delete or
// rename this file, and never roll back to a deployment that lacks it: an
// installed worker stays on the reader's device until it receives a newer one.

const KILL = false;

// tests/pwa-build.test.ts prints the new value when a precached file or this
// list changes. Without it installed readers keep the old files.
const SHELL_VERSION = "ba611b20754d";
const PRECACHE_URLS = [
  "/offline.html",
  "/icons/icon-192.png",
  "/fonts/fraunces-variable-normal.woff2",
  "/fonts/newsreader-variable-normal.woff2",
  "/fonts/newsreader-400-italic.woff2",
  "/fonts/jetbrains-mono-500.woff2",
];

const SHELL_CACHE = `dd-shell-${SHELL_VERSION}`;
// These three keep their names across updates so saved pages survive a deploy.
const PAGE_CACHE = "dd-pages-v1";
const ASSET_CACHE = "dd-assets-v1";
const DATA_CACHE = "dd-data-v1";
const PAGE_LIMIT = 30;
const ASSET_LIMIT = 80;
const DATA_LIMIT = 12;
const SLOW_NETWORK_MS = 3000;

// Never answered from here: private, must be current, or not ours to keep.
const LIVE_PATHS = [
  "/latest.json",
  "/edition.json",
  "/rss.xml",
  "/robots.txt",
  "/llms.txt",
  "/sw.js",
  "/manifest.webmanifest",
];
const LIVE_PREFIXES = [
  "/stats",
  "/rss/",
  "/sitemap",
  "/_vercel/",
  "/_image",
  "/_server-islands/",
];

// Runs in the page, not here: it is appended to a saved copy as a script. The
// browser finds <main>, so this worker never has to search a page that holds
// other people's headlines for a place to write into.
function addSavedLine() {
  const main = document.querySelector("main");
  if (!main) return;
  const line = document.createElement("p");
  line.setAttribute("data-saved-copy", "");
  line.setAttribute("role", "status");
  line.style.cssText =
    "margin:0 0 1rem;padding:0.6rem 0.75rem;border:1px solid var(--rule);" +
    "color:var(--ink-soft);font-size:0.9rem;text-align:center";
  line.textContent =
    "Saved copy. The latest page could not be loaded, so this may not be the newest edition. ";
  const reload = document.createElement("a");
  reload.setAttribute("href", "");
  reload.textContent = "Reload";
  line.appendChild(reload);
  main.prepend(line);
}

const SAVED_LINE_SCRIPT = `<script>(${addSavedLine})()</script>`;

function isLive(pathname) {
  return (
    LIVE_PATHS.includes(pathname) ||
    LIVE_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

/** Which rule applies: "page", "file", "data", or "" to stay out of the way. */
function routeFor(request) {
  if (request.method !== "GET" || request.headers.has("authorization"))
    return "";
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || isLive(url.pathname)) return "";
  if (request.mode === "navigate") return "page";
  if (/^\/(_astro|fonts|icons)\//.test(url.pathname)) return "file";
  if (/^\/archive\/(search|gist\/[\w-]+)\.json$/.test(url.pathname))
    return "data";
  return "";
}

/** One entry per page: no query string, and always a trailing slash. */
function pageKey(href) {
  const { origin, pathname } = new URL(href);
  const isFile = /\.[a-z0-9]+$/i.test(pathname);
  return (
    origin + (isFile || pathname.endsWith("/") ? pathname : `${pathname}/`)
  );
}

function isStorable(response, requiredType) {
  if (
    response.status !== 200 ||
    response.type !== "basic" ||
    response.redirected
  )
    return false;
  if (/no-store|private/i.test(response.headers.get("cache-control") || ""))
    return false;
  const type = response.headers.get("content-type") || "";
  return !requiredType || type.toLowerCase().startsWith(requiredType);
}

/** Stores a copy and drops the oldest entries over the limit. Never throws. */
async function save(cacheName, key, response, limit) {
  try {
    const cache = await caches.open(cacheName);
    await cache.put(key, response);
    const entries = await cache.keys();
    const removable = entries.filter(
      (entry) => new URL(entry.url).pathname !== "/",
    );
    for (const entry of removable.slice(
      0,
      Math.max(0, entries.length - limit),
    )) {
      await cache.delete(entry);
    }
  } catch {
    // No room on the device: the reader still gets the response from the network.
  }
}

function savePage(key, response) {
  return isStorable(response, "text/html")
    ? save(PAGE_CACHE, key, response.clone(), PAGE_LIMIT)
    : Promise.resolve();
}

/** A copy of a saved reply's headers that still fit a rewritten body. */
function headersFor(response) {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return headers;
}

async function markedAsSaved(response) {
  const html = await response.text();
  return new Response(html + SAVED_LINE_SCRIPT, {
    status: 200,
    headers: headersFor(response),
  });
}

/** A saved reply, or nothing. Broken storage must never break a page load. */
async function fromCache(request) {
  try {
    return await caches.match(request, { ignoreVary: true });
  } catch {
    return undefined;
  }
}

async function offlinePage() {
  const saved = await fromCache(
    new URL("/offline.html", self.location.origin).href,
  );
  if (!saved) {
    return new Response("You are offline.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  // A new Response, because a redirected one cannot answer a navigation. The
  // saved headers come along so the page keeps its security policy.
  return new Response(await saved.text(), {
    status: 200,
    headers: headersFor(saved),
  });
}

/** Network first; the saved copy if the network is gone, slow or failing. */
async function answerPage(key, network) {
  const saved = await caches
    .open(PAGE_CACHE)
    .then((cache) => cache.match(key, { ignoreVary: true }))
    .catch(() => undefined);
  if (!saved) return network.catch(offlinePage);

  let timer;
  const slow = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), SLOW_NETWORK_MS);
  });
  const response = await Promise.race([network.catch(() => null), slow]);
  clearTimeout(timer);
  // Only server errors fall back. A 429 can be the host's security check, which
  // the reader has to see in order to pass it.
  if (response && response.status < 500) return response;
  return markedAsSaved(saved);
}

// Built files never change under the same name.
async function answerFile(event, request) {
  const saved = await fromCache(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (isStorable(response)) {
    event.waitUntil(
      save(ASSET_CACHE, request.url, response.clone(), ASSET_LIMIT),
    );
  }
  return response;
}

async function answerData(event, request) {
  try {
    const response = await fetch(request);
    if (isStorable(response)) {
      event.waitUntil(
        save(DATA_CACHE, request.url, response.clone(), DATA_LIMIT),
      );
    }
    return response;
  } catch (error) {
    const saved = await fromCache(request);
    if (saved) return saved;
    throw error;
  }
}

// So the app can be read offline straight after the first visit.
async function saveHomePage() {
  const home = new URL("/", self.location.origin).href;
  const response = await fetch(new Request(home, { cache: "no-cache" }));
  if (!isStorable(response, "text/html")) return;
  const html = await response.clone().text();
  await savePage(home, response);

  const files = new Set(html.match(/\/_astro\/[^"'()\s]+/g) || []);
  await Promise.all(
    [...files].map(async (path) => {
      const url = new URL(path, self.location.origin);
      // The page text includes headlines: "/_astro/../x" must not be followed.
      if (!url.pathname.startsWith("/_astro/")) return;
      const file = await fetch(url.href);
      if (isStorable(file))
        await save(ASSET_CACHE, url.href, file, ASSET_LIMIT);
    }),
  );
}

async function precache() {
  const shell = await caches.open(SHELL_CACHE);
  await shell.addAll(
    PRECACHE_URLS.map(
      (path) =>
        new Request(new URL(path, self.location.origin).href, {
          cache: "reload",
        }),
    ),
  );
  // Best effort: a failure here must not block the install.
  await saveHomePage().catch(() => {});
}

async function removeOldCaches() {
  const names = await caches.keys();
  const old = names.filter((name) =>
    KILL
      ? name.startsWith("dd-")
      : name.startsWith("dd-shell-") && name !== SHELL_CACHE,
  );
  await Promise.all(old.map((name) => caches.delete(name)));
}

self.addEventListener("install", (event) => {
  // Taking over at once is safe: pages are network first and files are hashed.
  event.waitUntil(Promise.all([self.skipWaiting(), KILL ? null : precache()]));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(removeOldCaches().then(() => self.clients.claim()));
});

if (!KILL) {
  self.addEventListener("fetch", (event) => {
    const { request } = event;
    const route = routeFor(request);
    if (route === "page") {
      const key = pageKey(request.url);
      const network = fetch(request);
      // Registered before answerPage reads the body, and outlives a slow reply.
      event.waitUntil(
        network.then((response) => savePage(key, response)).catch(() => {}),
      );
      event.respondWith(answerPage(key, network));
    } else if (route === "file") {
      event.respondWith(answerFile(event, request));
    } else if (route === "data") {
      event.respondWith(answerData(event, request));
    }
  });

  // The first page a reader opens loads before this worker is in charge.
  self.addEventListener("message", (event) => {
    const { type, url } = event.data || {};
    if (type !== "save-page" || typeof url !== "string") return;
    const target = new URL(url, self.location.origin);
    if (target.origin !== self.location.origin || isLive(target.pathname))
      return;
    event.waitUntil(
      fetch(new Request(target.href, { cache: "no-cache" }))
        .then((response) => savePage(pageKey(target.href), response))
        .catch(() => {}),
    );
  });
}
