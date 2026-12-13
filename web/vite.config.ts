/**
 * Налаштування Vite для вебзастосунку.
 *
 * Запити до /history, /forecast, /anomalies проксуються в API історії (pnpm dev:api), до /api — в Eclipse Ditto. Так браузер звертається лише до власного
 * сервера (немає проблеми CORS), а логін і пароль Ditto не потрапляють у код сторінки:
 * заголовок Authorization додає проксі.
 */
import { defineConfig } from 'vite';

const DITTO_URL = process.env['DITTO_URL'] ?? 'http://localhost:8080';
const HISTORY_API_URL = process.env['HISTORY_API_URL'] ?? 'http://localhost:3001';
const DITTO_AUTH = 'Basic ' + Buffer.from('ditto:ditto').toString('base64');

export default defineConfig({
  server: {
    proxy: {
      '/history': HISTORY_API_URL,
      '/forecast': HISTORY_API_URL,
      '/anomalies': HISTORY_API_URL,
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
