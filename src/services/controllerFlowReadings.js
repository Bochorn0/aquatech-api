import { query } from '../config/postgres.config.js';
import { storeAssignedReadings } from './digitalMeters.js';

const MAX_RATE_MINUTES = 30;

function platformCodes(rules) {
  if (!rules || !Array.isArray(rules.flows)) return [];
  return [...new Set(
    rules.flows
      .filter((flow) => flow?.origin === 'platform' && flow.device_code)
      .map((flow) => String(flow.device_code).trim())
      .filter(Boolean)
  )];
}

async function metersFromDatabase(codes) {
  const found = new Map();
  if (!codes.length) return found;
  const result = await query(
    `SELECT device_code, liters_forward, raw_forward, online
     FROM digital_meters
     WHERE device_code = ANY($1::text[])`,
    [codes]
  );
  for (const row of result.rows || []) {
    const stored = row.liters_forward == null ? null : Number(row.liters_forward);
    const raw = row.raw_forward == null ? null : Number(row.raw_forward);
    const platform = Number.isFinite(raw) ? raw : (Number.isFinite(stored) ? stored / 1000 : null);
    const liters = Number.isFinite(platform) ? platform * 1000 : null;
    found.set(row.device_code, {
      liters: Number.isFinite(liters) ? liters : null,
      online: typeof row.online === 'boolean' ? row.online : null,
    });
  }
  return found;
}

async function ratesFromDatabase(codes) {
  const rates = new Map();
  if (!codes.length) return rates;
  const result = await query(
    `SELECT device_code, liters_forward, observed_at
     FROM (
       SELECT device_code, liters_forward, observed_at,
              ROW_NUMBER() OVER (PARTITION BY device_code ORDER BY observed_at DESC) AS n
       FROM digital_meter_readings
       WHERE device_code = ANY($1::text[])
     ) recent
     WHERE n <= 2`,
    [codes]
  );
  const grouped = new Map();
  for (const row of result.rows || []) {
    const list = grouped.get(row.device_code) || [];
    list.push(row);
    grouped.set(row.device_code, list);
  }
  for (const [code, list] of grouped) {
    if (list.length < 2) continue;
    const [newer, older] = list;
    const litersNow = Number(newer.liters_forward);
    const litersThen = Number(older.liters_forward);
    const atNow = new Date(newer.observed_at).getTime();
    const atThen = new Date(older.observed_at).getTime();
    if (!Number.isFinite(litersNow) || !Number.isFinite(litersThen) || !(atNow > atThen)) continue;
    const minutes = (atNow - atThen) / 60000;
    if (minutes < 0.15 || minutes > MAX_RATE_MINUTES) continue;
    const lpm = Math.max(0, (litersNow - litersThen) / minutes);
    rates.set(code, Math.round(lpm * 10) / 10);
  }
  return rates;
}

/**
 * Rechazo, producción y purificada a tienda no tienen pulso en la placa.
 * El controlador recibe los litros, el caudal y el estado en línea guardados en la base.
 * Nada de esto se escribe dentro de rules.
 */
export async function decorateRulesForDevice(rules) {
  const codes = platformCodes(rules);
  if (!codes.length) return rules;

  let stored = new Map();
  let rates = new Map();
  try {
    await storeAssignedReadings(codes);
    stored = await metersFromDatabase(codes);
    rates = await ratesFromDatabase(codes);
  } catch (error) {
    console.error('[controllerFlowReadings] base no disponible', error.message);
    return rules;
  }

  const flows = rules.flows.map((flow) => {
    if (flow?.origin !== 'platform' || !flow.device_code) return flow;
    const row = stored.get(String(flow.device_code));
    if (!row) return flow;
    const extra = { lpm: rates.get(String(flow.device_code)) || 0, ok: rates.has(String(flow.device_code)) };
    if (Number.isFinite(row.liters)) extra.liters = Math.round(row.liters * 10) / 10;
    if (row.online != null) extra.online = row.online;
    return { ...flow, ...extra };
  });

  return { ...rules, flows };
}
