# 🍩 Liz Donas — Plataforma Web SPA

Plataforma web de comercio electrónico y repostería artesanal para **Liz Donas**, con experiencia 3D interactiva, personalizador de donas, cálculo de entrega en Valencia y confirmación de pedidos 100% por WhatsApp.

---

## ✨ Características Principales

- **🍩 Motor 3D Procedural (Three.js r160)**:
  - Dona principal en el Hero con interacción táctil/ratón en 360°, satélites en órbita y cambio de sabores en vivo.
  - Tarjetas de producto tipo tornamesa con aceleración al pasar el cursor.
  - Sección interactiva **Anatomía de la Dona** con apertura por capas sincronizada con el scroll.
  - Motor de respaldo SVG dinámico para dispositivos sin aceleración WebGL.
- **🪄 Personalizador con Reglas de Negocio**:
  - *Rellenos Regulares ($2.50)*: Requieren obligatoriamente 1 Topping Clásico + 1 Topping Premium.
  - *Rellenos Premium ($2.50)*: Requieren 1 Topping Clásico (bloquea toppings premium).
  - Animación de caída (*drop*) de toppings sobre la dona 3D en tiempo real.
- **💵 Precios Duales y Tasa Oficial BCV**:
  - Consulta en vivo a la API oficial de divisas (`dolarapi.com/v1/dolares/oficial`).
  - Precios duales en USD y Bolívares (Bs.) en todo el catálogo y carrito.
- **🛵 Delivery para Valencia, Edo. Carabobo**:
  - Tarifario dinámico segmentado por anillos concéntricos: Centro ($1.50), Media ($2.50), Lejana ($3.50) y Periferia ($5.00).
  - Buscador predictivo de sectores populares.
- **🛒 Métodos de Pago y Checkout WhatsApp**:
  - Pago Móvil / Transferencia (copiado rápido de datos y adjunto de referencia).
  - Efectivo en USD con calculadora de vuelto en tiempo real.
  - Generación de mensaje estructurado automático hacia WhatsApp con todos los detalles del pedido.
- **👥 Roles y Administración**:
  - Clientes regulares, Clientes VIP (línea de atención prioritaria) y Administrador para control manual de tasa e histórico de pedidos.

---

## 🚀 Ejecución Local

### Opción 1: Servidor de Desarrollo con Vite
```bash
# 1. Instalar dependencias del servidor
npm install

# 2. Iniciar servidor local
npm run dev
```
La aplicación estará disponible en `http://localhost:3000`.

### Opción 2: Ejecución Directa (Sin Node.js)
Puedes abrir directamente el archivo `index.html` en cualquier navegador web moderno.

---

## 🗄️ Base de Datos (Opcional - Migración PostgreSQL)

El proyecto incluye el script unificado `database_setup.sql` para desplegar el esquema relacional en PostgreSQL (`usuarios`, `productos`, `pedidos`, `items_pedido` y `app_config`).

```bash
psql -U postgres -f database_setup.sql
```
