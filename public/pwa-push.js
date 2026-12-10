/**
 * =============================================================================
 * 📱 CLIENTE PWA + BANNER FLOTANTE DE INSTALACIÓN + WEB PUSH (VAPID) — LIZ DONAS
 * =============================================================================
 */
(function (global) {
  'use strict';

  var deferredInstallPrompt = null;
  var swRegistration = null;
  var bannerDismissedKey = 'liz_pwa_banner_dismissed';

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = window.atob(base64);
    var outputArray = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  function injectFloatingInstallBanner(isIosFallback) {
    if (isStandalone()) return;
    try {
      if (sessionStorage.getItem(bannerDismissedKey) === '1') return;
    } catch (e) {}
    if (document.getElementById('lizPwaInstallBanner')) return;

    var banner = document.createElement('div');
    banner.id = 'lizPwaInstallBanner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Instalar aplicación Liz Donas');
    banner.style.cssText = [
      'position:fixed',
      'left:50%',
      'bottom:calc(16px + env(safe-area-inset-bottom))',
      'transform:translateX(-50%)',
      'z-index:260',
      'width:calc(100vw - 24px)',
      'max-width:430px',
      'background:#3b1f14',
      'color:#fff9f2',
      'border:1.5px solid rgba(31,189,178,0.55)',
      'border-radius:18px',
      'padding:12px 14px',
      'box-shadow:0 18px 42px rgba(20,10,5,0.42)',
      'display:flex',
      'align-items:center',
      'gap:11px',
      'font-family:"Plus Jakarta Sans","Poppins",system-ui,sans-serif'
    ].join(';');

    var subText = isIosFallback
      ? 'Toca Compartir y luego "Agregar a inicio"'
      : 'Ábrela como app en tu teléfono o PC';

    banner.innerHTML =
      '<img src="/icons/icon-192.png" alt="Liz Donas" style="width:44px;height:44px;border-radius:12px;background:#fff;padding:2px;flex-shrink:0;object-fit:contain">' +
      '<div style="flex:1;min-width:0">' +
        '<div style="font-weight:700;font-size:13.5px;line-height:1.2;color:#fff">Instalar App Liz Donas</div>' +
        '<div style="font-size:11.5px;color:#ead7ca;margin-top:2px;line-height:1.25">' + subText + '</div>' +
      '</div>' +
      (isIosFallback
        ? ''
        : '<button type="button" id="lizPwaBannerInstallBtn" style="background:#1fbdb2;color:#24140d;border:0;border-radius:10px;padding:8px 13px;font-weight:800;font-size:12.5px;cursor:pointer;white-space:nowrap;flex-shrink:0">Instalar</button>') +
      '<button type="button" id="lizPwaBannerCloseBtn" aria-label="Cerrar aviso de instalación" style="background:rgba(255,255,255,0.12);color:#fff;border:0;border-radius:8px;width:28px;height:28px;display:grid;place-items:center;cursor:pointer;flex-shrink:0;font-size:14px">&times;</button>';

    document.body.appendChild(banner);

    var closeBtn = document.getElementById('lizPwaBannerCloseBtn');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        try { sessionStorage.setItem(bannerDismissedKey, '1'); } catch (e) {}
        if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
      });
    }

    var installBtn = document.getElementById('lizPwaBannerInstallBtn');
    if (installBtn) {
      installBtn.addEventListener('click', function () {
        promptInstall().then(function () {
          if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
        });
      });
    }
  }

  function removeFloatingInstallBanner() {
    var b = document.getElementById('lizPwaInstallBanner');
    if (b && b.parentNode) b.parentNode.removeChild(b);
  }

  function registerSW() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    return navigator.serviceWorker.register('/sw.js')
      .then(function (reg) {
        swRegistration = reg;
        return reg;
      })
      .catch(function (err) {
        console.warn('⚠️ [PWA] Error registrando Service Worker:', err);
        return null;
      });
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredInstallPrompt = e;
    injectFloatingInstallBanner(false);
  });

  window.addEventListener('appinstalled', function () {
    deferredInstallPrompt = null;
    removeFloatingInstallBanner();
  });

  function promptInstall() {
    if (!deferredInstallPrompt) {
      var isIos = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
      if (isIos) {
        return Promise.resolve({
          ok: false,
          iosHint: true,
          message: 'En iPhone/iPad toca el botón Compartir y luego "Agregar a pantalla de inicio".'
        });
      }
      return Promise.resolve({
        ok: false,
        message: 'La app ya está instalada o tu navegador permite instalarla desde el menú.'
      });
    }
    deferredInstallPrompt.prompt();
    return deferredInstallPrompt.userChoice.then(function (choice) {
      deferredInstallPrompt = null;
      return { ok: choice && choice.outcome === 'accepted', outcome: choice && choice.outcome };
    });
  }

  function isPushSupported() {
    return ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
  }

  function getCurrentSubscription() {
    if (!isPushSupported()) return Promise.resolve(null);
    return (swRegistration ? Promise.resolve(swRegistration) : registerSW())
      .then(function (reg) {
        if (!reg) return null;
        return reg.pushManager.getSubscription();
      });
  }

  function subscribePush(opts) {
    opts = opts || {};
    if (!isPushSupported()) {
      return Promise.resolve({ ok: false, error: 'Tu navegador no soporta notificaciones Web Push (en iOS instala primero la App en pantalla de inicio).' });
    }

    return Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') {
        return { ok: false, error: 'Permiso de notificaciones denegado. Actívalo en los ajustes del navegador.' };
      }

      return Promise.all([
        swRegistration ? Promise.resolve(swRegistration) : registerSW(),
        fetch('/api/push/public-key').then(function (r) { return r.json(); })
      ]).then(function (results) {
        var reg = results[0];
        var keyRes = results[1];
        if (!reg) return { ok: false, error: 'No se pudo registrar el Service Worker.' };
        if (!keyRes || !keyRes.ok || !keyRes.publicKey) {
          return { ok: false, error: 'No se pudo obtener la llave VAPID del servidor.' };
        }

        return reg.pushManager.getSubscription().then(function (existing) {
          if (existing) return existing;
          return reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(keyRes.publicKey)
          });
        }).then(function (sub) {
          return fetch('/api/push/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              subscription: sub.toJSON ? sub.toJSON() : sub,
              usuarioId: opts.usuarioId || null,
              repartidorId: opts.repartidorId || null,
              rol: opts.rol || 'cliente'
            })
          })
            .then(function (r) { return r.json(); })
            .then(function (saveRes) {
              return Object.assign({}, saveRes, { subscription: sub });
            });
        });
      });
    }).catch(function (err) {
      return { ok: false, error: err && err.message ? err.message : 'Error activando notificaciones Push.' };
    });
  }

  function sendTestPush(customTitle, customBody, customUrl) {
    return getCurrentSubscription().then(function (sub) {
      if (!sub) return { ok: false, error: 'Primero activa las notificaciones Push.' };
      return fetch('/api/push/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: sub.endpoint,
          title: customTitle,
          body: customBody,
          url: customUrl || window.location.pathname
        })
      }).then(function (r) { return r.json(); });
    });
  }

  function initOnReady() {
    registerSW();
    // En iOS Safari (no dispara beforeinstallprompt), mostrar banner flotante guía si no está instalada
    var isIos = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
    if (isIos && !isStandalone()) {
      setTimeout(function () { injectFloatingInstallBanner(true); }, 2000);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initOnReady);
  } else {
    initOnReady();
  }

  global.LizPWA = {
    registerSW: registerSW,
    promptInstall: promptInstall,
    isPushSupported: isPushSupported,
    getCurrentSubscription: getCurrentSubscription,
    subscribePush: subscribePush,
    sendTestPush: sendTestPush
  };
})(window);
