function appUrl(value) {
  const scopeUrl = new URL(self.registration.scope);
  try {
    const target = new URL(typeof value === 'string' ? value : './', scopeUrl);
    if (target.origin !== scopeUrl.origin || !target.pathname.startsWith(scopeUrl.pathname)) return scopeUrl.href;
    return target.href;
  } catch {
    return scopeUrl.href;
  }
}

self.addEventListener('push', event => {
  let data = { title: 'Aggiornamento HOUNIGO', body: 'Apri l’app per vedere i dettagli.', url: './?pushView=oggi' };
  if (event.data) {
    try {
      const parsed = event.data.json();
      data = {
        title: typeof parsed.title === 'string' ? parsed.title : data.title,
        body: typeof parsed.body === 'string' ? parsed.body : data.body,
        url: typeof parsed.url === 'string' ? parsed.url : data.url,
        tag: typeof parsed.tag === 'string' ? parsed.tag : undefined,
        type: typeof parsed.type === 'string' ? parsed.type : undefined,
      };
    } catch {
      data.body = event.data.text().slice(0, 180);
    }
  }

  const scopeUrl = new URL(self.registration.scope);
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body,
    icon: new URL('pwa-192x192.png', scopeUrl).href,
    badge: new URL('pwa-192x192.png', scopeUrl).href,
    tag: data.tag || 'hounigo-update',
    renotify: false,
    data: { url: appUrl(data.url), type: data.type || 'generic' },
  }));
});

// A suspended installed PWA may report a WindowClient before its JS is ready.
// Focus the actual app first; require receipt before assuming navigation worked.
async function deliverPushLink(client, targetUrl) {
  if (typeof MessageChannel === 'undefined') return false;
  const channel = new MessageChannel();
  return new Promise(resolve => {
    let timer;
    const finish = result => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(result);
    };
    channel.port1.onmessage = event => finish(event.data === 'received');
    timer = setTimeout(() => finish(false), 1200);
    try {
      client.postMessage({ type: 'HOUNIGO_PUSH_NAVIGATE', url: targetUrl }, [channel.port2]);
    } catch { finish(false); }
  });
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const targetUrl = appUrl(event.notification.data?.url);
  event.waitUntil((async () => {
    const windowClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    const target = new URL(targetUrl);
    const root = path => path.replace(/index\.html$/, '').replace(/\/$/, '');
    for (const client of windowClients) {
      const current = new URL(client.url);
      const isGuestOrAdmin = current.searchParams.has('live') || current.searchParams.has('admin')
        || ['live', 'admin'].includes(current.searchParams.get('view')) || /live|admin/i.test(current.hash);
      if (isGuestOrAdmin || current.origin !== target.origin || root(current.pathname) !== root(target.pathname)
        || !('focus' in client)) continue;
      try {
        await client.focus();
        if (await deliverPushLink(client, targetUrl)) return client;
        // Cold-start, outdated receiver, or failed delivery: keep the target in
        // the actual navigation URL instead of relying on a lost postMessage.
        const navigated = 'navigate' in client ? await client.navigate(targetUrl) : null;
        if (navigated) {
          await navigated.focus();
          return navigated;
        }
      } catch { /* open a fresh window with the exact target below */ }
    }
    return clients.openWindow ? clients.openWindow(targetUrl) : undefined;
  })());
});
