/**
 * =============================================================================
 * 🧾 PERSISTENCIA DE PEDIDOS Y DETALLE DE PEDIDOS EN POSTGRESQL — LIZ DONAS
 * =============================================================================
 * Tablas en liz_donas_db:
 *   - pedidos
 *   - detalle_pedidos
 */

import { getDbPool } from './stock.js';
import { sendPushToRole } from './push.js';

const VALID_PAYMENT_METHODS = new Set(['pago_movil', 'transferencia', 'efectivo']);
const VALID_STATUSES = new Set(['pendiente', 'en_camino', 'entregado', 'anulado']);

function normalizePaymentMethod(method) {
  const m = String(method || '').trim().toLowerCase();
  if (VALID_PAYMENT_METHODS.has(m)) return m;
  if (m.includes('efectivo') || m.includes('cash')) return 'efectivo';
  if (m.includes('transfer')) return 'transferencia';
  return 'pago_movil';
}

function normalizeStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  if (VALID_STATUSES.has(s)) return s;
  return 'pendiente';
}

function buildItemColumns(item) {
  const cust = item && item.customization ? item.customization : null;
  let relleno = null;
  let toppingClasico = null;
  let toppingPremium = null;
  let notas = null;

  if (cust) {
    if (Array.isArray(cust.donas) && cust.donas.length > 0) {
      // Caja al mayor personalizada: guardamos resumen legible + JSON estructurado
      const resumen = cust.donas
        .map((d, i) => {
          const parts = [d.name || d.flavor || `Dona ${i + 1}`];
          if (d.classic && d.classic !== 'Ninguno') parts.push(d.classic);
          if (d.premium && d.premium !== 'Ninguno' && !String(d.premium).includes('N/A')) parts.push(d.premium);
          return parts.join(' + ');
        })
        .join(' | ');
      relleno = 'Surtido al Mayor';
      notas = resumen;
    } else {
      relleno = cust.filling || cust.relleno || null;
      toppingClasico = cust.classic || cust.toppingClasico || null;
      toppingPremium = cust.premium || cust.toppingPremium || null;
      notas = cust.notes || cust.note || cust.dedicatoria || null;
    }
  }

  return {
    relleno: relleno ? String(relleno).slice(0, 80) : null,
    toppingClasico: toppingClasico ? String(toppingClasico).slice(0, 80) : null,
    toppingPremium: toppingPremium ? String(toppingPremium).slice(0, 80) : null,
    notas: notas ? String(notas) : null
  };
}

/**
 * Inserta un pedido completo y sus ítems en `pedidos` y `detalle_pedidos`
 */
export async function createOrder(order) {
  if (!order || !order.id) {
    return { ok: false, error: 'Datos de pedido inválidos (falta código de pedido).' };
  }

  const pool = await getDbPool();
  if (!pool) {
    return { ok: false, error: 'PostgreSQL no está disponible en este momento.' };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Verificar si usuario_id existe en la tabla usuarios para respetar la llave foránea
    let validUserId = null;
    if (order.userId) {
      const uRes = await client.query('SELECT id FROM usuarios WHERE id = $1 LIMIT 1', [String(order.userId)]);
      if (uRes.rows.length > 0) validUserId = uRes.rows[0].id;
    } else if (order.userEmail) {
      const uRes = await client.query('SELECT id FROM usuarios WHERE LOWER(correo) = LOWER($1) LIMIT 1', [String(order.userEmail)]);
      if (uRes.rows.length > 0) validUserId = uRes.rows[0].id;
    }

    const subtotalUsd = Number(order.subtotalUSD ?? order.subtotal_usd ?? 0) || 0;
    const deliveryFee = Number(order.deliveryFee ?? order.costo_envio_usd ?? 0) || 0;
    const totalUsd = Number(order.totalUSD ?? order.total ?? (subtotalUsd + deliveryFee)) || 0;
    const bcvRate = Number(order.bcvRate ?? order.tasa_bcv ?? 0) || 0;
    const totalBs = Number(order.totalBs ?? order.total_bs ?? (totalUsd * bcvRate)) || 0;
    const metodoPago = normalizePaymentMethod(order.paymentMethod || order.metodo_pago);
    const estado = normalizeStatus(order.status || order.estado);
    const montoEfectivo = metodoPago === 'efectivo' && order.cashGiven != null ? Number(order.cashGiven) : null;
    const vueltoUsd = metodoPago === 'efectivo' && order.changeUSD != null ? Number(order.changeUSD) : null;

    // Insertar encabezado del pedido (si ya existe el codigo_pedido, no duplica)
    const insertOrderRes = await client.query(
      `INSERT INTO pedidos (
        codigo_pedido, usuario_id, cliente_nombre, cliente_telefono,
        zona, direccion_exacta, subtotal_usd, costo_envio_usd,
        total, total_bs, tasa_bcv, metodo_pago,
        referencia_pago, comprobante_url, comprobante_imagen,
        monto_efectivo_usd, vuelto_usd, estado
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14, $15,
        $16, $17, $18
      )
      ON CONFLICT (codigo_pedido) DO NOTHING
      RETURNING id, codigo_pedido`,
      [
        String(order.id).slice(0, 40),
        validUserId,
        String(order.name || 'Cliente').slice(0, 120),
        String(order.phone || 'Sin teléfono').slice(0, 40),
        String(order.zone || 'Sin zona').slice(0, 100),
        String(order.address || 'Sin dirección'),
        subtotalUsd,
        deliveryFee,
        totalUsd,
        totalBs,
        bcvRate,
        metodoPago,
        order.paymentRef ? String(order.paymentRef).slice(0, 100) : null,
        order.paymentProofUrl || null,
        order.paymentProofImage || null,
        montoEfectivo,
        vueltoUsd,
        estado
      ]
    );

    if (insertOrderRes.rows.length === 0) {
      // Ya existía ese codigo_pedido
      await client.query('COMMIT');
      return { ok: true, duplicate: true, codigo_pedido: order.id };
    }

    const pedidoId = insertOrderRes.rows[0].id;
    const items = Array.isArray(order.items) ? order.items : [];

    // Obtener IDs válidos de productos para respetar la llave foránea producto_id
    const prodIds = items.map(it => it && it.id ? String(it.id) : null).filter(Boolean);
    const validProdSet = new Set();
    if (prodIds.length > 0) {
      const pRes = await client.query('SELECT id FROM productos WHERE id = ANY($1::text[])', [prodIds]);
      pRes.rows.forEach(r => validProdSet.add(r.id));
    }

    for (const item of items) {
      if (!item) continue;
      const qty = Math.max(1, parseInt(item.quantity, 10) || 1);
      const unitPrice = Number(item.price ?? 0) || 0;
      const itemSubtotal = Number(item.total ?? (unitPrice * qty)) || 0;
      const prodId = item.id && validProdSet.has(String(item.id)) ? String(item.id) : null;
      const cols = buildItemColumns(item);

      await client.query(
        `INSERT INTO detalle_pedidos (
          pedido_id, producto_id, nombre_producto, cantidad,
          precio_unitario, subtotal, relleno_seleccionado,
          topping_clasico, topping_premium, notas_dedicatoria
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          pedidoId,
          prodId,
          String(item.name || 'Producto').slice(0, 200),
          qty,
          unitPrice,
          itemSubtotal,
          cols.relleno,
          cols.toppingClasico,
          cols.toppingPremium,
          cols.notas
        ]
      );
    }

    await client.query('COMMIT');

    // Enviar notificación Web Push al administrador sobre el nuevo pedido
    sendPushToRole('admin', {
      title: `🍩 Nuevo Pedido #${pedidoId}`,
      body: `${order.name || 'Cliente'} · ${order.zone || 'Delivery'} — $${totalUsd.toFixed(2)} USD`,
      url: '/admin.html',
      tag: `new-order-${order.id}`
    }).catch(() => {});

    return { ok: true, id: pedidoId, codigo_pedido: order.id, itemsCount: items.length };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('❌ [Orders] Error guardando pedido en PostgreSQL:', err.message);
    return { ok: false, error: 'Error al guardar el pedido en PostgreSQL: ' + err.message };
  } finally {
    client.release();
  }
}

/**
 * Obtiene todos los pedidos junto con su detalle desde PostgreSQL
 */
export async function getOrdersList() {
  const pool = await getDbPool();
  if (!pool) {
    return { ok: false, orders: [], error: 'PostgreSQL no disponible.' };
  }

  try {
    const ordersRes = await pool.query(`
      SELECT
        p.id, p.codigo_pedido, p.usuario_id, p.cliente_nombre, p.cliente_telefono,
        p.zona, p.direccion_exacta, p.subtotal_usd, p.costo_envio_usd,
        p.total, p.total_bs, p.tasa_bcv, p.metodo_pago,
        p.referencia_pago, p.comprobante_url, p.comprobante_imagen,
        p.monto_efectivo_usd, p.vuelto_usd, p.estado, p.creado_en,
        p.repartidor_id, p.asignado_en, p.entregado_en,
        r.nombre AS repartidor_nombre, r.telefono AS repartidor_telefono,
        r.estado_disponibilidad AS repartidor_estado
      FROM pedidos p
      LEFT JOIN repartidores r ON r.id = p.repartidor_id
      ORDER BY p.creado_en DESC, p.id DESC
    `);

    const detailsRes = await pool.query(`
      SELECT
        id, pedido_id, producto_id, nombre_producto, cantidad,
        precio_unitario, subtotal, relleno_seleccionado,
        topping_clasico, topping_premium, notas_dedicatoria
      FROM detalle_pedidos
      ORDER BY id ASC
    `);

    const detailsByPedido = {};
    for (const d of detailsRes.rows) {
      if (!detailsByPedido[d.pedido_id]) detailsByPedido[d.pedido_id] = [];
      const hasCust = d.relleno_seleccionado || d.topping_clasico || d.topping_premium || d.notas_dedicatoria;
      detailsByPedido[d.pedido_id].push({
        id: d.producto_id || `item_${d.id}`,
        name: d.nombre_producto,
        quantity: Number(d.cantidad),
        price: Number(d.precio_unitario),
        total: Number(d.subtotal),
        customization: hasCust
          ? {
              filling: d.relleno_seleccionado || null,
              classic: d.topping_clasico || null,
              premium: d.topping_premium || null,
              notes: d.notas_dedicatoria || null
            }
          : null
      });
    }

    const orders = ordersRes.rows.map(o => {
      const createdDate = o.creado_en ? new Date(o.creado_en) : new Date();
      const dateStr = createdDate.toISOString().split('T')[0];
      const timeStr = createdDate.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' });

      return {
        dbId: o.id,
        id: o.codigo_pedido,
        userId: o.usuario_id || null,
        date: dateStr,
        time: timeStr,
        name: o.cliente_nombre,
        phone: o.cliente_telefono,
        zone: o.zona,
        address: o.direccion_exacta,
        items: detailsByPedido[o.id] || [],
        subtotalUSD: Number(o.subtotal_usd),
        deliveryFee: Number(o.costo_envio_usd || 0),
        totalUSD: Number(o.total),
        totalBs: Number(o.total_bs).toFixed(2),
        bcvRate: Number(o.tasa_bcv),
        paymentMethod: o.metodo_pago,
        paymentRef: o.referencia_pago || '',
        paymentProofUrl: o.comprobante_url || null,
        paymentProofImage: o.comprobante_imagen || null,
        cashGiven: o.monto_efectivo_usd != null ? Number(o.monto_efectivo_usd) : null,
        changeUSD: o.vuelto_usd != null ? Number(o.vuelto_usd) : null,
        status: o.estado || 'pendiente',
        repartidorId: o.repartidor_id || null,
        repartidorNombre: o.repartidor_nombre || null,
        repartidorTelefono: o.repartidor_telefono || null,
        repartidorEstado: o.repartidor_estado || null,
        asignadoEn: o.asignado_en || null,
        entregadoEn: o.entregado_en || null
      };
    });

    return { ok: true, orders };
  } catch (err) {
    console.error('❌ [Orders] Error leyendo pedidos de PostgreSQL:', err.message);
    return { ok: false, orders: [], error: err.message };
  }
}

/**
 * Actualiza el estado de un pedido en PostgreSQL
 */
export async function updateOrderStatus(codigoPedido, newStatus) {
  if (!codigoPedido) return { ok: false, error: 'Falta el código de pedido.' };
  const estado = normalizeStatus(newStatus);
  const pool = await getDbPool();
  if (!pool) return { ok: false, error: 'PostgreSQL no disponible.' };

  try {
    const res = await pool.query(
      `UPDATE pedidos
       SET estado = $1, actualizado_en = CURRENT_TIMESTAMP
       WHERE codigo_pedido = $2
       RETURNING id, codigo_pedido, estado`,
      [estado, String(codigoPedido)]
    );
    return { ok: true, updated: res.rowCount > 0, codigo_pedido: codigoPedido, status: estado };
  } catch (err) {
    console.error('❌ [Orders] Error actualizando estado del pedido:', err.message);
    return { ok: false, error: err.message };
  }
}
