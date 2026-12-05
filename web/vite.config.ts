/**
 * Налаштування Vite для вебзастосунку.
 *
 * Запити до /api проксуються в Eclipse Ditto. Так браузер звертається лише до власного
 * сервера (немає проблеми CORS), а логін і пароль Ditto не потрапляють у код сторінки:
 * заголовок Authorization додає проксі.
 */
import { defineConfig } from 'vite';

const DITTO_URL = process.env['DITTO_URL'] ?? 'http://localhost:8080';
const DITTO_AUTH = 'Basic ' + Buffer.from('ditto:ditto').toString('base64');

export default defineConfig({
  server: {
    proxy: {
      '/api': {
        target: DITTO_URL,
        changeOrigin: true,
        headers: { Authorization: DITTO_AUTH },
        // Якщо Ditto обірвав потік SSE, обриваємо і з’єднання з браузером,
        // інакше браузер не дізнається про обрив і не перепідключиться
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes, _req, res) => {
            proxyRes.on('close', () => res.destroy());
          });
        },
      },
    },
  },
});
