/**
 * =============================================================================
 * 📦 SISTEMA DE CONTROL DE STOCK Y ESTADO DE TIENDA — LIZ DONAS
 * =============================================================================
 * Funcionalidades:
 *   1. Verificación atómica de stock en PostgreSQL (con respaldo local json).
 *   2. Descuento inteligente:
 *      - Detal (donas, milhojas, bebidas, yogurt): resta por unidad.
 *      - Mayor (docenas de donas, dulces, milhojas): resta por cantidad de cajas.
 *   3. Actualización automática: si el stock llega a 0 -> activo = false, disponible = false ('Agotado').
 *   4. Control centralizado de tienda abierta / cerrada (store_open en app_config).
 *   5. Modo CLI ejecutable: `node server/stock.js` para auditar stock desde consola.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();
dotenv.config({ path: '.env.example' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STOCK_BACKUP_FILE = path.join(__dirname, 'products_stock.json');

const { Pool } = pg;
let pool = null;
let isPgReady = false;

export async function getDbPool() {
  if (pool) return pool;
  try {
    const dbUrl = (process.env.DATABASE_URL || '').trim();
    const poolConfig = dbUrl
      ? {
          connectionString: dbUrl,
          ssl: dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1')
            ? false
            : { rejectUnauthorized: false },
          connectionTimeoutMillis: 8000
        }
      : {
          host: process.env.PG_HOST || 'localhost',
          port: Number(process.env.PG_PORT || 5432),
          database: process.env.PG_DATABASE || 'liz_donas_db',
          user: process.env.PG_USER || 'postgres',
          password: process.env.PG_PASSWORD || 'postgres123',
          connectionTimeoutMillis: 5000
        };

    pool = new Pool(poolConfig);
    const client = await pool.connect();
    client.release();
    isPgReady = true;
  } catch (err) {
    isPgReady = false;
    console.warn('⚠️ [Stock] PostgreSQL no disponible. Usando respaldo local server/products_stock.json:', err.message);
  }
  return pool;
}

/**
 * Inicializa columnas de stock y configuración si no existen
 */
export async function initStockSchema() {
  await getDbPool();
  if (isPgReady && pool) {
    try {
      const client = await pool.connect();
      await client.query(`
        ALTER TABLE productos ADD COLUMN IF NOT EXISTS cantidad_disponible INTEGER DEFAULT 50 NOT NULL;
        ALTER TABLE productos ADD COLUMN IF NOT EXISTS disponible BOOLEAN DEFAULT TRUE;
        ALTER TABLE productos ALTER COLUMN imagen_url TYPE TEXT;

        -- Catálogo oficial de productos al mayor
        INSERT INTO productos (id, nombre, categoria, precio, tipo_relleno, color_sabor, info_mayor, descripcion, imagen_url, activo, cantidad_disponible, disponible) VALUES
        ('mayor_donas', 'Donas: Docena (12)', 'mayor', 18.00, null, null, '18$ DIVISA / 24$ Bolívares', 'Caja surtida de 12 donas rellenas artesanales con glaseados y toppings variados. Precio: 18$ en Divisas (Efectivo) o 24$ en Bolívares.', 'https://images.unsplash.com/photo-1527515637462-cff94eecc1ac?auto=format&fit=crop&w=600&q=80', true, 20, true),
        ('mayor_dulces', 'Dulces de Pastelería (20 Dulces)', 'mayor', 16.00, null, null, '16$, 20 Dulces', 'Bandeja surtida de 20 exquisitos dulces y bocadillos de pastelería artesanal variados.', 'https://images.unsplash.com/photo-1551024709-8f23befc6f87?auto=format&fit=crop&w=600&q=80', true, 15, true),
        ('mayor_milhojas', 'Milhojas (24 Milhojas)', 'mayor', 14.00, null, null, '14$, 24 Milhojas', 'Caja de 24 mini milhojas crujientes con hojaldre artesanal y generoso arequipe de la casa.', 'https://images.unsplash.com/photo-1587314168485-3236d6710814?auto=format&fit=crop&w=600&q=80', true, 15, true)
        ON CONFLICT (id) DO UPDATE SET 
          nombre = EXCLUDED.nombre,
          precio = EXCLUDED.precio,
          info_mayor = EXCLUDED.info_mayor,
          descripcion = EXCLUDED.descripcion;

        DELETE FROM productos WHERE id IN ('combo_fiesta', 'combo_mayorista', 'pack_eventos');

        INSERT INTO configuracion_tienda (clave, valor, descripcion)
        VALUES ('store_open', 'true', 'Indica si la tienda está recibiendo pedidos hoy (true = Abierta, false = Cerrada)')
        ON CONFLICT (clave) DO NOTHING;

        INSERT INTO configuracion_tienda (clave, valor, descripcion)
        VALUES ('donas_unitarias_stock', '100', 'Stock global de donas unitarias horneadas disponibles para armar hoy')
        ON CONFLICT (clave) DO NOTHING;
      `);
      client.release();
      // Sincronizar hacia el archivo local
      await syncStockToLocalFile();
      return true;
    } catch (e) {
      console.error('❌ [Stock] Error inicializando schema en PostgreSQL:', e.message);
    }
  }
  return false;
}

/**
 * Lee o inicializa el respaldo local de productos y stock
 */
export function readLocalStock() {
  try {
    if (fs.existsSync(STOCK_BACKUP_FILE)) {
      return JSON.parse(fs.readFileSync(STOCK_BACKUP_FILE, 'utf8'));
    }
  } catch (e) {}

  // Datos base por defecto
  const defaultData = {
    store_open: true,
    donas_unitarias_stock: 100,
    updated_at: new Date().toISOString(),
    products: {
      dona_arequipe: { name: 'Dona Rellena de Arequipe', category: 'donas', stock: 50, activo: true, unit: 'unidad' },
      dona_samba_fresa: { name: 'Dona Rellena Samba Fresa', category: 'donas', stock: 50, activo: true, unit: 'unidad' },
      dona_choco_blanco: { name: 'Dona Chocolate Blanco', category: 'donas', stock: 50, activo: true, unit: 'unidad' },
      dona_choco_avellana: { name: 'Dona Choco Avellana', category: 'donas', stock: 50, activo: true, unit: 'unidad' },
      dona_pie_limon: { name: 'Dona Pie de Limón', category: 'donas', stock: 50, activo: true, unit: 'unidad' },
      dona_cocosette: { name: 'Dona Rellena Cocosette', category: 'donas', stock: 50, activo: true, unit: 'unidad' },
      dona_turron: { name: 'Dona Rellena de Turrón', category: 'donas', stock: 50, activo: true, unit: 'unidad' },
      dona_choco_mani: { name: 'Dona Rellena Choco Maní', category: 'donas', stock: 50, activo: true, unit: 'unidad' },
      milhoja_arequipe: { name: 'Milhoja Tradicional de Arequipe', category: 'milhojas', price: 2.50, stock: 40, activo: true, unit: 'unidad', image: 'https://images.unsplash.com/photo-1587314168485-3236d6710814?auto=format&fit=crop&w=600&q=80', imagen_url: 'https://images.unsplash.com/photo-1587314168485-3236d6710814?auto=format&fit=crop&w=600&q=80' },
      milhoja_crema: { name: 'Milhoja Crema Pastelera', category: 'milhojas', price: 2.50, stock: 40, activo: true, unit: 'unidad', image: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=600&q=80', imagen_url: 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=600&q=80' },
      milhoja_nutella: { name: 'Milhoja Nutella & Fresa', category: 'milhojas', price: 3.00, stock: 35, activo: true, unit: 'unidad', image: 'https://images.unsplash.com/photo-1578985545062-69928b1d9587?auto=format&fit=crop&w=600&q=80', imagen_url: 'https://images.unsplash.com/photo-1578985545062-69928b1d9587?auto=format&fit=crop&w=600&q=80' },
      bebida_malta: { name: 'Malta Polar 250ml', category: 'bebidas', price: 1.50, stock: 60, activo: true, unit: 'unidad', image: 'https://images.unsplash.com/photo-1608270191854-f726715f5a89?auto=format&fit=crop&w=600&q=80', imagen_url: 'https://images.unsplash.com/photo-1608270191854-f726715f5a89?auto=format&fit=crop&w=600&q=80' },
      bebida_coca: { name: 'Coca-Cola 355ml', category: 'bebidas', price: 1.20, stock: 60, activo: true, unit: 'unidad', image: 'https://images.unsplash.com/photo-1622483767028-3f66f32aef97?auto=format&fit=crop&w=600&q=80', imagen_url: 'https://images.unsplash.com/photo-1622483767028-3f66f32aef97?auto=format&fit=crop&w=600&q=80' },
      bebida_agua: { name: 'Agua Mineral 500ml', category: 'bebidas', price: 1.00, stock: 80, activo: true, unit: 'unidad', image: 'https://images.unsplash.com/photo-1548839140-29a749e1bc4e?auto=format&fit=crop&w=600&q=80', imagen_url: 'https://images.unsplash.com/photo-1548839140-29a749e1bc4e?auto=format&fit=crop&w=600&q=80' },
      bebida_te: { name: 'Té Frío Lipton 500ml', category: 'bebidas', price: 1.50, stock: 50, activo: true, unit: 'unidad', image: 'https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=600&q=80', imagen_url: 'https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=600&q=80' },
      yogurt_fresa: { name: 'Yogurt Artesanal de Fresa 250ml', category: 'yogurt', price: 2.00, stock: 30, activo: true, unit: 'unidad', image: 'https://images.unsplash.com/photo-1488477181946-6428a0291777?auto=format&fit=crop&w=600&q=80', imagen_url: 'https://images.unsplash.com/photo-1488477181946-6428a0291777?auto=format&fit=crop&w=600&q=80' },
      yogurt_melocoton: { name: 'Yogurt Artesanal Melocotón 250ml', category: 'yogurt', price: 2.00, stock: 30, activo: true, unit: 'unidad', image: 'https://images.unsplash.com/photo-1571212515416-fef01fc43637?auto=format&fit=crop&w=600&q=80', imagen_url: 'https://images.unsplash.com/photo-1571212515416-fef01fc43637?auto=format&fit=crop&w=600&q=80' },
      yogurt_griego: { name: 'Yogurt Griego Natural 250ml', category: 'yogurt', price: 2.50, stock: 30, activo: true, unit: 'unidad', image: 'https://images.unsplash.com/photo-1505252585461-04db1eb84625?auto=format&fit=crop&w=600&q=80', imagen_url: 'https://images.unsplash.com/photo-1505252585461-04db1eb84625?auto=format&fit=crop&w=600&q=80' },
      mayor_donas: { name: 'Donas: Docena (12)', category: 'mayor', stock: 20, activo: true, unit: 'caja' },
      mayor_dulces: { name: 'Dulces de Pastelería (20 Dulces)', category: 'mayor', stock: 15, activo: true, unit: 'caja' },
      mayor_milhojas: { name: 'Milhojas (24 Milhojas)', category: 'mayor', stock: 15, activo: true, unit: 'caja' }
    }
  };
  writeLocalStock(defaultData);
  return defaultData;
}

export function writeLocalStock(data) {
  try {
    data.updated_at = new Date().toISOString();
    fs.writeFileSync(STOCK_BACKUP_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {}
}

/**
 * Descarga el estado actual de PostgreSQL al archivo local de respaldo
 */
export async function syncStockToLocalFile() {
  if (!isPgReady || !pool) return;
  try {
    const resProds = await pool.query('SELECT id, nombre, categoria, precio, cantidad_disponible, activo, disponible, imagen_url, tipo_relleno, color_sabor, descripcion FROM productos ORDER BY categoria, id');
    const resCfg = await pool.query("SELECT valor FROM configuracion_tienda WHERE clave = 'store_open' LIMIT 1");
    const isOpen = resCfg.rows.length > 0 ? (resCfg.rows[0].valor === 'true') : true;

    const resDonas = await pool.query("SELECT valor FROM configuracion_tienda WHERE clave = 'donas_unitarias_stock' LIMIT 1");
    const donasStock = resDonas.rows.length > 0 ? (parseInt(resDonas.rows[0].valor, 10) || 100) : 100;

    const prevLocal = readLocalStock();
    const stockMap = {};
    for (const row of resProds.rows) {
      stockMap[row.id] = {
        name: row.nombre,
        category: row.categoria,
        price: Number(row.precio),
        stock: Number(row.cantidad_disponible),
        activo: Boolean(row.activo && row.disponible),
        image: row.imagen_url || null,
        imagen_url: row.imagen_url || null,
        fillingType: row.tipo_relleno || null,
        flavorColor: row.color_sabor || null,
        description: row.descripcion || '',
        unit: row.categoria === 'mayor' ? 'caja' : 'unidad'
      };
    }

    writeLocalStock({
      store_open: isOpen,
      donas_unitarias_stock: donasStock,
      store_settings: prevLocal.store_settings || null,
      toppings_config: prevLocal.toppings_config || null,
      products: stockMap
    });
  } catch (e) {
    console.warn('⚠️ [Stock] Error sincronizando PG a local:', e.message);
  }
}

/**
 * Consulta si la tienda está abierta
 */
export async function isStoreOpen() {
  await getDbPool();
  if (isPgReady && pool) {
    try {
      const res = await pool.query("SELECT valor FROM configuracion_tienda WHERE clave = 'store_open' LIMIT 1");
      if (res.rows.length > 0) {
        return res.rows[0].valor === 'true';
      }
    } catch (e) {
      console.warn('⚠️ [Stock] Error consultando store_open en PG:', e.message);
    }
  }
  const local = readLocalStock();
  return local.store_open !== false;
}

/**
 * Cambia el estado de apertura de la tienda (Abierta / Cerrada)
 */
export async function setStoreOpen(isOpen) {
  const boolVal = Boolean(isOpen);
  await getDbPool();
  if (isPgReady && pool) {
    try {
      await pool.query(
        "INSERT INTO configuracion_tienda (clave, valor, descripcion) VALUES ('store_open', $1, 'Indica si la tienda está recibiendo pedidos') ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_en = CURRENT_TIMESTAMP",
        [boolVal ? 'true' : 'false']
      );
    } catch (e) {
      console.warn('⚠️ [Stock] Error guardando store_open en PG:', e.message);
    }
  }
  const local = readLocalStock();
  local.store_open = boolVal;
  writeLocalStock(local);
  return boolVal;
}

/**
 * Consulta el stock global de donas unitarias disponibles para armar hoy
 */
export async function getDonasUnitariasStock() {
  await initStockSchema();
  if (isPgReady && pool) {
    try {
      const res = await pool.query("SELECT valor FROM configuracion_tienda WHERE clave = 'donas_unitarias_stock' LIMIT 1");
      if (res.rows.length > 0) {
        return Math.max(0, parseInt(res.rows[0].valor, 10) || 0);
      }
    } catch (e) {
      console.warn('⚠️ [Stock] Error consultando donas_unitarias_stock en PG:', e.message);
    }
  }
  const local = readLocalStock();
  if (typeof local.donas_unitarias_stock === 'number') {
    return local.donas_unitarias_stock;
  }
  return 100;
}

/**
 * Actualiza la cantidad global de donas unitarias disponibles para armar hoy.
 * Aplica para todos los sabores de donas al detal simultáneamente.
 */
export async function setDonasUnitariasStock(qty) {
  const stockVal = Math.max(0, parseInt(qty, 10) || 0);
  const activoVal = stockVal > 0;
  await initStockSchema();

  if (isPgReady && pool) {
    try {
      await pool.query(
        `INSERT INTO configuracion_tienda (clave, valor, descripcion)
         VALUES ('donas_unitarias_stock', $1, 'Cantidad global de donas unitarias horneadas disponibles')
         ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_en = CURRENT_TIMESTAMP`,
        [String(stockVal)]
      );

      // Actualizar todos los sabores de donas con este stock común
      await pool.query(
        `UPDATE productos
         SET cantidad_disponible = $1, activo = $2, disponible = $2, actualizado_en = CURRENT_TIMESTAMP
         WHERE categoria = 'donas'`,
        [stockVal, activoVal]
      );

      await syncStockToLocalFile();
      return { ok: true, stock: stockVal, activo: activoVal };
    } catch (e) {
      console.warn('⚠️ [Stock] Error actualizando donas_unitarias_stock en PG:', e.message);
    }
  }

  const local = readLocalStock();
  local.donas_unitarias_stock = stockVal;
  if (local.products) {
    Object.keys(local.products).forEach(id => {
      if (local.products[id].category === 'donas') {
        local.products[id].stock = stockVal;
        local.products[id].activo = activoVal;
      }
    });
  }
  writeLocalStock(local);
  return { ok: true, stock: stockVal, activo: activoVal };
}

/**
 * Obtiene la lista completa de stock de todos los productos
 */
export async function getStockList() {
  await initStockSchema();
  if (isPgReady && pool) {
    try {
      const res = await pool.query(`
        SELECT id, nombre, categoria, precio, cantidad_disponible, activo, disponible, info_mayor, imagen_url, descripcion, tipo_relleno, color_sabor
        FROM productos
        ORDER BY categoria, nombre
      `);
      return res.rows.map(r => ({
        id: r.id,
        nombre: r.nombre,
        categoria: r.categoria,
        precio: Number(r.precio),
        stock: Number(r.cantidad_disponible),
        activo: Boolean(r.activo && r.disponible),
        disponible: Boolean(r.activo && r.disponible),
        image: r.imagen_url || null,
        imagen_url: r.imagen_url || null,
        descripcion: r.descripcion || '',
        fillingType: r.tipo_relleno || null,
        flavorColor: r.color_sabor || null,
        unidad: r.categoria === 'mayor' ? 'caja' : 'unidad',
        tipo: r.categoria === 'mayor' ? 'Al Mayor' : 'Al Detal',
        estado: (Number(r.cantidad_disponible) <= 0 || !r.activo || !r.disponible) ? 'Agotado' : 'Disponible'
      }));
    } catch (e) {
      console.warn('⚠️ [Stock] Error listando productos de PG:', e.message);
    }
  }

  const local = readLocalStock();
  return Object.keys(local.products).map(id => {
    const p = local.products[id];
    return {
      id,
      nombre: p.name,
      categoria: p.category,
      precio: p.price !== undefined ? Number(p.price) : 2.50,
      stock: p.stock,
      activo: p.activo && p.stock > 0,
      disponible: p.activo && p.stock > 0,
      image: p.image || p.imagen_url || null,
      imagen_url: p.image || p.imagen_url || null,
      descripcion: p.description || p.descripcion || '',
      fillingType: p.fillingType || null,
      flavorColor: p.flavorColor || null,
      unidad: p.unit || (p.category === 'mayor' ? 'caja' : 'unidad'),
      tipo: p.category === 'mayor' ? 'Al Mayor' : 'Al Detal',
      estado: (p.stock <= 0 || !p.activo) ? 'Agotado' : 'Disponible'
    };
  });
}

/**
 * Actualiza manualmente el stock de un producto
 */
export async function updateProductStock(id, newStock, optActivo) {
  const stockVal = Math.max(0, parseInt(newStock, 10) || 0);
  const activoVal = (typeof optActivo === 'boolean') ? optActivo : (stockVal > 0);
  await initStockSchema();

  if (isPgReady && pool) {
    try {
      await pool.query(
        `UPDATE productos 
         SET cantidad_disponible = $1, activo = $2, disponible = $2, actualizado_en = CURRENT_TIMESTAMP
         WHERE id = $3`,
        [stockVal, activoVal, id]
      );
      await syncStockToLocalFile();
      return { ok: true, id, stock: stockVal, activo: activoVal };
    } catch (e) {
      console.warn('⚠️ [Stock] Error actualizando stock en PG:', e.message);
    }
  }

  const local = readLocalStock();
  if (local.products && local.products[id]) {
    local.products[id].stock = stockVal;
    local.products[id].activo = activoVal;
    writeLocalStock(local);
  }
  return { ok: true, id, stock: stockVal, activo: activoVal };
}

/**
 * Guarda o actualiza un producto completo en base de datos con su stock correspondiente
 */
export async function saveProduct(prod) {
  if (!prod || !prod.id) return { ok: false, error: 'Datos de producto inválidos.' };
  await initStockSchema();
  const stockVal = Math.max(0, parseInt(prod.stock, 10) || 0);
  const activoVal = stockVal > 0 && prod.available !== false;

  if (isPgReady && pool) {
    try {
      await pool.query(
        `INSERT INTO productos (id, nombre, categoria, precio, tipo_relleno, color_sabor, descripcion, imagen_url, cantidad_disponible, activo, disponible, actualizado_en)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, CURRENT_TIMESTAMP)
         ON CONFLICT (id) DO UPDATE SET
           nombre = EXCLUDED.nombre,
           categoria = EXCLUDED.categoria,
           precio = EXCLUDED.precio,
           tipo_relleno = EXCLUDED.tipo_relleno,
           color_sabor = EXCLUDED.color_sabor,
           descripcion = EXCLUDED.descripcion,
           imagen_url = EXCLUDED.imagen_url,
           cantidad_disponible = EXCLUDED.cantidad_disponible,
           activo = EXCLUDED.activo,
           disponible = EXCLUDED.disponible,
           actualizado_en = CURRENT_TIMESTAMP`,
        [
          prod.id,
          prod.name || 'Producto sin nombre',
          prod.category || 'donas',
          parseFloat(prod.price) || 2.50,
          prod.fillingType || null,
          prod.flavorColor || null,
          prod.description || '',
          prod.image || null,
          stockVal,
          activoVal
        ]
      );
      await syncStockToLocalFile();
      return { ok: true, product: prod, stock: stockVal, activo: activoVal };
    } catch (e) {
      console.warn('⚠️ [Stock] Error guardando producto en PG:', e.message);
    }
  }

  const local = readLocalStock();
  local.products[prod.id] = {
    name: prod.name,
    category: prod.category,
    price: parseFloat(prod.price) || 2.50,
    stock: stockVal,
    activo: activoVal,
    image: prod.image || prod.image_url || null,
    imagen_url: prod.image || prod.image_url || null,
    fillingType: prod.fillingType || null,
    flavorColor: prod.flavorColor || null,
    description: prod.description || '',
    unit: prod.category === 'mayor' ? 'caja' : 'unidad'
  };
  writeLocalStock(local);
  return { ok: true, product: prod, stock: stockVal, activo: activoVal };
}

/**
 * Elimina permanentemente un producto de PostgreSQL y del respaldo local
 */
export async function deleteProduct(id) {
  if (!id) return { ok: false, error: 'ID de producto inválido.' };
  await initStockSchema();

  if (isPgReady && pool) {
    try {
      await pool.query('DELETE FROM productos WHERE id = $1', [id]);
      await syncStockToLocalFile();
      return { ok: true, id };
    } catch (e) {
      console.warn('⚠️ [Stock] Error eliminando producto en PG:', e.message);
    }
  }

  const local = readLocalStock();
  if (local.products && local.products[id]) {
    delete local.products[id];
    writeLocalStock(local);
  }
  return { ok: true, id };
}

/**
 * Obtiene la configuración persistente de la tienda (BCV, WhatsApp, PIN, estado)
 */
export async function getStoreSettings() {
  await initStockSchema();
  const open = await isStoreOpen();
  let settings = null;

  if (isPgReady && pool) {
    try {
      const res = await pool.query("SELECT valor FROM configuracion_tienda WHERE clave = 'store_settings_json' LIMIT 1");
      if (res.rows.length > 0 && res.rows[0].valor) {
        settings = JSON.parse(res.rows[0].valor);
      }
    } catch (e) {
      console.warn('⚠️ [Stock] Error leyendo store_settings_json de PG:', e.message);
    }
  }

  if (!settings) {
    const local = readLocalStock();
    settings = local.store_settings || {};
  }

  return {
    storeOpen: open,
    bcvRate: Number(settings.bcvRate) > 0 ? Number(settings.bcvRate) : 852.42,
    whatsappPrimary: settings.whatsappPrimary || '584225824566',
    whatsappVip: settings.whatsappVip || '584244107725',
    adminPin: settings.adminPin || '1234'
  };
}

/**
 * Guarda permanentemente la configuración general de la tienda en PostgreSQL y JSON
 */
export async function saveStoreSettings(cfg) {
  if (!cfg || typeof cfg !== 'object') return { ok: false, error: 'Configuración inválida.' };
  await initStockSchema();

  const current = await getStoreSettings();
  const merged = {
    storeOpen: typeof cfg.storeOpen === 'boolean' ? cfg.storeOpen : current.storeOpen,
    bcvRate: Number(cfg.bcvRate) > 0 ? Number(cfg.bcvRate) : current.bcvRate,
    whatsappPrimary: (cfg.whatsappPrimary && String(cfg.whatsappPrimary).trim()) || current.whatsappPrimary,
    whatsappVip: (cfg.whatsappVip && String(cfg.whatsappVip).trim()) || current.whatsappVip,
    adminPin: (cfg.adminPin && String(cfg.adminPin).trim()) || current.adminPin
  };

  if (typeof cfg.storeOpen === 'boolean') {
    await setStoreOpen(cfg.storeOpen);
  }

  if (isPgReady && pool) {
    try {
      await pool.query(
        `INSERT INTO configuracion_tienda (clave, valor, descripcion, actualizado_en)
         VALUES ('store_settings_json', $1, 'Configuración general persistente de Liz Donas (BCV, WhatsApp, PIN)', CURRENT_TIMESTAMP)
         ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_en = CURRENT_TIMESTAMP`,
        [JSON.stringify(merged)]
      );
    } catch (e) {
      console.warn('⚠️ [Stock] Error guardando store_settings_json en PG:', e.message);
    }
  }

  const local = readLocalStock();
  local.store_open = merged.storeOpen;
  local.store_settings = merged;
  writeLocalStock(local);
  return { ok: true, settings: merged };
}

/**
 * Obtiene la lista de toppings y su disponibilidad persistente
 */
export async function getToppingsConfig() {
  await initStockSchema();
  if (isPgReady && pool) {
    try {
      const res = await pool.query("SELECT valor FROM configuracion_tienda WHERE clave = 'toppings_config_json' LIMIT 1");
      if (res.rows.length > 0 && res.rows[0].valor) {
        return JSON.parse(res.rows[0].valor);
      }
    } catch (e) {
      console.warn('⚠️ [Stock] Error leyendo toppings_config_json de PG:', e.message);
    }
  }
  const local = readLocalStock();
  return local.toppings_config || null;
}

/**
 * Guarda permanentemente los toppings y su stock en PostgreSQL y JSON
 */
export async function saveToppingsConfig(data) {
  if (!data || !data.toppings) return { ok: false, error: 'Datos de toppings inválidos.' };
  await initStockSchema();

  const payload = {
    toppings: data.toppings,
    toppingsStock: data.toppingsStock || {}
  };

  if (isPgReady && pool) {
    try {
      await pool.query(
        `INSERT INTO configuracion_tienda (clave, valor, descripcion, actualizado_en)
         VALUES ('toppings_config_json', $1, 'Toppings clásicos/premium y disponibilidad persistente', CURRENT_TIMESTAMP)
         ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_en = CURRENT_TIMESTAMP`,
        [JSON.stringify(payload)]
      );
    } catch (e) {
      console.warn('⚠️ [Stock] Error guardando toppings_config_json en PG:', e.message);
    }
  }

  const local = readLocalStock();
  local.toppings_config = payload;
  writeLocalStock(local);
  return { ok: true, data: payload };
}

/**
 * 🚀 FUNCIÓN PRINCIPAL DE VERIFICACIÓN Y DESCUENTO DE STOCK
 * 
 * Items recibidos: Array<{ id: string, quantity: number, name?: string, category?: string }>
 * Reglas de negocio:
 *   1. Si la tienda está apagada (store_open = false): Rechaza la compra inmediatamente.
 *   2. Para cada producto:
 *      - Si es al detal (donas, milhojas, bebidas, yogurt): resta quantity unidades.
 *      - Si es al mayor (mayor_donas, etc.): resta quantity cajas.
 *   3. Si stock < cantidad requerida: ABORTA la transacción completa y devuelve error de stock insuficiente.
 *   4. Si stock resultante === 0: actualiza estado a agotado (activo = false, disponible = false).
 *   5. Todo se ejecuta de forma atómica con transacción SQL (BEGIN / FOR UPDATE / COMMIT).
 */
export async function verifyAndDeductStock(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: 'El pedido no contiene ningún producto para procesar.' };
  }

  await initStockSchema();

  // 1. Verificar si la tienda está abierta
  const open = await isStoreOpen();
  if (!open) {
    return {
      ok: false,
      storeClosed: true,
      error: 'Lo sentimos, nuestra tienda y cocina se encuentran cerradas en este momento. No es posible realizar pedidos.'
    };
  }

  // 2. Agrupar cantidades requeridas por ID de producto (ej: 2 donas iguales con distintos rellenos)
  const requiredQuantities = {};
  let totalDonasUnitariasReq = 0;

  for (const item of items) {
    const pid = String(item.id || '').trim();
    const qty = Math.max(1, parseInt(item.quantity, 10) || 1);
    if (!pid) continue;
    requiredQuantities[pid] = (requiredQuantities[pid] || 0) + qty;
    const cat = String(item.category || '').toLowerCase();
    if ((cat === 'donas' || pid.startsWith('dona_')) && pid !== 'mayor_donas') {
      totalDonasUnitariasReq += qty;
    }
  }

  const productIds = Object.keys(requiredQuantities);
  if (productIds.length === 0) {
    return { ok: false, error: 'No se identificaron productos válidos en el carrito.' };
  }

  // Modo PostgreSQL con transacción atómica
  if (isPgReady && pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Si el pedido incluye donas unitarias, verificar y bloquear el stock global de donas
      let currentDonasStock = 0;
      if (totalDonasUnitariasReq > 0) {
        const donasCfg = await client.query("SELECT valor FROM configuracion_tienda WHERE clave = 'donas_unitarias_stock' FOR UPDATE");
        currentDonasStock = donasCfg.rows.length > 0 ? (parseInt(donasCfg.rows[0].valor, 10) || 0) : 0;

        if (currentDonasStock <= 0) {
          await client.query('ROLLBACK');
          client.release();
          return {
            ok: false,
            outOfStock: true,
            error: 'Lo sentimos, las donas unitarias se encuentran AGOTADAS en cocina para hoy.'
          };
        }

        if (currentDonasStock < totalDonasUnitariasReq) {
          await client.query('ROLLBACK');
          client.release();
          return {
            ok: false,
            outOfStock: true,
            error: `Stock insuficiente de donas unitarias. Solicitaste ${totalDonasUnitariasReq} donas, pero solo quedan ${currentDonasStock} disponibles para hoy.`
          };
        }
      }

      // Consultar y bloquear filas para actualización concurrente segura (SELECT ... FOR UPDATE)
      const res = await client.query(
        `SELECT id, nombre, categoria, cantidad_disponible, activo, disponible 
         FROM productos 
         WHERE id = ANY($1::text[]) 
         FOR UPDATE`,
        [productIds]
      );

      const dbProducts = {};
      res.rows.forEach(r => { dbProducts[r.id] = r; });

      // Validar disponibilidad y stock suficiente para CADA producto antes de restar nada
      for (const pid of productIds) {
        const prod = dbProducts[pid];
        const reqQty = requiredQuantities[pid];

        if (!prod) {
          await client.query('ROLLBACK');
          client.release();
          return {
            ok: false,
            error: `El producto con código "${pid}" no existe en el catálogo de la tienda.`,
            productId: pid
          };
        }

        // Si es una dona unitaria, la disponibilidad global ya fue validada con totalDonasUnitariasReq
        if (prod.categoria === 'donas') {
          if (!prod.activo || !prod.disponible || currentDonasStock <= 0) {
            await client.query('ROLLBACK');
            client.release();
            return {
              ok: false,
              outOfStock: true,
              productId: pid,
              productName: prod.nombre,
              error: `El sabor "${prod.nombre}" se encuentra temporalmente agotado.`
            };
          }
          continue;
        }

        const isWholesale = prod.categoria === 'mayor';
        const unitName = isWholesale ? (reqQty === 1 ? 'caja' : 'cajas') : (reqQty === 1 ? 'unidad' : 'unidades');
        const currentStock = Number(prod.cantidad_disponible);

        // Si ya está inactivo o sin stock
        if (!prod.activo || !prod.disponible || currentStock <= 0) {
          await client.query('ROLLBACK');
          client.release();
          return {
            ok: false,
            outOfStock: true,
            productId: pid,
            productName: prod.nombre,
            currentStock: 0,
            requestedQty: reqQty,
            error: `El producto "${prod.nombre}" se encuentra AGOTADO en cocina.`
          };
        }

        // Si el stock actual no alcanza para cubrir la cantidad solicitada
        if (currentStock < reqQty) {
          await client.query('ROLLBACK');
          client.release();
          return {
            ok: false,
            outOfStock: true,
            productId: pid,
            productName: prod.nombre,
            currentStock: currentStock,
            requestedQty: reqQty,
            error: `Stock insuficiente para "${prod.nombre}". Solicitaste ${reqQty} ${unitName}, pero solo quedan ${currentStock} disponibles.`
          };
        }
      }

      // Si todos los productos tienen stock suficiente, procedemos a descontar
      const deductionDetails = [];

      // Descontar del pool común de donas unitarias
      if (totalDonasUnitariasReq > 0) {
        const newDonasStock = Math.max(0, currentDonasStock - totalDonasUnitariasReq);
        const donasActivo = newDonasStock > 0;
        await client.query(
          "UPDATE configuracion_tienda SET valor = $1, actualizado_en = CURRENT_TIMESTAMP WHERE clave = 'donas_unitarias_stock'",
          [String(newDonasStock)]
        );
        await client.query(
          "UPDATE productos SET cantidad_disponible = $1, activo = $2, disponible = $2, actualizado_en = CURRENT_TIMESTAMP WHERE categoria = 'donas'",
          [newDonasStock, donasActivo]
        );
        deductionDetails.push({
          id: 'donas_unitarias_global',
          nombre: 'Donas Unitarias (Pool Común)',
          descontado: totalDonasUnitariasReq,
          unidad: totalDonasUnitariasReq === 1 ? 'dona' : 'donas',
          stockAnterior: currentDonasStock,
          nuevoStock: newDonasStock,
          estado: donasActivo ? 'Disponible' : 'Agotado (0 stock)'
        });
      }

      // Descontar productos que no son donas (acompañantes y al mayor)
      for (const pid of productIds) {
        const prod = dbProducts[pid];
        if (prod.categoria === 'donas') continue;

        const reqQty = requiredQuantities[pid];
        const currentStock = Number(prod.cantidad_disponible);
        const newStock = Math.max(0, currentStock - reqQty);
        const isWholesale = prod.categoria === 'mayor';
        const unitName = isWholesale ? (reqQty === 1 ? 'caja' : 'cajas') : (reqQty === 1 ? 'unidad' : 'unidades');
        const isNowAgotado = newStock === 0;
        const newActivo = !isNowAgotado;

        await client.query(
          `UPDATE productos 
           SET cantidad_disponible = $1, activo = $2, disponible = $2, actualizado_en = CURRENT_TIMESTAMP 
           WHERE id = $3`,
          [newStock, newActivo, pid]
        );

        deductionDetails.push({
          id: pid,
          nombre: prod.nombre,
          categoria: prod.categoria,
          descontado: reqQty,
          unidad: unitName,
          stockAnterior: currentStock,
          nuevoStock: newStock,
          estado: isNowAgotado ? 'Agotado (0 stock)' : 'Disponible'
        });
      }

      await client.query('COMMIT');
      client.release();

      // Sincronizar con respaldo local
      await syncStockToLocalFile();

      return {
        ok: true,
        message: 'Stock verificado y descontado exitosamente en base de datos.',
        deductions: deductionDetails
      };
    } catch (dbErr) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      console.error('❌ [Stock] Error durante la transacción de descuento:', dbErr);
      return {
        ok: false,
        error: 'Ocurrió un error al verificar el stock en la base de datos: ' + dbErr.message
      };
    }
  }

  // Respaldo local JSON si PG no está disponible
  const local = readLocalStock();
  let localDonasStock = typeof local.donas_unitarias_stock === 'number' ? local.donas_unitarias_stock : 100;
  if (totalDonasUnitariasReq > 0) {
    if (localDonasStock <= 0) {
      return { ok: false, outOfStock: true, error: 'Lo sentimos, las donas unitarias se encuentran AGOTADAS en cocina para hoy.' };
    }
    if (localDonasStock < totalDonasUnitariasReq) {
      return { ok: false, outOfStock: true, error: `Stock insuficiente de donas. Solicitaste ${totalDonasUnitariasReq} donas, pero solo quedan ${localDonasStock} disponibles para hoy.` };
    }
  }

  for (const pid of productIds) {
    const prod = local.products[pid];
    if (prod && prod.category === 'donas') continue;
    const reqQty = requiredQuantities[pid];
    if (!prod) {
      return { ok: false, error: `El producto "${pid}" no se encuentra en el catálogo local.` };
    }
    const isWholesale = prod.category === 'mayor';
    const unitName = isWholesale ? (reqQty === 1 ? 'caja' : 'cajas') : (reqQty === 1 ? 'unidad' : 'unidades');
    if (!prod.activo || prod.stock <= 0) {
      return {
        ok: false,
        outOfStock: true,
        error: `El producto "${prod.name}" se encuentra AGOTADO.`
      };
    }
    if (prod.stock < reqQty) {
      return {
        ok: false,
        outOfStock: true,
        error: `Stock insuficiente para "${prod.name}". Solicitaste ${reqQty} ${unitName}, pero solo quedan ${prod.stock} disponibles.`
      };
    }
  }

  const deductionDetails = [];
  if (totalDonasUnitariasReq > 0) {
    const prevDonas = localDonasStock;
    localDonasStock = Math.max(0, localDonasStock - totalDonasUnitariasReq);
    local.donas_unitarias_stock = localDonasStock;
    Object.keys(local.products).forEach(id => {
      if (local.products[id].category === 'donas') {
        local.products[id].stock = localDonasStock;
        local.products[id].activo = localDonasStock > 0;
      }
    });
    deductionDetails.push({
      id: 'donas_unitarias_global',
      nombre: 'Donas Unitarias (Pool Común)',
      descontado: totalDonasUnitariasReq,
      stockAnterior: prevDonas,
      nuevoStock: localDonasStock,
      estado: localDonasStock > 0 ? 'Disponible' : 'Agotado (0 stock)'
    });
  }

  for (const pid of productIds) {
    const prod = local.products[pid];
    if (prod.category === 'donas') continue;
    const reqQty = requiredQuantities[pid];
    const prev = prod.stock;
    prod.stock = Math.max(0, prod.stock - reqQty);
    if (prod.stock === 0) {
      prod.activo = false;
    }
    deductionDetails.push({
      id: pid,
      nombre: prod.name,
      descontado: reqQty,
      stockAnterior: prev,
      nuevoStock: prod.stock,
      estado: prod.stock === 0 ? 'Agotado (0 stock)' : 'Disponible'
    });
  }

  writeLocalStock(local);
  return {
    ok: true,
    message: 'Stock verificado y descontado exitosamente (almacén local).',
    deductions: deductionDetails
  };
}

/* =============================================================================
   MODO CLI: EJECUCIÓN DIRECTA DESDE TERMINAL
   ============================================================================= */
async function runCli() {
  const args = process.argv.slice(2);
  console.log('\n🍩 =========================================================');
  console.log('🍩 LIZ DONAS — REPORTE DE STOCK Y ESTADO DE TIENDA');
  console.log('🍩 =========================================================\n');

  await initStockSchema();
  const open = await isStoreOpen();
  console.log(`🏪 Estado de la tienda: ${open ? '🟢 ABIERTA (Recibiendo pedidos)' : '🔴 CERRADA (No recibe pedidos)'}`);

  // Subcomando: --toggle
  if (args.includes('--toggle')) {
    const newState = !open;
    await setStoreOpen(newState);
    console.log(`\n🔄 Estado cambiado a: ${newState ? '🟢 ABIERTA' : '🔴 CERRADA'}\n`);
    if (pool) await pool.end();
    return;
  }

  // Subcomando: --set <id> <stock>
  const setIdx = args.indexOf('--set');
  if (setIdx !== -1 && args[setIdx + 1] && args[setIdx + 2]) {
    const pid = args[setIdx + 1];
    const qty = parseInt(args[setIdx + 2], 10);
    const res = await updateProductStock(pid, qty);
    console.log(`\n✏️ Stock actualizado para "${pid}": ${res.stock} unidades/cajas (Activo: ${res.activo})\n`);
    if (pool) await pool.end();
    return;
  }

  // Subcomando: --test-deduct <id> <qty>
  const testIdx = args.indexOf('--test-deduct');
  if (testIdx !== -1 && args[testIdx + 1]) {
    const pid = args[testIdx + 1];
    const qty = parseInt(args[testIdx + 2] || '1', 10);
    console.log(`\n🧪 Probando verificación y descuento para "${pid}" x${qty}...`);
    const res = await verifyAndDeductStock([{ id: pid, quantity: qty }]);
    console.log('Resultado:', JSON.stringify(res, null, 2));
    if (pool) await pool.end();
    return;
  }

  // Reporte general de stock
  const prods = await getStockList();
  console.log(`\n📋 CATÁLOGO COMPLETO DE PRODUCTOS (${prods.length} productos registrados):\n`);

  console.log(
    'ID'.padEnd(22) +
    'NOMBRE'.padEnd(36) +
    'TIPO / UNIDAD'.padEnd(16) +
    'STOCK'.padEnd(10) +
    'ESTADO'
  );
  console.log('─'.repeat(94));

  for (const p of prods) {
    const unitDesc = p.unidad === 'caja' ? 'Al Mayor (cajas)' : 'Detal (unidades)';
    const statusIcon = p.estado === 'Agotado' ? '❌ AGOTADO' : '✅ En stock';
    console.log(
      p.id.padEnd(22) +
      p.nombre.padEnd(36) +
      unitDesc.padEnd(16) +
      String(p.stock).padEnd(10) +
      statusIcon
    );
  }

  console.log('\n💡 Comandos disponibles en consola:');
  console.log('   node server/stock.js                     -> Ver reporte completo');
  console.log('   node server/stock.js --toggle            -> Abrir o cerrar la tienda');
  console.log('   node server/stock.js --set <id> <stock>  -> Asignar stock a un producto');
  console.log('   node server/stock.js --test-deduct <id> <qty> -> Probar descuento de compra');
  console.log('🍩 =========================================================\n');

  if (pool) await pool.end();
}

// Si se ejecuta directamente desde la línea de comandos
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runCli().catch(err => {
    console.error('Error en CLI de stock:', err);
    process.exit(1);
  });
}
