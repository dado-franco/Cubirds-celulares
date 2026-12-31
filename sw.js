/* Cubirds v44 — atualização automática do web app.
   Network-first: com internet, sempre busca a versão nova no servidor;
   o cache só entra como reserva quando está sem internet. */
'use strict';
var CACHE = 'cubirds-v45';

self.addEventListener('install', function (event) {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (nomes) {
      return Promise.all(nomes.map(function (nome) {
        return nome === CACHE ? null : caches.delete(nome);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  /* O vídeo explicativo fica fora do service worker: o navegador
     cuida sozinho dos pedaços (range) e da reprodução. */
  if (/\.mp4$/i.test(url.pathname)) return;
  /* A checagem de versão nunca pode vir do cache. */
  if (url.searchParams.has('verificar')) {
    event.respondWith(fetch(req, { cache: 'no-store' }));
    return;
  }
  event.respondWith(
    fetch(req, { cache: 'no-cache' }).then(function (resposta) {
      if (resposta && resposta.ok) {
        var copia = resposta.clone();
        caches.open(CACHE).then(function (cache) { cache.put(req, copia); });
      }
      return resposta;
    }).catch(function () {
      return caches.match(req, { ignoreSearch: true }).then(function (guardada) {
        if (guardada) return guardada;
        if (req.mode === 'navigate') return caches.match('./', { ignoreSearch: true });
        throw new Error('sem internet e sem cache');
      });
    })
  );
});
