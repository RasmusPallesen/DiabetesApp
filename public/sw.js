// Modtager varsler, også når appen er lukket. Gemmer med vilje ingen sider eller tal.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data.json(); } catch { /* vis et generelt varsel */ }
  event.waitUntil(self.registration.showNotification(data.title || 'Glukose', {
    body: data.body || 'Åbn appen for at se status.',
    tag: data.kind || 'glukose',
    renotify: true,
    icon: '/icon.png',
    lang: 'da',
    data: { url: data.url || '/' },
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL(event.notification.data?.url || '/', self.location.origin);
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!open.length) return self.clients.openWindow(target.href);
    const client = await open[0].focus();
    if (new URL(client.url).pathname === target.pathname) return client;
    try { return await client.navigate(target.href); } catch { return self.clients.openWindow(target.href); }
  })());
});
