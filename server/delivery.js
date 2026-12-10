/**
 * =============================================================================
 * 🛵 GESTIÓN DE REPARTIDORES (DELIVERY) Y ASIGNACIÓN DE PEDIDOS — LIZ DONAS
 * =============================================================================
 * Tablas en liz_donas_db:
 *   - repartidores
 *   - usuarios (rol = 'delivery')
 *   - pedidos (repartidor_id, asignado_en, entregado_en, estado)
 */

import bcrypt from 'bcryptjs';
import { getDbPool } from './stock.js';
import { sendPushToDelivery, sendPushToRole } from './push.js';

const VALID_AVAIL = new Set(['disponible', 'ocupado', 'desconectado']);

/**
 * Lista todos los repartidores con conteo de entregas activas y completadas
 */
export async function listDrivers() {
  const pool = await getDbPool();
  if (!pool) return { ok: false, drivers: [], error: 'PostgreSQL no disponible.' };

  try {
    const res = await pool.query(`
      SELECT
        r.id, r.usuario_id, r.nombre, r.correo, r.telefono,
        r.vehiculo, r.placa, r.estado_disponibilidad, r.activo,
        r.creado_en, r.actualizado_en,
        COUNT(p.id) FILTER (WHERE p.estado IN ('pendiente', 'en_camino', 'en_proceso'))::int AS pedidos_activos,
        COUNT(p.id) FILTER (WHERE p.estado = 'entregado')::int AS pedidos_entregados
      FROM repartidores r
      LEFT JOIN pedidos p ON p.repartidor_id = r.id
      GROUP BY r.id
      ORDER BY r.activo DESC, r.estado_disponibilidad ASC, r.nombre ASC
    `);
    return { ok: true, drivers: res.rows };
  } catch (err) {
    console.error('❌ [Delivery] Error listando repartidores:', err.message);
    return { ok: false, drivers: [], error: err.message };
  }
}

/**
 * Crea un repartidor en `usuarios` (rol = 'delivery') y en `repartidores`
 */
export async function createDriver({ nombre, correo, password, telefono, vehiculo = 'Moto', placa = '' }) {
  const cleanName = String(nombre || '').trim();
  const cleanEmail = String(correo || '').trim().toLowerCase();
  const cleanPhone = String(telefono || '').trim();
  const cleanPass = String(password || '').trim();

  if (!cleanName || !cleanEmail || !cleanPhone || cleanPass.length < 4) {
    return { ok: false, error: 'Completa nombre, correo, teléfono y una contraseña de al menos 4 caracteres.' };
  }

  const pool = await getDbPool();
  if (!pool) return { ok: false, error: 'PostgreSQL no disponible.' };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const exists = await client.query('SELECT id FROM usuarios WHERE LOWER(correo) = LOWER($1) LIMIT 1', [cleanEmail]);
    if (exists.rows.length > 0) {
      await client.query('ROLLBACK');
      return { ok: false, error: 'Ya existe un usuario registrado con ese correo.' };
    }

    const uid = 'u_del_' + Date.now();
    const repId = 'rep_' + Date.now();
    const hash = await bcrypt.hash(cleanPass, 10);

    await client.query(
      `INSERT INTO usuarios (id, nombre, correo, contrasena_encriptada, rol, correo_verificado, activo)
       VALUES ($1, $2, $3, $4, 'delivery', TRUE, TRUE)`,
      [uid, cleanName.slice(0, 120), cleanEmail.slice(0, 150), hash]
    );

    const ins = await client.query(
      `INSERT INTO repartidores (id, usuario_id, nombre, correo, telefono, vehiculo, placa, estado_disponibilidad, activo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'disponible', TRUE)
       RETURNING *`,
      [
        repId,
        uid,
        cleanName.slice(0, 120),
        cleanEmail.slice(0, 150),
        cleanPhone.slice(0, 40),
        String(vehiculo || 'Moto').slice(0, 80),
        String(placa || '').slice(0, 30)
      ]
    );

    await client.query('COMMIT');
    return { ok: true, driver: ins.rows[0] };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ [Delivery] Error creando repartidor:', err.message);
    return { ok: false, error: 'No se pudo crear el repartidor: ' + err.message };
  } finally {
    client.release();
  }
}

/**
 * Actualiza datos de un repartidor (y opcionalmente su contraseña)
 */
export async function updateDriver({ id, nombre, telefono, vehiculo, placa, activo, password }) {
  if (!id) return { ok: false, error: 'Falta el ID del repartidor.' };
  const pool = await getDbPool();
  if (!pool) return { ok: false, error: 'PostgreSQL no disponible.' };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query('SELECT * FROM repartidores WHERE id = $1 LIMIT 1', [String(id)]);
    if (cur.rows.length === 0) {
      await client.query('ROLLBACK');
      return { ok: false, error: 'Repartidor no encontrado.' };
    }
    const row = cur.rows[0];
    const newName = nombre != null ? String(nombre).trim() : row.nombre;
    const newPhone = telefono != null ? String(telefono).trim() : row.telefono;
    const newVeh = vehiculo != null ? String(vehiculo).trim() : row.vehiculo;
    const newPlaca = placa != null ? String(placa).trim() : row.placa;
    const newActivo = typeof activo === 'boolean' ? activo : row.activo;

    const upd = await client.query(
      `UPDATE repartidores
       SET nombre = $1, telefono = $2, vehiculo = $3, placa = $4, activo = $5, actualizado_en = CURRENT_TIMESTAMP
       WHERE id = $6
       RETURNING *`,
      [newName, newPhone, newVeh, newPlaca, newActivo, String(id)]
    );

    if (row.usuario_id) {
      if (password && String(password).trim().length >= 4) {
        const hash = await bcrypt.hash(String(password).trim(), 10);
        await client.query(
          'UPDATE usuarios SET nombre = $1, activo = $2, contrasena_encriptada = $3, actualizado_en = CURRENT_TIMESTAMP WHERE id = $4',
          [newName, newActivo, hash, row.usuario_id]
        );
      } else {
        await client.query(
          'UPDATE usuarios SET nombre = $1, activo = $2, actualizado_en = CURRENT_TIMESTAMP WHERE id = $3',
          [newName, newActivo, row.usuario_id]
        );
      }
    }

    await client.query('COMMIT');
    return { ok: true, driver: upd.rows[0] };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return { ok: false, error: err.message };
  } finally {
    client.release();
  }
}

/**
 * Elimina un repartidor y su cuenta de usuario asociada
 */
export async function deleteDriver(id) {
  if (!id) return { ok: false, error: 'Falta el ID del repartidor.' };
  const pool = await getDbPool();
  if (!pool) return { ok: false, error: 'PostgreSQL no disponible.' };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query('SELECT usuario_id FROM repartidores WHERE id = $1 LIMIT 1', [String(id)]);
    if (cur.rows.length > 0 && cur.rows[0].usuario_id) {
      await client.query('DELETE FROM usuarios WHERE id = $1', [cur.rows[0].usuario_id]);
    } else {
      await client.query('DELETE FROM repartidores WHERE id = $1', [String(id)]);
    }
    await client.query('COMMIT');
    return { ok: true, id };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return { ok: false, error: err.message };
  } finally {
    client.release();
  }
}

/**
 * Obtiene el perfil de repartidor por usuario_id o correo
 */
export async function getDriverByUserId(usuarioId) {
  if (!usuarioId) return null;
  const pool = await getDbPool();
  if (!pool) return null;
  try {
    const res = await pool.query(
      `SELECT id, usuario_id AS "usuarioId", nombre, correo, telefono, vehiculo, placa, estado_disponibilidad, activo
       FROM repartidores WHERE usuario_id = $1 LIMIT 1`,
      [String(usuarioId)]
    );
    return res.rows[0] || null;
  } catch {
    return null;
  }
}

/**
 * Cambia el estado de disponibilidad del repartidor y avisa al Admin por Web Push
 */
export async function setDriverAvailability(repartidorId, estado) {
  const est = String(estado || '').trim().toLowerCase();
  if (!repartidorId || !VALID_AVAIL.has(est)) {
    return { ok: false, error: 'Estado de disponibilidad inválido.' };
  }

  const pool = await getDbPool();
  if (!pool) return { ok: false, error: 'PostgreSQL no disponible.' };

  try {
    const res = await pool.query(
      `UPDATE repartidores
       SET estado_disponibilidad = $1, actualizado_en = CURRENT_TIMESTAMP
       WHERE id = $2
       RETURNING id, nombre, estado_disponibilidad`,
      [est, String(repartidorId)]
    );
    if (res.rows.length === 0) return { ok: false, error: 'Repartidor no encontrado.' };
    const drv = res.rows[0];

    const labels = {
      disponible: '🟢 Disponible para entregas',
      ocupado: '🟡 Ocupado en ruta',
      desconectado: '⚪ Desconectado'
    };

    // Notificar al administrador por Web Push
    sendPushToRole('admin', {
      title: `🛵 Delivery: ${drv.nombre}`,
      body: `Cambió su estado a: ${labels[est] || est}`,
      url: '/admin.html'
    }).catch(() => {});

    return { ok: true, driver: drv };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Asigna un pedido a un repartidor (desde el Admin) y envía Web Push al repartidor
 */
export async function assignOrderToDriver(codigoPedido, repartidorId) {
  if (!codigoPedido) return { ok: false, error: 'Falta el código del pedido.' };
  const pool = await getDbPool();
  if (!pool) return { ok: false, error: 'PostgreSQL no disponible.' };

  try {
    const cleanRepId = repartidorId ? String(repartidorId).trim() : null;

    const res = cleanRepId
      ? await pool.query(
          `UPDATE pedidos
           SET repartidor_id = $1::varchar,
               asignado_en = CURRENT_TIMESTAMP,
               estado = CASE WHEN estado = 'pendiente' THEN 'en_camino' ELSE estado END,
               actualizado_en = CURRENT_TIMESTAMP
           WHERE codigo_pedido = $2
           RETURNING id, codigo_pedido, cliente_nombre, zona, direccion_exacta, total, estado, repartidor_id`,
          [cleanRepId, String(codigoPedido)]
        )
      : await pool.query(
          `UPDATE pedidos
           SET repartidor_id = NULL,
               asignado_en = NULL,
               actualizado_en = CURRENT_TIMESTAMP
           WHERE codigo_pedido = $1
           RETURNING id, codigo_pedido, cliente_nombre, zona, direccion_exacta, total, estado, repartidor_id`,
          [String(codigoPedido)]
        );

    if (res.rows.length === 0) return { ok: false, error: 'Pedido no encontrado.' };
    const ord = res.rows[0];

    if (cleanRepId) {
      // Cambiar automáticamente el estado del repartidor a 'ocupado' al asignarle un pedido
      await pool.query(
        `UPDATE repartidores
         SET estado_disponibilidad = 'ocupado', actualizado_en = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [cleanRepId]
      );

      // Enviar notificación Web Push inmediata al repartidor asignado
      sendPushToDelivery(cleanRepId, {
        title: `🛵 Nuevo encargo asignado (#${ord.id})`,
        body: `${ord.cliente_nombre} · ${ord.zona} — $${Number(ord.total).toFixed(2)} USD`,
        url: '/delivery.html',
        tag: `assign-${ord.codigo_pedido}`
      }).catch(() => {});
    }

    return { ok: true, order: ord };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Lista los pedidos asignados a un repartidor específico (con sus productos)
 */
export async function getDriverOrders(repartidorId) {
  if (!repartidorId) return { ok: false, orders: [], error: 'Falta repartidorId.' };
  const pool = await getDbPool();
  if (!pool) return { ok: false, orders: [], error: 'PostgreSQL no disponible.' };

  try {
    const drvRes = await pool.query(
      'SELECT id, nombre, correo, telefono, vehiculo, placa, estado_disponibilidad, activo FROM repartidores WHERE id = $1 LIMIT 1',
      [String(repartidorId)]
    );

    const ordersRes = await pool.query(
      `SELECT
        id, codigo_pedido, cliente_nombre, cliente_telefono,
        zona, direccion_exacta, subtotal_usd, costo_envio_usd,
        total, total_bs, tasa_bcv, metodo_pago,
        referencia_pago, comprobante_url, comprobante_imagen,
        monto_efectivo_usd, vuelto_usd, estado,
        creado_en, asignado_en, entregado_en
       FROM pedidos
       WHERE repartidor_id = $1
       ORDER BY
         CASE WHEN estado IN ('pendiente', 'en_camino', 'en_proceso') THEN 0 ELSE 1 END,
         creado_en DESC`,
      [String(repartidorId)]
    );

    const pedidoIds = ordersRes.rows.map(o => o.id);
    const detailsByPedido = {};
    if (pedidoIds.length > 0) {
      const detRes = await pool.query(
        `SELECT id, pedido_id, producto_id, nombre_producto, cantidad,
                precio_unitario, subtotal, relleno_seleccionado,
                topping_clasico, topping_premium, notas_dedicatoria
         FROM detalle_pedidos
         WHERE pedido_id = ANY($1::int[])
         ORDER BY id ASC`,
        [pedidoIds]
      );
      for (const d of detRes.rows) {
        if (!detailsByPedido[d.pedido_id]) detailsByPedido[d.pedido_id] = [];
        detailsByPedido[d.pedido_id].push({
          id: d.producto_id || `item_${d.id}`,
          name: d.nombre_producto,
          quantity: Number(d.cantidad),
          price: Number(d.precio_unitario),
          total: Number(d.subtotal),
          filling: d.relleno_seleccionado,
          classic: d.topping_clasico,
          premium: d.topping_premium,
          notes: d.notas_dedicatoria
        });
      }
    }

    const orders = ordersRes.rows.map(o => {
      const dt = o.creado_en ? new Date(o.creado_en) : new Date();
      const delDt = o.entregado_en ? new Date(o.entregado_en) : dt;
      const toLocalISO = (d) => {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      };
      return {
        dbId: o.id,
        id: o.codigo_pedido,
        date: toLocalISO(dt),
        deliveredDate: toLocalISO(delDt),
        time: dt.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' }),
        name: o.cliente_nombre,
        phone: o.cliente_telefono,
        zone: o.zona,
        address: o.direccion_exacta,
        subtotalUSD: Number(o.subtotal_usd),
        deliveryFee: Number(o.costo_envio_usd || 0),
        totalUSD: Number(o.total),
        totalBs: Number(o.total_bs).toFixed(2),
        paymentMethod: o.metodo_pago,
        paymentRef: o.referencia_pago || '',
        paymentProofUrl: o.comprobante_url || null,
        paymentProofImage: o.comprobante_imagen || null,
        cashGiven: o.monto_efectivo_usd != null ? Number(o.monto_efectivo_usd) : null,
        changeUSD: o.vuelto_usd != null ? Number(o.vuelto_usd) : null,
        status: o.estado,
        items: detailsByPedido[o.id] || []
      };
    });

    return { ok: true, driver: drvRes.rows[0] || null, orders };
  } catch (err) {
    return { ok: false, orders: [], error: err.message };
  }
}

/**
 * Permite al repartidor actualizar el estado de un pedido asignado ('en_camino' o 'entregado')
 */
export async function updateDriverOrderStatus(repartidorId, codigoPedido, newStatus) {
  const st = String(newStatus || '').trim().toLowerCase();
  if (!repartidorId || !codigoPedido || !['en_camino', 'entregado'].includes(st)) {
    return { ok: false, error: 'Datos inválidos para actualizar el estado del encargo.' };
  }
  const pool = await getDbPool();
  if (!pool) return { ok: false, error: 'PostgreSQL no disponible.' };

  try {
    const res = st === 'entregado'
      ? await pool.query(
          `UPDATE pedidos
           SET estado = 'entregado',
               entregado_en = CURRENT_TIMESTAMP,
               actualizado_en = CURRENT_TIMESTAMP
           WHERE codigo_pedido = $1 AND repartidor_id = $2
           RETURNING id, codigo_pedido, cliente_nombre, estado`,
          [String(codigoPedido), String(repartidorId)]
        )
      : await pool.query(
          `UPDATE pedidos
           SET estado = $1::varchar,
               actualizado_en = CURRENT_TIMESTAMP
           WHERE codigo_pedido = $2 AND repartidor_id = $3
           RETURNING id, codigo_pedido, cliente_nombre, estado`,
          [st, String(codigoPedido), String(repartidorId)]
        );

    if (res.rows.length === 0) {
      return { ok: false, error: 'Pedido no encontrado o no asignado a este repartidor.' };
    }

    const drvRes = await pool.query('SELECT nombre, estado_disponibilidad FROM repartidores WHERE id = $1 LIMIT 1', [String(repartidorId)]);
    const drvName = (drvRes.rows[0] && drvRes.rows[0].nombre) || 'Repartidor';
    const ord = res.rows[0];

    // Si marcó entregado y ya no tiene más pedidos activos, volver automáticamente a 'disponible'
    if (st === 'entregado' && drvRes.rows[0] && drvRes.rows[0].estado_disponibilidad === 'ocupado') {
      const rem = await pool.query(
        `SELECT COUNT(*)::int AS cnt FROM pedidos
         WHERE repartidor_id = $1 AND estado IN ('pendiente', 'en_camino', 'en_proceso')`,
        [String(repartidorId)]
      );
      if ((rem.rows[0]?.cnt || 0) === 0) {
        await pool.query(
          `UPDATE repartidores
           SET estado_disponibilidad = 'disponible', actualizado_en = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [String(repartidorId)]
        );
      }
    }

    // Avisar al admin vía Web Push
    sendPushToRole('admin', {
      title: st === 'entregado' ? `✅ Pedido #${ord.id} Entregado` : `🛵 Pedido #${ord.id} En Camino`,
      body: `${drvName} marcó el pedido de ${ord.cliente_nombre} como ${st === 'entregado' ? 'ENTREGADO' : 'EN CAMINO'}.`,
      url: '/admin.html',
      tag: `status-${ord.codigo_pedido}`
    }).catch(() => {});

    return { ok: true, order: ord };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
