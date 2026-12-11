/* MUSIC TEACHER — Service Worker (Etapa 2)
   Estratégia: pré-cache dos arquivos do aplicativo e resposta offline.
   Ao publicar uma nova versão, altere o número em VERSAO. */
const VERSAO = "0.2.1";
const CACHE = "music-teacher-" + VERSAO;
const ARQUIVOS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./esfera.png",
  "./icon-180.png",
  "./icon-192.png",
  "./icon-512.png"
];

self.addEventListener("install", (evento) => {
  evento.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ARQUIVOS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (evento) => {
  evento.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(
        nomes.filter((n) => n.startsWith("music-teacher-") && n !== CACHE)
             .map((n) => caches.delete(n))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (evento) => {
  const req = evento.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  /* Pedidos para outros sites (por exemplo, o clima) não passam pelo cache. */
  if (url.origin !== self.location.origin) return;

  evento.respondWith(
    caches.match(req).then((emCache) => {
      if (emCache) return emCache;
      return fetch(req).catch(() => {
        if (req.mode === "navigate") return caches.match("./index.html");
        return new Response("", { status: 504, statusText: "Sem conexão" });
      });
    })
  );
});
