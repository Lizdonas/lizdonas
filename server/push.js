/**
 * =============================================================================
 * 🔔 SERVICIO WEB PUSH + LLAVES VAPID — LIZ DONAS
 * =============================================================================
 * Gestiona llaves VAPID seguras (persistidas en PostgreSQL configuracion_tienda),
 * registro de suscripciones Push por rol/repartidor y envío de notificaciones
 * nativas a teléfonos y computadoras.
 */

import { createRequire } from 'node:module';
import { getDbPool } from './stock.js';

const require = createRequire(import.meta.url);
const webpush = require('web-push');

let cachedVapid = null;

/**
 * Obtiene o genera automáticamente el par de llaves VAPID (pública y privada)
 */
export async function ensureVapidKeys() {
  if (cachedVapid) return cachedVapid;

  let publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
  let privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || 'mailto:lizdonas2@gmail.com').trim();

  const pool = await getDbPool();

  if ((!publicKey || !privateKey) && pool) {
    try {
      const res = await pool.query(
        "SELECT clave, valor FROM configuracion_tienda WHERE clave IN ('vapid_public_key', 'vapid_private_key')"
      );
      for (const row of res.rows) {
        if (row.clave === 'vapid_public_key' && row.valor) publicKey = row.valor.trim();
        if (row.clave === 'vapid_private_key' && row.valor) privateKey = row.valor.trim();
      }
    } catch (e) {
      console.warn('⚠️ [Push] No se pudieron leer llaves VAPID de PG:', e.message);
    }
  }

  if (!publicKey || !privateKey) {
    const generated = webpush.generateVAPIDKeys();
    publicKey = generated.publicKey;
    privateKey = generated.privateKey;
    console.log('🔐 [Push] Par de llaves VAPID generado automáticamente para Liz Donas.');

    if (pool) {
      try {
        await pool.query(
          `INSERT INTO configuracion_tienda (clave, valor, descripcion, actualizado_en)
           VALUES
             ('vapid_public_key', $1, 'Llave pública VAPID para notificaciones Web Push', CURRENT_TIMESTAMP),
             ('vapid_private_key', $2, 'Llave privada VAPID para notificaciones Web Push', CURRENT_TIMESTAMP)
           ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_en = CURRENT_TIMESTAMP`,
          [publicKey, privateKey]
        );
      } catch (e) {
        console.warn('⚠️ [Push] Error guardando llaves VAPID en PG:', e.message);
      }
    }
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);
  cachedVapid = { publicKey, privateKey, subject };
  return cachedVapid;
}

export async function getVapidPublicKey() {
  const keys = await ensureVapidKeys();
  return keys.publicKey;
}

/**
 * Guarda o actualiza una suscripción Web Push en PostgreSQL (suscripciones_push)
 */
export async function savePushSubscription({ subscription, usuarioId = null, repartidorId = null, rol = 'cliente', userAgent = '' }) {
  if (!subscription || !subscription.endpoint || !subscription.keys || !subscription.keys.p256dh || !subscription.keys.auth) {
    return { ok: false, error: 'Suscripción Push inválida.' };
  }

  const pool = await getDbPool();
  if (!pool) return { ok: false, error: 'PostgreSQL no disponible.' };

  try {
    // Validar FKs opcionales para no fallar si no existen
    let validUserId = null;
    if (usuarioId) {
      const uRes = await pool.query('SELECT id FROM usuarios WHERE id = $1 LIMIT 1', [String(usuarioId)]);
      if (uRes.rows.length > 0) validUserId = uRes.rows[0].id;
    }
    let validRepId = null;
    if (repartidorId) {
      const rRes = await pool.query('SELECT id FROM repartidores WHERE id = $1 LIMIT 1', [String(repartidorId)]);
      if (rRes.rows.length > 0) validRepId = rRes.rows[0].id;
    }

    await pool.query(
      `INSERT INTO suscripciones_push (endpoint, p256dh, auth, usuario_id, repartidor_id, rol, user_agent, actualizado_en)
       VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP)
       ON CONFLICT (endpoint) DO UPDATE SET
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth,
         usuario_id = COALESCE(EXCLUDED.usuario_id, suscripciones_push.usuario_id),
         repartidor_id = COALESCE(EXCLUDED.repartidor_id, suscripciones_push.repartidor_id),
         rol = EXCLUDED.rol,
         user_agent = EXCLUDED.user_agent,
         actualizado_en = CURRENT_TIMESTAMP`,
      [
        subscription.endpoint,
        subscription.keys.p256dh,
        subscription.keys.auth,
        validUserId,
        validRepId,
        String(rol || 'cliente').slice(0, 30),
        String(userAgent || '').slice(0, 300)
      ]
    );

    return { ok: true, message: 'Suscripción Web Push activada correctamente.' };
  } catch (err) {
    console.error('❌ [Push] Error guardando suscripción:', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Elimina una suscripción Push
 */
export async function removePushSubscription(endpoint) {
  if (!endpoint) return { ok: false, error: 'Endpoint requerido.' };
  const pool = await getDbPool();
  if (!pool) return { ok: false, error: 'PostgreSQL no disponible.' };
  try {
    await pool.query('DELETE FROM suscripciones_push WHERE endpoint = $1', [endpoint]);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function dispatchToRows(rows, payload) {
  if (!rows || rows.length === 0) return { ok: true, sent: 0, failed: 0 };
  await ensureVapidKeys();
  const pool = await getDbPool();
  const bodyStr = JSON.stringify({
    title: payload.title || 'Liz Donas 🍩',
    body: payload.body || 'Tienes una nueva notificación.',
    icon: payload.icon || '/icons/icon-192.png',
    badge: payload.badge || '/icons/icon-192.png',
    url: payload.url || '/',
    tag: payload.tag || ('liz-' + Date.now()),
    data: payload.data || {}
  });

  let sent = 0;
  let failed = 0;

  await Promise.all(rows.map(async (row) => {
    const sub = {
      endpoint: row.endpoint,
      keys: { p256dh: row.p256dh, auth: row.auth }
    };
    try {
      await webpush.sendNotification(sub, bodyStr);
      sent++;
    } catch (err) {
      failed++;
      // Limpiar suscripciones expiradas o revocadas (404 / 410)
      if (err && (err.statusCode === 404 || err.statusCode === 410) && pool) {
        await pool.query('DELETE FROM suscripciones_push WHERE endpoint = $1', [row.endpoint]).catch(() => {});
      }
    }
  }));

  return { ok: true, sent, failed };
}

/**
 * Envía una notificación Push a todos los dispositivos de un rol ('admin', 'delivery', 'cliente')
 */
export async function sendPushToRole(rol, payload) {
  const pool = await getDbPool();
  if (!pool) return { ok: false, sent: 0 };
  try {
    const res = await pool.query(
      'SELECT endpoint, p256dh, auth FROM suscripciones_push WHERE rol = $1',
      [String(rol)]
    );
    return await dispatchToRows(res.rows, payload);
  } catch (err) {
    console.warn('⚠️ [Push] Error enviando a rol:', err.message);
    return { ok: false, sent: 0 };
  }
}

/**
 * Envía una notificación Push directamente a un repartidor específico
 */
export async function sendPushToDelivery(repartidorId, payload) {
  if (!repartidorId) return { ok: false, sent: 0 };
  const pool = await getDbPool();
  if (!pool) return { ok: false, sent: 0 };
  try {
    const res = await pool.query(
      'SELECT endpoint, p256dh, auth FROM suscripciones_push WHERE repartidor_id = $1',
      [String(repartidorId)]
    );
    return await dispatchToRows(res.rows, payload);
  } catch (err) {
    console.warn('⚠️ [Push] Error enviando a repartidor:', err.message);
    return { ok: false, sent: 0 };
  }
}

/**
 * Envía una notificación de prueba a un endpoint concreto
 */
export async function sendPushTest(endpoint, customTitle, customBody, customUrl) {
  if (!endpoint) return { ok: false, error: 'Endpoint requerido.' };
  const pool = await getDbPool();
  if (!pool) return { ok: false, error: 'PostgreSQL no disponible.' };
  try {
    const res = await pool.query(
      'SELECT endpoint, p256dh, auth FROM suscripciones_push WHERE endpoint = $1 LIMIT 1',
      [endpoint]
    );
    if (res.rows.length === 0) return { ok: false, error: 'Suscripción no encontrada. Activa primero las notificaciones.' };
    return await dispatchToRows(res.rows, {
      title: customTitle || '🍩 ¡Notificaciones Activas en Liz Donas!',
      body: customBody || 'Recibirás avisos seguros en tiempo real con Web Push + VAPID.',
      url: customUrl || '/'
    });
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
