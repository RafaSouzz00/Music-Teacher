/* MUSIC TEACHER — Service Worker (Etapa 3)
   - Arquivos essenciais: guardados na instalação (se faltar algum, a instalação falha, de propósito).
   - Arquivos opcionais: guardados quando existem, sem impedir a instalação.
   - Sons do piano (pasta samples): guardados na primeira vez em que são carregados.
   Ao publicar uma nova versão, altere o número em VERSAO. */
const VERSAO = "0.3.1";
const CACHE = "music-teacher-" + VERSAO;
const ESSENCIAIS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon-180.png",
  "./icon-192.png",
  "./icon-512.png"
];
const OPCIONAIS = [
  "./esfera.png",
  "./piano.js"
];

/* 'reload' ignora o cache HTTP do navegador, para não guardar arquivos antigos. */
function pedido(url) { return new Request(url, { cache: "reload" }); }

self.addEventListener("install", (evento) => {
  evento.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(ESSENCIAIS.map((u) => cache.add(pedido(u))));
    await Promise.all(OPCIONAIS.map((u) => cache.add(pedido(u)).catch(() => {})));
  })());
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

  const ehCodigo = req.mode === "navigate" || /\.(html|js|webmanifest)$/.test(url.pathname) || url.pathname.endsWith("/");

  if (ehCodigo) {
    /* Código do app: internet primeiro (sempre a versão mais nova); sem internet, usa a cópia guardada. */
    evento.respondWith(
      fetch(req, { cache: "no-cache" }).then((resp) => {
        if (resp && resp.ok && resp.type === "basic") {
          const copia = resp.clone();
          caches.open(CACHE).then((c) => c.put(req, copia)).catch(() => {});
        }
        return resp;
      }).catch(() =>
        caches.match(req).then((emCache) => emCache || (req.mode === "navigate" ? caches.match("./index.html") : new Response("", { status: 504, statusText: "Sem conexão" })))
      )
    );
    return;
  }

  /* Imagens e sons: cópia guardada primeiro; se não houver, busca na internet e guarda. */
  evento.respondWith(
    caches.match(req).then((emCache) => {
      if (emCache) return emCache;
      return fetch(req).then((resp) => {
        if (resp && resp.ok && resp.type === "basic") {
          const copia = resp.clone();
          caches.open(CACHE).then((c) => c.put(req, copia)).catch(() => {});
        }
        return resp;
      }).catch(() => new Response("", { status: 504, statusText: "Sem conexão" }));
    })
  );
});
