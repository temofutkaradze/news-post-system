// SPDX-License-Identifier: AGPL-3.0-or-later
// Lets the editor use several CPU threads for masking. Browsers require these two headers
// and GitHub Pages cannot send them. This only adds headers; nothing is cached or changed.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const { request } = event, url = new URL(request.url), scope = new URL(self.registration.scope);
  if (request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const path = url.pathname.slice(scope.pathname.length);
  const editor = request.mode === 'navigate' && (path === '' || path === 'index.html');
  if (!editor && request.destination !== 'worker') return;
  event.respondWith(fetch(request).then(response => {
    if (!response.status) return response; // a redirect: let the browser follow it
    const headers = new Headers(response.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }));
});
