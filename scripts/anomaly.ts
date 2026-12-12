/**
 * Ручний запуск аномалії в емуляторі (для демонстрації реакції двійника і 3D-сцени).
 *
 * Запуск: pnpm anomaly <id>
 *   fault     — аварія робочого насоса
 *   dryrun    — сухий хід (зник тиск на вході)
 *   leak      — витік у мережі кварталу
 *   vibration — підвищена вібрація насоса, що зараз працює (попередження)
 *   bearing   — критична вібрація насоса, що зараз працює (аварія)
 *   spikes    — стрибки показів датчика тиску на виході
 *   drift     — дрейф датчика тиску на виході
 *   stuck     — зависання витратоміра
 *   stop      — завершити поточну аномалію
 * Тривалість — у симульованих годинах (1 год ≈ 1 хв реального часу).
 */
import { connect } from 'mqtt';
import { config } from '../src/config.ts';
import { SIM_ANOMALY_TOPIC } from '../src/shared/telemetry.ts';

const id = process.argv[2];
if (!id) {
  console.log('Вкажіть аномалію: pnpm anomaly fault|dryrun|leak|vibration|bearing|spikes|drift|stuck|stop');
  process.exit(1);
}

const client = connect(config.mqtt.url, { clientId: `${config.mqtt.stationId}-anomaly` });
await new Promise<void>((resolve) => client.on('connect', () => resolve()));
await client.publishAsync(SIM_ANOMALY_TOPIC, id, { qos: 1 });
console.log(`Надіслано команду «${id}» → ${SIM_ANOMALY_TOPIC}`);
await client.endAsync();
