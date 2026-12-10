-- =============================================================================
-- 🍩 BASE DE DATOS OFICIAL: LIZ DONAS (PostgreSQL)
-- =============================================================================
-- ¿QUÉ ES ESTE ARCHIVO?
-- Este archivo contiene todas las instrucciones necesarias para crear desde cero
-- la base de datos de la tienda "Liz Donas" y su Panel de Administración.
--
-- ¿QUÉ INCLUYE?
--   1. Creación de las 7 tablas principales del sistema (explicadas paso a paso).
--   2. Índices para que el buscador del Panel Admin y la tienda funcionen rápido.
--   3. Los 3 usuarios de inicio de sesión (Administrador, Cliente VIP y Regular).
--   4. El catálogo real de productos (Donas, Milhojas, Bebidas, Yogurts y Mayor).
--   5. La lista oficial de Toppings (Clásicos y Premium) con su control de stock.
--   6. Las Zonas de Delivery de Valencia y la Configuración General de la tienda.
--   * NOTA: No incluye pedidos falsos ni ventas de prueba; la tabla de pedidos
--     queda 100% limpia y lista para recibir pedidos reales de los clientes.
--
-- ¿CÓMO USARLO?
--   Opción A (Por terminal): psql -U postgres -f database_setup.sql
--   Opción B (En pgAdmin 4): Abre "Query Tool" y ejecuta el contenido desde la
--                            sección de "1. TABLA DE USUARIOS" en adelante.
-- =============================================================================

DROP DATABASE IF EXISTS liz_donas_db;
CREATE DATABASE liz_donas_db;

\c liz_donas_db;

-- =============================================================================
-- 1. TABLA DE USUARIOS (usuarios)
-- =============================================================================
-- ¿Para qué sirve?
-- Guarda las cuentas que pueden iniciar sesión en la página:
--   • 'admin'           -> Entra al Panel de Administración (admin.html).
--   • 'cliente_vip'     -> Tiene atención prioritaria por WhatsApp.
--   • 'cliente_regular' -> Cliente normal registrado en la tienda.
-- =============================================================================
CREATE TABLE IF NOT EXISTS usuarios (
    id VARCHAR(50) PRIMARY KEY,              -- Identificador único (ej: 'u_admin')
    nombre VARCHAR(100) NOT NULL,            -- Nombre completo de la persona
    correo VARCHAR(255) UNIQUE NOT NULL,     -- Correo electrónico o usuario ('admin')
    contrasena_encriptada VARCHAR(255) NOT NULL, -- Contraseña encriptada por seguridad
    rol VARCHAR(20) CHECK (rol IN ('admin', 'cliente_vip', 'cliente_regular')) NOT NULL,
    correo_verificado BOOLEAN DEFAULT FALSE, -- Verificación por correo OTP (FALSE al registrarse, TRUE al validar código de 6 dígitos)
    codigo_verificacion VARCHAR(10),         -- Código temporal aleatorio de 6 dígitos enviado al correo
    codigo_expira_en TIMESTAMP,              -- Fecha y hora exacta en que vence el código (10 minutos después de generarse)
    intentos_codigo INTEGER DEFAULT 0,       -- Contador de intentos fallidos consecutivos (protección contra fuerza bruta)
    ultimo_cambio_contrasena TIMESTAMP,      -- Fecha del último cambio de clave (restricción: 1 cambio cada 15 días)
    activo BOOLEAN DEFAULT TRUE,             -- Permite activar/desactivar la cuenta
    creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- =============================================================================
-- 2. TABLA DE PRODUCTOS DEL CATÁLOGO (productos)
-- =============================================================================
-- ¿Para qué sirve?
-- Guarda todo el menú que se muestra en la tienda y que puedes crear, editar,
-- eliminar o marcar como "Disponible / Agotado" desde el Panel Admin.
-- =============================================================================
CREATE TABLE IF NOT EXISTS productos (
    id VARCHAR(50) PRIMARY KEY,              -- Código único (ej: 'dona_arequipe')
    nombre VARCHAR(200) NOT NULL,            -- Nombre visible para el cliente
    categoria VARCHAR(50) NOT NULL,          -- 'donas', 'milhojas', 'bebidas', 'yogurt', 'mayor'
    precio DECIMAL(10,2) NOT NULL,           -- Precio en dólares (USD)
    cantidad_disponible INTEGER DEFAULT 50 NOT NULL, -- Cantidad en inventario (unidades al detal o cajas al mayor)
    disponible BOOLEAN DEFAULT TRUE,         -- TRUE si hay inventario y la tienda lo ofrece
    tipo_relleno VARCHAR(20) CHECK (tipo_relleno IN ('regular', 'premium')), -- Solo para donas: define si permite 1 o 2 toppings
    color_sabor VARCHAR(20),                 -- Color HEX del sabor/glaseado 3D de la dona (ej: '#f7739f', '#c97b32')
    info_mayor TEXT,                         -- Nota informativa para compras al mayor
    descripcion TEXT,                        -- Explicación de ingredientes que ve el cliente
    imagen_url TEXT,                         -- Foto del producto (archivo Base64 o URL)
    activo BOOLEAN DEFAULT TRUE,             -- Switch del Panel Admin: TRUE = Disponible, FALSE = Agotado
    creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- =============================================================================
-- 3. TABLA DE TOPPINGS (toppings)
-- =============================================================================
-- ¿Para qué sirve?
-- Guarda los toppings con los que el cliente personaliza su dona en 3D.
-- Se dividen en 'clasicos' y 'premium', y el administrador puede apagarlos
-- temporalmente cuando se agoten en cocina sin tener que borrarlos.
-- =============================================================================
CREATE TABLE IF NOT EXISTS toppings (
    id SERIAL PRIMARY KEY,                   -- Número automático de topping
    nombre VARCHAR(100) UNIQUE NOT NULL,     -- Ej: 'Lluvia de Colores', 'Oreo', 'Pirulín'
    tipo VARCHAR(20) CHECK (tipo IN ('clasicos', 'premium')) NOT NULL,
    disponible BOOLEAN DEFAULT TRUE,         -- Switch del Panel Admin: TRUE = En stock, FALSE = Agotado
    creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- =============================================================================
-- 4. TABLA DE ZONAS Y SECTORES DE DELIVERY (zonas_delivery)
-- =============================================================================
-- ¿Para qué sirve?
-- Guarda los sectores de Valencia y alrededores junto con su zona y tarifa en USD
-- para que el buscador con lupa del carrito calcule el costo de envío al instante.
-- =============================================================================
CREATE TABLE IF NOT EXISTS zonas_delivery (
    id SERIAL PRIMARY KEY,
    sector VARCHAR(120) UNIQUE NOT NULL,     -- Ej: 'Los Mangos', 'Mañongo', 'Casco Central Valencia'
    zona VARCHAR(20) CHECK (zona IN ('centro', 'media', 'lejana', 'periferia')) NOT NULL,
    tarifa_usd DECIMAL(10,2) NOT NULL,       -- Costo del delivery en dólares ($1.50, $2.50, $3.50, $5.00)
    activo BOOLEAN DEFAULT TRUE
);

-- =============================================================================
-- 5. TABLA DE PEDIDOS (pedidos)
-- =============================================================================
-- ¿Para qué sirve?
-- Registra cada compra enviada desde el carrito de la tienda.
-- Alimenta las gráficas del Dashboard Admin, el historial de pedidos, los PDFs
-- descargables y guarda el comprobante de pago (número de referencia + foto/link).
-- * Empieza vacía (sin datos falsos) para registrar solo ventas reales.
-- =============================================================================
CREATE TABLE IF NOT EXISTS pedidos (
    id SERIAL PRIMARY KEY,                   -- ID numérico interno de la base de datos
    codigo_pedido VARCHAR(40) UNIQUE NOT NULL, -- Código visible (ej: 'LIZ-20261031-1042')
    usuario_id VARCHAR(50) REFERENCES usuarios(id) ON DELETE SET NULL,
    cliente_nombre VARCHAR(120) NOT NULL,    -- Nombre del comprador
    cliente_telefono VARCHAR(40) NOT NULL,   -- Teléfono WhatsApp del comprador
    zona VARCHAR(100) NOT NULL,              -- Sector y zona seleccionada para la entrega
    direccion_exacta TEXT NOT NULL,          -- Calle, edificio/casa y punto de referencia
    subtotal_usd DECIMAL(10,2) NOT NULL,     -- Suma de los productos en USD (sin delivery)
    costo_envio_usd DECIMAL(10,2) DEFAULT 0.00, -- Costo del envío en USD según la zona
    total DECIMAL(10,2) NOT NULL,            -- Total final pagado en USD (Subtotal + Delivery)
    total_bs DECIMAL(14,2) NOT NULL,         -- Total equivalente en Bolívares al momento de la compra
    tasa_bcv DECIMAL(10,2) NOT NULL,         -- Tasa BCV aplicada cuando se creó el pedido
    metodo_pago VARCHAR(20) CHECK (metodo_pago IN ('pago_movil', 'transferencia', 'efectivo')) NOT NULL,
    referencia_pago VARCHAR(100),            -- N° de referencia bancaria o indicación de efectivo
    comprobante_url TEXT,                    -- Enlace verificable de la foto del comprobante enviada por WhatsApp
    comprobante_imagen TEXT,                 -- Respaldo de la foto del comprobante (Base64 / ruta) para verla en Admin y en el PDF
    monto_efectivo_usd DECIMAL(10,2),        -- Con cuánto billete en efectivo paga el cliente (si aplica)
    vuelto_usd DECIMAL(10,2),                -- Vuelto que debe llevar el repartidor (si aplica)
    estado VARCHAR(20) CHECK (estado IN ('pendiente', 'en_proceso', 'en_camino', 'entregado', 'anulado')) DEFAULT 'pendiente',
    repartidor_id VARCHAR(50),               -- Repartidor asignado (FK a repartidores.id)
    asignado_en TIMESTAMP,                   -- Fecha y hora de asignación del delivery
    entregado_en TIMESTAMP,                  -- Fecha y hora en que se marcó entregado
    creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- =============================================================================
-- 5.1 TABLA DE REPARTIDORES / DELIVERY (repartidores)
-- =============================================================================
CREATE TABLE IF NOT EXISTS repartidores (
    id VARCHAR(50) PRIMARY KEY,
    usuario_id VARCHAR(50) UNIQUE REFERENCES usuarios(id) ON DELETE CASCADE,
    nombre VARCHAR(120) NOT NULL,
    correo VARCHAR(150) UNIQUE NOT NULL,
    telefono VARCHAR(40) NOT NULL,
    vehiculo VARCHAR(80) DEFAULT 'Moto',
    placa VARCHAR(30),
    estado_disponibilidad VARCHAR(20) CHECK (estado_disponibilidad IN ('disponible', 'ocupado', 'desconectado')) DEFAULT 'disponible',
    activo BOOLEAN DEFAULT TRUE,
    creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- =============================================================================
-- 5.2 TABLA DE SUSCRIPCIONES WEB PUSH + VAPID (suscripciones_push)
-- =============================================================================
CREATE TABLE IF NOT EXISTS suscripciones_push (
    id SERIAL PRIMARY KEY,
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    usuario_id VARCHAR(50) REFERENCES usuarios(id) ON DELETE SET NULL,
    repartidor_id VARCHAR(50) REFERENCES repartidores(id) ON DELETE SET NULL,
    rol VARCHAR(30) DEFAULT 'cliente',
    user_agent TEXT,
    creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- =============================================================================
-- 6. TABLA DE PRODUCTOS DENTRO DE CADA PEDIDO (detalle_pedidos)
-- =============================================================================
-- ¿Para qué sirve?
-- Guarda qué productos exactos llevó cada pedido, cuántas unidades y qué
-- relleno y toppings eligió el cliente en cada dona.
-- Además, de aquí las gráficas del Admin calculan cuál es la dona más vendida
-- y cuál es el topping favorito de los clientes.
-- =============================================================================
CREATE TABLE IF NOT EXISTS detalle_pedidos (
    id SERIAL PRIMARY KEY,
    pedido_id INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
    producto_id VARCHAR(50) REFERENCES productos(id) ON DELETE SET NULL,
    nombre_producto VARCHAR(200) NOT NULL,   -- Nombre guardado por si el producto cambia en el futuro
    cantidad INTEGER DEFAULT 1 NOT NULL,     -- Cantidad de unidades compradas
    precio_unitario DECIMAL(10,2) NOT NULL,  -- Precio individual en USD
    subtotal DECIMAL(10,2) NOT NULL,         -- cantidad * precio_unitario
    relleno_seleccionado VARCHAR(80),        -- Sabor del relleno (si es dona)
    topping_clasico VARCHAR(80),             -- Topping clásico elegido (ej: 'Lluvia de Colores')
    topping_premium VARCHAR(80),             -- Topping premium elegido (ej: 'Oreo' o 'N/A')
    notas_dedicatoria TEXT                   -- Nota especial del cliente (ej: 'Feliz cumpleaños')
);

-- =============================================================================
-- 7. TABLA DE CONFIGURACIÓN GENERAL DE LA TIENDA (configuracion_tienda)
-- =============================================================================
-- ¿Para qué sirve?
-- Guarda los ajustes que modificas en la pestaña "Configuración" del Panel Admin:
-- si la tienda está abierta o cerrada hoy, la tasa BCV, el PIN de seguridad (1234),
-- los números de WhatsApp y el logo oficial para los reportes en PDF.
-- =============================================================================
CREATE TABLE IF NOT EXISTS configuracion_tienda (
    clave VARCHAR(100) PRIMARY KEY,          -- Nombre del ajuste (ej: 'store_open', 'admin_pin')
    valor TEXT NOT NULL,                     -- Valor actual del ajuste
    descripcion TEXT,                        -- Explicación sencilla de qué controla ese ajuste
    actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- =============================================================================
-- 8. ÍNDICES DE VELOCIDAD (Optimización de consultas)
-- =============================================================================
-- Hacen que buscar pedidos por fecha, estado o nombre de cliente y filtrar el
-- catálogo sea instantáneo incluso cuando tengas miles de pedidos registrados.
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_usuarios_correo ON usuarios(correo);
CREATE INDEX IF NOT EXISTS idx_productos_categoria ON productos(categoria);
CREATE INDEX IF NOT EXISTS idx_productos_tipo_relleno ON productos(tipo_relleno);
CREATE INDEX IF NOT EXISTS idx_productos_activo ON productos(activo);
CREATE INDEX IF NOT EXISTS idx_pedidos_codigo ON pedidos(codigo_pedido);
CREATE INDEX IF NOT EXISTS idx_pedidos_usuario ON pedidos(usuario_id);
CREATE INDEX IF NOT EXISTS idx_pedidos_estado ON pedidos(estado);
CREATE INDEX IF NOT EXISTS idx_pedidos_fecha ON pedidos(creado_en DESC);
CREATE INDEX IF NOT EXISTS idx_pedidos_repartidor ON pedidos(repartidor_id);
CREATE INDEX IF NOT EXISTS idx_push_rol ON suscripciones_push(rol);
CREATE INDEX IF NOT EXISTS idx_push_repartidor ON suscripciones_push(repartidor_id);

-- =============================================================================
-- 9. DATOS INICIALES OFICIALES (SIN PEDIDOS FALSOS)
-- =============================================================================

-- 9.1 Usuarios de Inicio de Sesión (Solo las cuentas para ingresar al sistema)
-- Nota: El hash corresponde a la clave de acceso configurada ('admin123' para admin).
INSERT INTO usuarios (id, nombre, correo, contrasena_encriptada, rol, correo_verificado, activo) VALUES
('u_admin', 'Administrador Liz Donas', 'admin', '$2a$10$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewdBdXwtGtrmuilu', 'admin', true, true),
('u_vip_demo', 'Cliente VIP Oro', 'cliente@ejemplo.com', '$2a$10$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewdBdXwtGtrmuilu', 'cliente_vip', true, true),
('u_client_2', 'Carlos Pérez', 'carlos@gmail.com', '$2a$10$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewdBdXwtGtrmuilu', 'cliente_regular', true, true)
ON CONFLICT (id) DO UPDATE SET correo_verificado = EXCLUDED.correo_verificado;

-- 9.2 Catálogo Real de Productos de Liz Donas
INSERT INTO productos (id, nombre, categoria, precio, tipo_relleno, color_sabor, info_mayor, descripcion, imagen_url, activo) VALUES
-- Donas con Relleno Regular ($2.50 - Permiten elegir 1 Topping Clásico + 1 Topping Premium)
('dona_arequipe', 'Dona Rellena de Arequipe', 'donas', 2.50, 'regular', '#c97b32', 'Consultar combos al mayor', 'Generoso relleno de arequipe tradicional con masa esponjosa.', 'https://images.unsplash.com/photo-1551024709-8f23befc6f87?auto=format&fit=crop&w=600&q=80', true),
('dona_samba_fresa', 'Dona Rellena Samba Fresa', 'donas', 2.50, 'regular', '#f7739f', 'Consultar combos al mayor', 'Crema de chocolate fundido y toque dulce estilo samba fresa.', 'https://images.unsplash.com/photo-1527515637462-cff94eecc1ac?auto=format&fit=crop&w=600&q=80', true),
('dona_choco_blanco', 'Dona Chocolate Blanco', 'donas', 2.50, 'regular', '#fff7e2', 'Consultar combos al mayor', 'Suave crema artesanal de chocolate blanco aterciopelado.', 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&w=600&q=80', true),
('dona_choco_avellana', 'Dona Choco Avellana', 'donas', 2.50, 'regular', '#3d1e12', 'Consultar combos al mayor', 'Relleno de cacao intenso con toque de avellanas tostadas.', 'https://images.unsplash.com/photo-1612240498936-65f5101365d2?auto=format&fit=crop&w=600&q=80', true),

-- Donas con Relleno Premium ($2.50 - Permiten elegir 1 Topping Clásico)
('dona_pie_limon', 'Dona Pie de Limón', 'donas', 2.50, 'premium', '#f2e04b', 'Consultar combos al mayor', 'Crema cítrica dulce de limón artesanal con merengue suave.', 'https://images.unsplash.com/photo-1533134242443-d4fd215305ad?auto=format&fit=crop&w=600&q=80', true),
('dona_cocosette', 'Dona Rellena Cocosette', 'donas', 2.50, 'premium', '#f5ecdc', 'Consultar combos al mayor', 'Relleno de crema de coco y oblea crujiente con lluvia de coco.', 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=600&q=80', true),
('dona_turron', 'Dona Rellena de Turrón', 'donas', 2.50, 'premium', '#e6c089', 'Consultar combos al mayor', 'Delicada pasta de turrón almendrado con glaseado brillante.', 'https://images.unsplash.com/photo-1579372786545-d24232daf58c?auto=format&fit=crop&w=600&q=80', true),
('dona_choco_mani', 'Dona Rellena Choco Maní', 'donas', 2.50, 'premium', '#5a2e18', 'Consultar combos al mayor', 'Combinación poderosa de chocolate y mantequilla de maní.', 'https://images.unsplash.com/photo-1582293041079-7814c2f12063?auto=format&fit=crop&w=600&q=80', true),

-- Milhojas Artesanales
('milhoja_arequipe', 'Milhoja Tradicional de Arequipe', 'milhojas', 2.50, null, null, '$14 la bandeja al mayor', 'Hojaldre crujiente con generosas capas de arequipe de la casa.', 'https://images.unsplash.com/photo-1587314168485-3236d6710814?auto=format&fit=crop&w=600&q=80', true),
('milhoja_crema', 'Milhoja Crema Pastelera', 'milhojas', 2.50, null, null, '$14 la bandeja al mayor', 'Capas finas de hojaldre rellenas de crema pastelera artesanal.', 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=600&q=80', true),
('milhoja_nutella', 'Milhoja Nutella & Fresa', 'milhojas', 3.00, null, null, 'Consultar al mayor', 'Delicioso relleno de Nutella con láminas de fresas frescas.', 'https://images.unsplash.com/photo-1578985545062-69928b1d9587?auto=format&fit=crop&w=600&q=80', true),

-- Bebidas Frías
('bebida_malta', 'Malta Polar 250ml', 'bebidas', 1.50, null, null, 'Consultar por bulto', 'Bien fría y espumosa para acompañar tus donas.', 'https://images.unsplash.com/photo-1608270191854-f726715f5a89?auto=format&fit=crop&w=600&q=80', true),
('bebida_coca', 'Coca-Cola 355ml', 'bebidas', 1.20, null, null, 'Consultar por bulto', 'Refresco clásico bien frío en lata.', 'https://images.unsplash.com/photo-1622483767028-3f66f32aef97?auto=format&fit=crop&w=600&q=80', true),
('bebida_agua', 'Agua Mineral 500ml', 'bebidas', 1.00, null, null, 'Paquete de 24 unid.', 'Agua pura de manantial sin gas.', 'https://images.unsplash.com/photo-1548839140-29a749e1bc4e?auto=format&fit=crop&w=600&q=80', true),
('bebida_te', 'Té Frío Lipton 500ml', 'bebidas', 1.50, null, null, 'Consultar por paquete', 'Sabor a limón bien helado.', 'https://images.unsplash.com/photo-1556679343-c7306c1976bc?auto=format&fit=crop&w=600&q=80', true),

-- Yogurts Artesanales
('yogurt_fresa', 'Yogurt Artesanal de Fresa 250ml', 'yogurt', 2.00, null, null, '$1.75 a partir de 12 unid.', 'Yogurt cremoso natural con mermelada artesanal de fresa.', 'https://images.unsplash.com/photo-1488477181946-6428a0291777?auto=format&fit=crop&w=600&q=80', true),
('yogurt_melocoton', 'Yogurt Artesanal Melocotón 250ml', 'yogurt', 2.00, null, null, '$1.75 a partir de 12 unid.', 'Con trocitos de melocotón en almíbar dulce.', 'https://images.unsplash.com/photo-1571212515416-fef01fc43637?auto=format&fit=crop&w=600&q=80', true),
('yogurt_griego', 'Yogurt Griego Natural 250ml', 'yogurt', 2.50, null, null, '$2.00 a partir de 12 unid.', 'Ultra espeso, alto en proteína y sin azúcares añadidos.', 'https://images.unsplash.com/photo-1505252585461-04db1eb84625?auto=format&fit=crop&w=600&q=80', true),

-- Productos al Mayor (Oficial Liz Donas)
('mayor_donas', 'Donas: Docena (12)', 'mayor', 18.00, null, null, '18$ DIVISA / 24$ Bolívares', 'Caja surtida de 12 donas rellenas artesanales con glaseados y toppings variados. Precio: 18$ en Divisas (Efectivo) o 24$ en Bolívares.', 'https://images.unsplash.com/photo-1527515637462-cff94eecc1ac?auto=format&fit=crop&w=600&q=80', true),
('mayor_dulces', 'Dulces de Pastelería (20 Dulces)', 'mayor', 16.00, null, null, '16$, 20 Dulces', 'Bandeja surtida de 20 exquisitos dulces y bocadillos de pastelería artesanal variados.', 'https://images.unsplash.com/photo-1551024709-8f23befc6f87?auto=format&fit=crop&w=600&q=80', true),
('mayor_milhojas', 'Milhojas (24 Milhojas)', 'mayor', 14.00, null, null, '14$, 24 Milhojas', 'Caja de 24 mini milhojas crujientes con hojaldre artesanal y generoso arequipe de la casa.', 'https://images.unsplash.com/photo-1587314168485-3236d6710814?auto=format&fit=crop&w=600&q=80', true)
ON CONFLICT (id) DO UPDATE SET precio = EXCLUDED.precio, color_sabor = EXCLUDED.color_sabor, descripcion = EXCLUDED.descripcion, info_mayor = EXCLUDED.info_mayor;

-- 9.3 Lista Oficial de Toppings (Clásicos y Premium)
INSERT INTO toppings (nombre, tipo, disponible) VALUES
('Lluvia de Colores', 'clasicos', true),
('Lluvia de Chocolate', 'clasicos', true),
('Maní troceado', 'clasicos', true),
('Mini Dandys', 'clasicos', true),
('Gotas Blancas', 'clasicos', true),
('Gotas de Chocolate', 'clasicos', true),
('Oreo', 'premium', true),
('Pirulín', 'premium', true),
('Chip Say', 'premium', true),
('Gomitas', 'premium', true),
('Cricri', 'premium', true),
('Cocosette', 'premium', true),
('Galletas', 'premium', true)
ON CONFLICT (nombre) DO UPDATE SET tipo = EXCLUDED.tipo, disponible = EXCLUDED.disponible;

-- 9.4 Zonas, Avenidas y Sectores Oficiales de Delivery en Valencia y Gran Valencia
INSERT INTO zonas_delivery (sector, zona, tarifa_usd, activo) VALUES
-- Zona Centro ($1.50)
('Casco Central Valencia', 'centro', 1.50, true),
('Plaza Bolívar', 'centro', 1.50, true),
('Av. Bolívar Centro', 'centro', 1.50, true),
('Av. Cedeño', 'centro', 1.50, true),
('Av. Lara', 'centro', 1.50, true),
('Av. Constitución', 'centro', 1.50, true),
('Av. Díaz Moreno / Av. Montes de Oca', 'centro', 1.50, true),
('Santa Rosa (Parroquia / Plaza Santa Rosa)', 'centro', 1.50, true),
('Av. Las Ferias (Santa Rosa)', 'centro', 1.50, true),
('Av. Aranzazu', 'centro', 1.50, true),
('Av. Lisandro Alvarado', 'centro', 1.50, true),
('La Candelaria', 'centro', 1.50, true),
('La Pastora', 'centro', 1.50, true),
('San Blas', 'centro', 1.50, true),
('El Socorro / Catedral', 'centro', 1.50, true),
('Lomas del Este', 'centro', 1.50, true),
('San José', 'centro', 1.50, true),

-- Zona Media ($2.50)
('Av. Bolívar Norte', 'media', 2.50, true),
('Av. Andrés Eloy Blanco', 'media', 2.50, true),
('Av. Rojas Queipo', 'media', 2.50, true),
('Av. Paseo Cabriales', 'media', 2.50, true),
('Av. Michelena (Zona Industrial)', 'media', 2.50, true),
('Av. Henry Ford', 'media', 2.50, true),
('Av. Cuatricentenario', 'media', 2.50, true),
('El Viñedo', 'media', 2.50, true),
('Camoruco / Valles de Camoruco', 'media', 2.50, true),
('Agua Blanca / Santa Cecilia', 'media', 2.50, true),
('Los Colorados', 'media', 2.50, true),
('Los Mangos', 'media', 2.50, true),
('Las Acacias', 'media', 2.50, true),
('Los Sauces', 'media', 2.50, true),
('Kerdell', 'media', 2.50, true),
('Prebo I / II / III', 'media', 2.50, true),
('El Trigal Norte / Centro / Sur', 'media', 2.50, true),
('La Isabelica', 'media', 2.50, true),
('Parque Valencia / Santa Inés', 'media', 2.50, true),
('Bella Vista / Miguel Peña', 'media', 2.50, true),
('Regino Peña / La Michelena', 'media', 2.50, true),

-- Zona Lejana ($3.50)
('La Viña / Guaparo', 'lejana', 3.50, true),
('Guaparo', 'lejana', 3.50, true),
('El Parral / Sabana Larga', 'lejana', 3.50, true),
('La Trigaleña / El Bosque', 'lejana', 3.50, true),
('Las Chimeneas / Lomas del Country', 'lejana', 3.50, true),
('Mañongo / Sambil', 'lejana', 3.50, true),
('Naguanagua Centro / Av. Universidad', 'lejana', 3.50, true),
('Naguanagua (La Granja / El Rincón / Tazajal)', 'lejana', 3.50, true),
('Naguanagua (Las Quintas / Palma Real / Bárbula)', 'lejana', 3.50, true),
('San Diego (Av. Don Julio Centeno)', 'lejana', 3.50, true),
('San Diego (El Morro I y II / La Esmeralda)', 'lejana', 3.50, true),
('San Diego (Los Jarales / Monteserino / Paso Real)', 'lejana', 3.50, true),
('San Diego (Pueblo / Tulipanes / Valle Verde)', 'lejana', 3.50, true),
('Flor Amarillo / Rafael Urdaneta', 'lejana', 3.50, true),
('Buenaventura / El Recreo', 'lejana', 3.50, true),

-- Zona Periferia ($5.00)
('Tocuyito (Centro / Av. Bolívar de Tocuyito)', 'periferia', 5.00, true),
('Safari Carabobo / La Lagunita', 'periferia', 5.00, true),
('Los Guayos (Casco / Paraparal)', 'periferia', 5.00, true),
('Guacara (Centro / Ciudad Alianza)', 'periferia', 5.00, true),
('Yagua', 'periferia', 5.00, true),
('San Joaquín / Mariara', 'periferia', 5.00, true)
ON CONFLICT (sector) DO UPDATE SET zona = EXCLUDED.zona, tarifa_usd = EXCLUDED.tarifa_usd;

-- 9.5 Configuración General Inicial de la Tienda
INSERT INTO configuracion_tienda (clave, valor, descripcion) VALUES
('app_version', '2.5', 'Versión con Panel Admin independiente, PDF con logo y comprobante fotográfico'),
('store_open', 'true', 'Indica si la tienda está recibiendo pedidos hoy (true = Abierta, false = Cerrada)'),
('donas_unitarias_stock', '100', 'Cantidad global de donas unitarias horneadas disponibles para armar hoy'),
('admin_pin', '1234', 'PIN de seguridad de 4 dígitos para autorizar cambios sensibles o anulaciones'),
('bcv_rate_manual', '852.42', 'Tasa de cambio de respaldo o manual en Bs/$'),
('default_delivery_zone', 'centro', 'Zona de entrega seleccionada por defecto'),
('delivery_fee_centro', '1.50', 'Tarifa delivery Zona Centro en USD'),
('delivery_fee_media', '2.50', 'Tarifa delivery Zona Media en USD'),
('delivery_fee_lejana', '3.50', 'Tarifa delivery Zona Lejana en USD'),
('delivery_fee_periferia', '5.00', 'Tarifa delivery Zona Periferia en USD'),
('whatsapp_phone_primary', '584225824566', 'Número principal de WhatsApp que recibe los pedidos'),
('whatsapp_phone_vip', '584244107725', 'Número prioritario de WhatsApp para clientes VIP'),
('bcv_api_url', 'https://ve.dolarapi.com/v1/dolares/oficial', 'Dirección web de donde se consulta el dólar BCV automático'),
('brand_logo_path', '/logo-liz-donas.png', 'Ruta del logo oficial para encabezados y reportes PDF')
ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, descripcion = EXCLUDED.descripcion;
