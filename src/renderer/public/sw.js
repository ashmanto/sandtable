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
