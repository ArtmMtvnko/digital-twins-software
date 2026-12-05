/**
 * HTTP API історії телеметрії для дашборду 3D-сцени.
 * Браузер не може підключитися до PostgreSQL напряму, тому дані з TimescaleDB віддає цей сервіс.
 *
 * GET /history?sensors=outlet.pressure,inlet.pressure&minutes=60
 *   → { bucketSeconds, series: { "outlet.pressure": [[timeMs, value], …], … } }
 *
 * Щоб графік за 24 год не містив сотні тисяч точок, значення усереднюються по інтервалах
 * (time_bucket з TimescaleDB): інтервал підбирається так, щоб точок було не більше maxPoints.
 */
import { createServer, type ServerResponse } from 'node:http';
import pg from 'pg';
import { config } from '../config.ts';

/** Дозволені датчики: лише числові сигнали, які є в таблиці telemetry */
const SENSORS = new Set([
  'inlet.pressure', 'outlet.pressure', 'outlet.flow',
  'pump1.vibration', 'pump1.speed', 'pump1.power', 'pump1.bearing_temperature',
  'pump2.vibration', 'pump2.speed', 'pump2.power', 'pump2.bearing_temperature',
]);
const MAX_MINUTES = 7 * 24 * 60;

const QUERY = `
  SELECT sensor_id,
         extract(epoch FROM time_bucket(make_interval(secs => $1), time)) * 1000 AS bucket,
         avg(value_number) AS value
  FROM telemetry
  WHERE sensor_id = ANY($2)
    AND time > now() - make_interval(mins => $3)
    AND value_number IS NOT NULL
  GROUP BY sensor_id, bucket
  ORDER BY bucket`;

type Point = [timeMs: number, value: number];

const pool = new pg.Pool({ connectionString: config.database.url });
pool.on('error', (error) => console.error(`TimescaleDB: з’єднання втрачено (${error.message})`));

async function history(sensors: string[], minutes: number): Promise<{ bucketSeconds: number; series: Record<string, Point[]> }> {
  const bucketSeconds = Math.max(1, Math.ceil((minutes * 60) / config.historyApi.maxPoints));
  const result = await pool.query<{ sensor_id: string; bucket: string; value: number }>(QUERY, [
    bucketSeconds, sensors, minutes,
  ]);

  const series: Record<string, Point[]> = Object.fromEntries(sensors.map((id) => [id, []]));
  for (const row of result.rows) series[row.sensor_id]?.push([Number(row.bucket), row.value]);
  return { bucketSeconds, series };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (req.method !== 'GET' || url.pathname !== '/history') return send(res, 404, { error: 'Not found' });

  const sensors = (url.searchParams.get('sensors') ?? '').split(',').filter((id) => SENSORS.has(id));
  const minutes = Number(url.searchParams.get('minutes') ?? 60);
  if (sensors.length === 0 || !(minutes > 0 && minutes <= MAX_MINUTES)) {
    return send(res, 400, { error: `Вкажіть sensors (${[...SENSORS].join(', ')}) і minutes (1…${MAX_MINUTES})` });
  }

  try {
    const started = performance.now();
    const body = await history(sensors, minutes);
    const points = Object.values(body.series).reduce((sum, list) => sum + list.length, 0);
    console.log(`GET /history ${sensors.join(',')} за ${minutes} хв → ${points} точок, ${(performance.now() - started).toFixed(0)} мс`);
    send(res, 200, body);
  } catch (error) {
    console.error(`Помилка запиту до TimescaleDB: ${(error as Error).message}`);
    send(res, 503, { error: 'Сховище історії недоступне' });
  }
});

server.listen(config.historyApi.port, () => {
  console.log(`API історії: http://localhost:${config.historyApi.port}/history (база ${config.database.url.replace(/:[^:@/]+@/, ':***@')})`);
});
