import { defineConfig } from 'vite';
import { resolve } from 'path';
import { authApiMiddleware } from './server/auth.js';

// Configuración oficial de Vite con middleware de autenticación (OTP, Cooldown 15 días, Eliminación)
export default defineConfig({
  plugins: [
    {
      name: 'liz-donas-auth-otp-api',
      configureServer(server) {
        server.middlewares.use(authApiMiddleware());
      },
      configurePreviewServer(server) {
        server.middlewares.use(authApiMiddleware());
      }
    }
  ],
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        admin: resolve(import.meta.dirname, 'admin.html'),
        delivery: resolve(import.meta.dirname, 'delivery.html'),
      },
    },
  },
});
