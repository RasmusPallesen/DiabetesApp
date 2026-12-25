// Til- og framelding af varsler på denne enhed.
const $ = (id) => document.getElementById(id);
const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isApple = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const wanted = () => localStorage.getItem('push') === '1';

const call = async (path, data) => {
  const res = await fetch(path, data && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  if (!res.ok) throw new Error(res.status === 502 ? 'varslingstjenesten tog ikke imod' : `serveren svarede ${res.status}`);
  return res;
};

function show(on, text) {
  $('push-toggle').textContent = on ? 'Slå varsler fra' : 'Slå varsler til';
  $('push-toggle').hidden = !supported;
  $('push-test').hidden = !on;
  $('push-status').textContent = text;
}

async function subscribe() {
  const registration = await navigator.serviceWorker.ready;
  const { publicKey } = await (await call('/api/push')).json();
  const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  let subscription = await registration.pushManager.getSubscription();
  const current = subscription && new Uint8Array(subscription.options.applicationServerKey || []);
  if (subscription && (current.length !== key.length || current.some((b, i) => b !== key[i]))) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await call('/api/push', subscription.toJSON());
  return subscription;
}

const ON = 'Varsler er slået til på denne enhed.';
const DENIED = 'Varsler er blokeret. Tillad dem for appen i enhedens indstillinger.';

export async function initPush() {
  $('push').hidden = false;
  if (!supported) {
    show(false, isApple ? 'På iPhone skal appen først på hjemmeskærmen: tryk på Del og derefter Føj til hjemmeskærm. Åbn den derfra, og slå varsler til her.' : 'Denne browser understøtter ikke varsler.');
    return;
  }
  show(false, 'Varsler er slået fra på denne enhed.');
  try {
    await navigator.serviceWorker.register('/sw.js');
    if (!wanted()) return;
    if (Notification.permission !== 'granted') { show(false, DENIED); return; }
    // Forny tilmeldingen ved hver åbning, så en udløbet tilmelding ikke stopper varslerne i stilhed.
    await subscribe();
    show(true, ON);
  } catch (error) {
    show(wanted(), `Varsler virker måske ikke: ${error.message}`);
  }
}

$('push-toggle').addEventListener('click', async () => {
  const button = $('push-toggle');
  button.disabled = true;
  try {
    if (wanted()) {
      const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (subscription) {
        await call('/api/push/remove', { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }
      localStorage.removeItem('push');
      show(false, 'Varsler er slået fra på denne enhed.');
    } else if (await Notification.requestPermission() === 'granted') {
      await subscribe();
      localStorage.setItem('push', '1');
      show(true, `${ON} Send en prøve for at se, at den kommer frem.`);
    } else show(false, DENIED);
  } catch (error) {
    show(wanted(), `Det lykkedes ikke: ${error.message}`);
  }
  button.disabled = false;
});

$('push-test').addEventListener('click', async () => {
  $('push-status').textContent = 'Sender prøve ...';
  try {
    const subscription = await subscribe();
    await call('/api/push/test', { endpoint: subscription.endpoint });
    $('push-status').textContent = 'Prøven er sendt. Kommer den ikke inden for et minut, så tjek telefonens indstillinger for meddelelser og fokus.';
  } catch (error) {
    $('push-status').textContent = `Prøven kunne ikke sendes: ${error.message}`;
  }
});
