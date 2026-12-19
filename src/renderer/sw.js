/* global FILES, VERSION */
self.addEventListener('push', (e) => {
  const { title, body, view } = e.data.json()
  e.waitUntil(
    self.registration.showNotification(title, { body, icon: '/icon-192.png', data: view })
  )
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const view = e.notification.data
  e.waitUntil(
    (async () => {
      const [client] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (!client)
        return self.clients.openWindow(
          view ? `/#open=${encodeURIComponent(JSON.stringify(view))}` : '/'
        )
      await client.focus()
      if (view) client.postMessage({ open: view })
    })()
  )
})

const CACHE = `shell-${VERSION}`

self.addEventListener('install', (e) => {
  self.skipWaiting()
  e.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)))
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names.filter((n) => n.startsWith('shell-') && n !== CACHE).map((n) => caches.delete(n))
        )
      )
  )
})

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  const path = url.pathname === '/' ? '/index.html' : url.pathname
  if (
    e.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    path.startsWith('/api/') ||
    path === '/pair'
  )
    return
  e.respondWith(
    caches
      .open(CACHE)
      .then((c) => c.match(path))
      .then((hit) => hit ?? fetch(e.request))
  )
})
