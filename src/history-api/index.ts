/**
 * HTTP API історії телеметрії для дашборду 3D-сцени.
 * Браузер не може підключитися до PostgreSQL напряму, тому дані з TimescaleDB віддає цей сервіс.
 *
 * GET /history?sensors=outlet.pressure,inlet.pressure&minutes=60
 *   → { bucketSeconds, series: { "outlet.pressure": [[timeMs, value], …], … } }
 *
 * Щоб графік за 24 год не містив сотні тисяч точок, значення усереднюються по інтервалах
 * (time_bucket з TimescaleDB): інтервал підбирається так, щоб точок було не більше maxPoints.
 *
 * GET /forecast?pump=pump1|pump2 (без pump — насос, що працював найдовше за вікно)
 *   → прогноз вібрації й час до аварійного порогу (КП 6, див. forecast.ts)
 *
 * GET /anomalies?minutes=60
 *   → { intervals: [{ start, end, reason }] } — проміжки, коли ML-модель фіксувала аномалію (КП 6);
 *     end = null — аномалія триває
 */
import { createServer, type ServerResponse } from 'node:http';
import pg from 'pg';
import { config } from '../config.ts';
import { FORECAST, forecastVibration, type Sample } from './forecast.ts';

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

/** Вібрація й оберти обох насосів за останні fitMinutes, по 10 с; час — хвилини відносно «зараз» */
const FORECAST_QUERY = `
  SELECT sensor_id,
         extract(epoch FROM time_bucket('10 seconds', time) + interval '5 seconds' - now()) / 60 AS minute,
         avg(value_number) AS value
  FROM telemetry
  WHERE sensor_id IN ('pump1.vibration', 'pump1.speed', 'pump2.vibration', 'pump2.speed')
    AND time > now() - make_interval(mins => $1)
    AND value_number IS NOT NULL
  GROUP BY sensor_id, minute`;

async function forecast(requested: string | null): Promise<unknown> {
  const result = await pool.query<{ sensor_id: string; minute: number; value: number }>(FORECAST_QUERY, [
    FORECAST.fitMinutes,
  ]);

  const samples = (pump: string): Sample[] => {
    const speed = new Map<number, number>();
    for (const row of result.rows) if (row.sensor_id === `${pump}.speed`) speed.set(row.minute, row.value);
    return result.rows
      .filter((row) => row.sensor_id === `${pump}.vibration` && speed.has(row.minute))
      .map((row) => ({ minute: Number(row.minute), vibration: row.value, speed: speed.get(row.minute)! }));
  };
  const running = (pump: string) => samples(pump).filter((sample) => sample.speed > 0).length;
  const pump = requested ?? (running('pump2') > running('pump1') ? 'pump2' : 'pump1');

  const prediction = forecastVibration(samples(pump));
  // Чи працює насос зараз: якщо ні (наприклад, після аварії працює резервний), знос не зростає,
  // і час до порогу означає хвилини його подальшої роботи, а не календарний час
  const last = samples(pump).sort((a, b) => b.minute - a.minute)[0];
  const runningNow = last !== undefined && last.speed > 0 && last.minute > -1;
  return prediction
    ? { pump, runningNow, fitMinutes: FORECAST.fitMinutes, criticalVibration: FORECAST.criticalVibration, ...prediction }
    : { pump, forecast: null, reason: `замало даних: насос має працювати хоча б ${FORECAST.minPoints * 10 / 60} хв з останніх ${FORECAST.fitMinutes}` };
}

/** Зміни події «аномалія» за період + останній стан перед ним (щоб знати, чи аномалія вже тривала) */
const ANOMALY_QUERY = `
  (SELECT time, path, value FROM twin_state_changes
    WHERE path = 'analytics.anomaly' AND time <= now() - make_interval(mins => $1)
    ORDER BY time DESC LIMIT 1)
  UNION ALL
  (SELECT time, path, value FROM twin_state_changes
    WHERE path IN ('analytics.anomaly', 'analytics.anomalyReason') AND time > now() - make_interval(mins => $1))
  ORDER BY time`;

interface AnomalyInterval {
  start: number;
  end: number | null;
  reason: string | null;
}

async function anomalies(minutes: number): Promise<{ intervals: AnomalyInterval[] }> {
  const result = await pool.query<{ time: Date; path: string; value: unknown }>(ANOMALY_QUERY, [minutes]);
  const periodStart = Date.now() - minutes * 60_000;
  const intervals: AnomalyInterval[] = [];
  let current: AnomalyInterval | null = null;

  for (const row of result.rows) {
    const time = Math.max(row.time.getTime(), periodStart);
    if (row.path === 'analytics.anomalyReason') {
      // Пояснення — перше непорожнє за час аномалії
      if (current && current.reason === null && typeof row.value === 'string') current.reason = row.value;
    } else if (row.value === true && !current) {
      current = { start: time, end: null, reason: null };
      intervals.push(current);
    } else if (row.value === false && current) {
      current.end = time;
      current = null;
    }
  }
  return { intervals };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/forecast') {
    const pump = url.searchParams.get('pump');
    if (pump !== null && pump !== 'pump1' && pump !== 'pump2') return send(res, 400, { error: 'pump: pump1 або pump2' });
    try {
      send(res, 200, await forecast(pump));
    } catch (error) {
      console.error(`Помилка прогнозу: ${(error as Error).message}`);
      send(res, 503, { error: 'Сховище історії недоступне' });
    }
    return;
  }
  if (req.method === 'GET' && url.pathname === '/anomalies') {
    const minutes = Number(url.searchParams.get('minutes') ?? 60);
    if (!(minutes > 0 && minutes <= MAX_MINUTES)) return send(res, 400, { error: `minutes: 1…${MAX_MINUTES}` });
    try {
      send(res, 200, await anomalies(minutes));
    } catch (error) {
      console.error(`Помилка запиту аномалій: ${(error as Error).message}`);
      send(res, 503, { error: 'Сховище історії недоступне' });
    }
    return;
  }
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
