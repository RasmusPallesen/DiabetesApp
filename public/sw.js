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
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (open.length) return open[0].focus();
    return self.clients.openWindow('/');
  })());
});
