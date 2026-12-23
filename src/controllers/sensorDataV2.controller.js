// src/controllers/sensorDataV2.controller.js
// Controller for v2.0 API endpoints using PostgreSQL sensores table

import SensoresModel from '../models/postgres/sensores.model.js';
import SensorLatestModel from '../models/postgres/sensorLatest.model.js';
import { query } from '../config/postgres.config.js';
import ClientModel from '../models/postgres/client.model.js';

/** Sonora (no DST). Used for historico day boundaries (matches chart labels). */
const APP_TZ = 'America/Hermosillo';

const CLASSIC_TIWATER_CODES = new Set([
  'level_purificada', 'electronivel_purificada', 'level_recuperada', 'electronivel_recuperada',
  'level_cruda', 'electronivel_cruda', 'nivel_purificada_absoluto', 'nivel_cruda_absoluto',
  'eficiencia', 'tds_out', 'vida', 'corriente_ch1', 'flowrate_speed_1', 'flowrate_speed_2',
  'flowrate_recuperacion', 'presion_co2',
]);

const HYDRAULIC_CODES = new Set([
  'pressure_in', 'pressure_out', 'caudal_cruda', 'caudal_cruda_lmin', 'acumulado_cruda',
]);

/** Sensores que solo reporta el equipo de osmosis con presiones y relevadores. */
const TODO_EN_UNO_CODES = new Set([
  'presion_2', 'presion_3', 'presion_4', 'presion_5',
  'pressure_2', 'pressure_3', 'pressure_4', 'pressure_5',
  'relay_1', 'relay_2', 'relay_3',
  'relay_1_s', 'relay_2_s', 'relay_3_s',
  'relay_1_on', 'relay_2_on', 'relay_3_on',
  'relay_1_off', 'relay_2_off', 'relay_3_off',
  'flujo_entrada', 'flujo_purificada',
  'acumulado_produccion', 'acumulado_rechazo',
]);

function normalizeReportedType(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, '_');
}

/** TIWater clásico conserva su tipo. El equipo de presiones, flujos y relevadores es todo_en_uno. */
function resolveReportedProductType(osmosis, matchingProduct, puntoType) {
  const punto = normalizeReportedType(puntoType);
  if (punto === 'todo_en_uno') return 'todo_en_uno';
  const codes = new Set((osmosis?.status || []).map((sensor) => String(sensor?.code || '').toLowerCase()));
  if ([...codes].some((code) => TODO_EN_UNO_CODES.has(code))) return 'todo_en_uno';
  const linked = String(matchingProduct?.product_type || osmosis?.product_type || '').trim();
  if (normalizeReportedType(linked) === 'todo_en_uno') return 'todo_en_uno';
  if (linked === 'Osmosis' || linked === 'TIWater') return linked;
  const resourceType = String(osmosis?.resourceType || '').toLowerCase();
  if (resourceType !== 'tiwater') return linked || 'Osmosis';
  const classic = [...codes].some((code) => CLASSIC_TIWATER_CODES.has(code));
  const hydraulic = [...codes].some((code) => HYDRAULIC_CODES.has(code));
  if (hydraulic && !classic) return 'todo_en_uno';
  return 'TIWater';
}

function isValidYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function todayYmdHermosillo() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value;
  const mo = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  return `${y}-${mo}-${d}`;
}

/** Placeholder TIWater readings when a punto venta has no sensor data yet (matches dev mock defaults). */
function buildDefaultTiwaterOsmosisSystem() {
  const entries = [
    { code: 'flowrate_speed_1', label: 'Flujo Producción', value: 0.4, type: 'flujo_produccion' },
    { code: 'flowrate_speed_2', label: 'Flujo Rechazo', value: 0.2, type: 'flujo_rechazo' },
    { code: 'flowrate_recuperacion', label: 'Flujo Recuperación', value: 2.5, type: 'flujo_recuperacion' },
    { code: 'electronivel_purificada', label: 'Nivel Purificada', value: 50, type: 'electronivel_purificada' },
    { code: 'electronivel_cruda', label: 'Nivel Cruda', value: 60, type: 'electronivel_cruda' },
    { code: 'electronivel_recuperada', label: 'Nivel Recuperada', value: 0, type: 'electronivel_recuperada' },
    { code: 'caudal_cruda', label: 'Caudal Cruda', value: 2.0, type: 'caudal_cruda' },
    { code: 'caudal_cruda_lmin', label: 'Caudal Cruda (L/min)', value: 24, type: 'caudal_cruda_lmin' },
    { code: 'corriente_ch1', label: 'Corriente Canal 1', value: 2.6, type: 'corriente_ch1' },
    { code: 'corriente_ch2', label: 'Corriente Canal 2', value: 2.9, type: 'corriente_ch2' },
    { code: 'corriente_ch3', label: 'Corriente Canal 3', value: 1.1, type: 'corriente_ch3' },
    { code: 'corriente_ch4', label: 'Corriente Canal 4', value: 2.3, type: 'corriente_ch4' },
    { code: 'presion_co2', label: 'Presión CO2', value: 300, type: 'presion_co2' },
    { code: 'eficiencia', label: 'Eficiencia', value: 51, type: 'eficiencia' },
    { code: 'vida', label: 'Vida del Sistema', value: 80, type: 'vida' },
  ];
  const status = entries.map(({ code, label, value, type }) => ({
    code,
    label,
    value,
    unit: getUnitForSensor(code) || getUnitForSensor(type) || '',
    timestamp: null,
  }));
  return {
    resourceId: 'tiwater-system',
    resourceType: 'tiwater',
    status,
    online: false,
    lastUpdate: null,
    isDefault: true,
  };
}

/** Default tiwater sensor payload for GET /sensors/tiwater when no readings exist. */
function buildDefaultTiwaterSensorData(codigoTienda) {
  const system = buildDefaultTiwaterOsmosisSystem();
  const byCode = Object.fromEntries((system.status || []).map((s) => [s.code, s.value]));
  return {
    codigoTienda: (codigoTienda || '').toString().trim().toUpperCase(),
    timestamp: null,
    online: false,
    isDefault: true,
    caudales: {
      purificada: byCode.flowrate_speed_1 ?? null,
      recuperacion: byCode.flowrate_recuperacion ?? null,
      rechazo: byCode.flowrate_speed_2 ?? null,
      cruda: byCode.caudal_cruda ?? null,
      cruda_lmin: byCode.caudal_cruda_lmin ?? null,
    },
    niveles: {
      purificada_absoluto: null,
      purificada_porcentaje: byCode.electronivel_purificada ?? null,
      cruda_absoluto: null,
      cruda_porcentaje: byCode.electronivel_cruda ?? null,
    },
    acumulados: { cruda: 2000 },
    presiones: { co2: byCode.presion_co2 ?? null },
    sistema: {
      eficiencia: byCode.eficiencia ?? null,
      vida: byCode.vida ?? null,
    },
    corrientes: {
      ch1: byCode.corriente_ch1 ?? null,
      ch2: byCode.corriente_ch2 ?? null,
      ch3: byCode.corriente_ch3 ?? null,
      ch4: byCode.corriente_ch4 ?? null,
      total: null,
    },
    raw: {
      'Flujo Producción': byCode.flowrate_speed_1,
      'Flujo Rechazo': byCode.flowrate_speed_2,
      'Flujo Recuperación': byCode.flowrate_recuperacion,
      'Nivel Purificada': byCode.electronivel_purificada,
      'Nivel Cruda (%)': byCode.electronivel_cruda,
      'Nivel Recuperada': byCode.electronivel_recuperada,
      'Caudal Cruda': byCode.caudal_cruda,
      'Caudal Cruda (L/min)': byCode.caudal_cruda_lmin,
      'PRESION CO2': byCode.presion_co2,
      ch1: byCode.corriente_ch1,
      ch2: byCode.corriente_ch2,
      ch3: byCode.corriente_ch3,
      ch4: byCode.corriente_ch4,
      Eficiencia: byCode.eficiencia,
      Vida: byCode.vida,
    },
  };
}

/** Local calendar day in Hermosillo → UTC [start inclusive, end exclusive). */
function hermosilloDayBoundsUtc(dateStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const startUtc = new Date(Date.UTC(y, mo - 1, d, 7, 0, 0, 0));
  const endUtc = new Date(startUtc);
  endUtc.setUTCDate(endUtc.getUTCDate() + 1);
  return { startUtc, endUtc };
}

function addDaysYmd(dateStr, deltaDays) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Genera el histórico diario de un producto tipo Nivel basándose en registros acumulados
 * Agrupa por día y toma el último valor registrado de cada día
 * 
 * @param {string} codigoTienda - Código de la tienda
 * @param {string} resourceId - ID del recurso (producto)
 * @param {string} sensorName - Nombre del sensor (default: 'liquid_level_percent')
 * @param {number} daysBack - Número de días hacia atrás desde hoy (default: 30)
 * @param {string} resourceType - Tipo de recurso: 'nivel' o 'tiwater' (default: 'nivel')
 * @param {{ endDayYmd?: string }} [opts] - Si `endDayYmd` (YYYY-MM-DD), ancla el rango al calendario Hermosillo en lugar del último mensaje
 * @returns {Promise<Object|null>} Objeto con el histórico diario o null si hay error
 */
export async function generateNivelHistoricoDiarioV2(codigoTienda, resourceId, sensorName = 'liquid_level_percent', daysBack = 30, resourceType = 'nivel', opts = {}) {
  try {
    const isTiwater = resourceType === 'tiwater' || resourceId === 'tiwater-system';
    const rid = isTiwater ? ((resourceId || 'tiwater-system').toString().trim() || 'tiwater-system') : null;
    const codigoNorm = (codigoTienda || '').toString().trim().toUpperCase();

    const baseWhere = isTiwater
      ? `m.codigotienda = $1
         AND m.resourcetype = 'tiwater'
         AND (m.resourceid IS NULL OR m.resourceid = $2)
         AND s.name = $3`
      : `m.codigotienda = $1
         AND m.resourcetype = 'nivel'
         AND m.resourceid = $2
         AND s.name = $3`;
    const baseParams = isTiwater ? [codigoNorm, rid, sensorName] : [codigoNorm, resourceId, sensorName];

    const metaQuery = `
      SELECT
        MAX(m.createdat) AS max_created,
        MAX(CASE
          WHEN m.timestamp >= TIMESTAMP '2000-01-01' AND m.timestamp < TIMESTAMP '3001-01-01'
          THEN m.timestamp
          ELSE NULL
        END) AS max_timestamp
      FROM sensores s
      INNER JOIN sensores_message m ON s.sensores_message_id = m.id
      WHERE ${baseWhere}
    `;
    const meta = await query(metaQuery, baseParams);
    const row = meta.rows?.[0];
    const maxCreated = row?.max_created ? new Date(row.max_created) : null;
    const maxTimestamp = row?.max_timestamp ? new Date(row.max_timestamp) : null;
    if (!maxCreated && !maxTimestamp) {
      console.log(`[generateNivelHistoricoDiarioV2] No hay registros disponibles para ${codigoTienda}/${resourceId}/${sensorName}`);
      return null;
    }

    const useTimestamp = maxTimestamp && maxTimestamp.getFullYear() >= 2000 && maxTimestamp.getFullYear() <= 3000;
    const dateField = useTimestamp ? 'm.timestamp' : 'm.createdat';
    const maxDate = useTimestamp ? maxTimestamp : maxCreated;

    const anchorYmd = opts.endDayYmd && isValidYmd(opts.endDayYmd) ? opts.endDayYmd : null;
    let startDate;
    let endDate;
    let rangeEndOp = '<=';

    if (anchorYmd) {
      const startYmd = addDaysYmd(anchorYmd, -daysBack);
      startDate = hermosilloDayBoundsUtc(startYmd).startUtc;
      endDate = hermosilloDayBoundsUtc(anchorYmd).endUtc;
      rangeEndOp = '<';
    } else {
      endDate = new Date(maxDate || new Date());
      endDate.setHours(23, 59, 59, 999);
      startDate = new Date(endDate);
      startDate.setDate(startDate.getDate() - daysBack);
      startDate.setHours(0, 0, 0, 0);
      if (maxDate) {
        endDate.setTime(maxDate.getTime());
        endDate.setHours(23, 59, 59, 999);
        startDate.setTime(endDate.getTime());
        startDate.setDate(startDate.getDate() - daysBack);
        startDate.setHours(0, 0, 0, 0);
      }
    }

    const timestampFilter = useTimestamp
      ? "AND m.timestamp >= TIMESTAMP '2000-01-01' AND m.timestamp < TIMESTAMP '3001-01-01'"
      : '';
    const historicoQuery = `
      WITH filtered AS (
        SELECT
          DATE_TRUNC('day', ${dateField}) AS dia,
          s.value,
          ${dateField} AS fecha,
          ROW_NUMBER() OVER (PARTITION BY DATE_TRUNC('day', ${dateField}) ORDER BY ${dateField} DESC) AS rn,
          COUNT(*) OVER (PARTITION BY DATE_TRUNC('day', ${dateField})) AS total_logs
        FROM sensores s
        INNER JOIN sensores_message m ON s.sensores_message_id = m.id
        WHERE ${baseWhere}
          AND ${dateField} >= $4
          AND ${dateField} ${rangeEndOp} $5
          ${timestampFilter}
      )
      SELECT dia, value AS liquid_level_percent_promedio, total_logs
      FROM filtered
      WHERE rn = 1
      ORDER BY dia ASC
    `;
    const queryParams = [...baseParams, startDate, endDate];

    const historicoResult = await query(historicoQuery, queryParams);

    const daysWithData = historicoResult.rows.map(row => ({
      fecha: new Date(row.dia).toISOString().split('T')[0], // Formato YYYY-MM-DD
      total_logs: parseInt(row.total_logs) || 0,
      estadisticas: {
        liquid_level_percent_promedio: parseFloat(row.liquid_level_percent_promedio) || 0
      }
    }));

    const totalLogs = daysWithData.reduce((sum, d) => sum + d.total_logs, 0);

    console.log(`[generateNivelHistoricoDiarioV2] Histórico diario generado: ${daysWithData.length} días, ${totalLogs} registros totales`);

    const startDateStr = anchorYmd ? addDaysYmd(anchorYmd, -daysBack) : startDate.toISOString().split('T')[0];
    const endDateStr = anchorYmd ? anchorYmd : endDate.toISOString().split('T')[0];

    return {
      product: `Nivel ${resourceId}`,
      start_date: startDateStr,
      end_date: endDateStr,
      total_logs: totalLogs,
      days_with_data: daysWithData
    };

  } catch (error) {
    console.error(`[generateNivelHistoricoDiarioV2] Error generando histórico diario para ${codigoTienda}/${resourceId}:`, error);
    return null;
  }
}

/**
 * Genera el histórico de un producto tipo Nivel basándose en registros acumulados del día actual
 * Agrupa por hora y toma el último valor registrado de cada hora
 * 
 * @param {string} codigoTienda - Código de la tienda
 * @param {string} resourceId - ID del recurso (producto)
 * @param {string} sensorName - Nombre del sensor (default: 'liquid_level_percent')
 * @param {Date} date - Fecha para generar el histórico (default: hoy)
 * @param {string} resourceType - Tipo de recurso: 'nivel' o 'tiwater' (default: 'nivel')
 * @param {{ dayStartUtc?: Date, dayEndUtc?: Date, dateYmd?: string }} [opts] - Si `dayStartUtc`/`dayEndUtc` (fin exclusivo), filtra solo ese día calendario (p. ej. Hermosillo)
 * @returns {Promise<Object|null>} Objeto con el histórico o null si hay error
 */
export async function generateNivelHistoricoV2(codigoTienda, resourceId, sensorName = 'liquid_level_percent', date = null, resourceType = 'nivel', opts = {}) {
  try {
    const isTiwater = resourceType === 'tiwater' || resourceId === 'tiwater-system';
    const rid = isTiwater ? ((resourceId || 'tiwater-system').toString().trim() || 'tiwater-system') : null;
    const codigoNorm = (codigoTienda || '').toString().trim().toUpperCase();

    const baseWhere = isTiwater
      ? `m.codigotienda = $1
         AND m.resourcetype = 'tiwater'
         AND (m.resourceid IS NULL OR m.resourceid = $2)
         AND s.name = $3`
      : `m.codigotienda = $1
         AND m.resourcetype = 'nivel'
         AND m.resourceid = $2
         AND s.name = $3`;
    const baseParams = isTiwater ? [codigoNorm, rid, sensorName] : [codigoNorm, resourceId, sensorName];

    const metaQuery = `
      SELECT
        MAX(m.createdat) AS max_created,
        MAX(CASE
          WHEN m.timestamp >= TIMESTAMP '2000-01-01' AND m.timestamp < TIMESTAMP '3001-01-01'
          THEN m.timestamp
          ELSE NULL
        END) AS max_timestamp
      FROM sensores s
      INNER JOIN sensores_message m ON s.sensores_message_id = m.id
      WHERE ${baseWhere}
    `;
    const meta = await query(metaQuery, baseParams);
    const row = meta.rows?.[0];
    const maxCreated = row?.max_created ? new Date(row.max_created) : null;
    const maxTimestamp = row?.max_timestamp ? new Date(row.max_timestamp) : null;
    if (!maxCreated && !maxTimestamp) {
      console.log(`[generateNivelHistoricoV2] No hay registros disponibles para ${codigoTienda}/${resourceId}/${sensorName}`);
      return null;
    }

    const useTimestamp = maxTimestamp && maxTimestamp.getFullYear() >= 2000 && maxTimestamp.getFullYear() <= 3000;
    const dateField = useTimestamp ? 'm.timestamp' : 'm.createdat';
    const maxDate = useTimestamp ? maxTimestamp : maxCreated;

    let today;
    let tomorrow;
    let dateYmdOut;

    if (opts.dayStartUtc && opts.dayEndUtc) {
      today = opts.dayStartUtc;
      tomorrow = opts.dayEndUtc;
      dateYmdOut = opts.dateYmd || todayYmdHermosillo();
    } else {
      let targetDate = date;
      if (!targetDate && maxDate) {
        targetDate = new Date(maxDate);
      } else if (!targetDate) {
        targetDate = new Date();
      }

      today = new Date(targetDate);
      today.setHours(0, 0, 0, 0);
      tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      dateYmdOut = today.toISOString().split('T')[0];
    }
    
    const timestampFilter = useTimestamp
      ? "AND m.timestamp >= TIMESTAMP '2000-01-01' AND m.timestamp < TIMESTAMP '3001-01-01'"
      : '';
    const historicoQuery = `
      WITH filtered AS (
        SELECT
          DATE_TRUNC('hour', ${dateField}) AS hora,
          s.value,
          ${dateField} AS fecha,
          ROW_NUMBER() OVER (PARTITION BY DATE_TRUNC('hour', ${dateField}) ORDER BY ${dateField} DESC) AS rn,
          COUNT(*) OVER (PARTITION BY DATE_TRUNC('hour', ${dateField})) AS total_logs
        FROM sensores s
        INNER JOIN sensores_message m ON s.sensores_message_id = m.id
        WHERE ${baseWhere}
          AND ${dateField} >= $4
          AND ${dateField} < $5
          ${timestampFilter}
      )
      SELECT hora, value AS liquid_level_percent_promedio, total_logs
      FROM filtered
      WHERE rn = 1
      ORDER BY hora ASC
    `;
    const queryParams = [...baseParams, today, tomorrow];

    const historicoResult = await query(historicoQuery, queryParams);

    const hoursWithData = historicoResult.rows.map(row => ({
      hora: new Date(row.hora).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', timeZone: APP_TZ }),
      total_logs: parseInt(row.total_logs) || 0,
      estadisticas: {
        liquid_level_percent_promedio: parseFloat(row.liquid_level_percent_promedio) || 0
      }
    }));

    const totalLogs = hoursWithData.reduce((sum, h) => sum + h.total_logs, 0);

    console.log(`[generateNivelHistoricoV2] Histórico por hora generado: ${hoursWithData.length} horas, ${totalLogs} registros totales`);

    return {
      product: `Nivel ${resourceId}`,
      date: dateYmdOut,
      total_logs: totalLogs,
      hours_with_data: hoursWithData
    };

  } catch (error) {
    console.error(`[generateNivelHistoricoV2] Error generando histórico para ${codigoTienda}/${resourceId}:`, error);
    return null;
  }
}

/**
 * Get osmosis system data for a punto de venta
 * Maps PostgreSQL sensor data to osmosis system format (similar to v1.0)
 */
export const getOsmosisSystemByPuntoVenta = async (req, res) => {
  try {
    const { codigoTienda, resourceId } = req.query;

    if (!codigoTienda) {
      return res.status(400).json({
        success: false,
        message: 'codigoTienda is required'
      });
    }

    // Build filters
    const filters = {
      codigoTienda: codigoTienda.toUpperCase(),
      resourceType: 'osmosis'
    };

    if (resourceId) {
      filters.resourceId = resourceId;
    }

    // Get latest sensor readings grouped by sensor name
    const sensorNames = ['flujo_produccion', 'flujo_rechazo', 'tds', 'electronivel_purificada', 'electronivel_recuperada', 'presion_in', 'presion_out'];
    
    // Query to get latest value for each sensor type (join sensores_message for message-level columns)
    const latestSensorsQuery = `
      SELECT DISTINCT ON (s.type) 
        s.name, s.value, s.type, m.timestamp, m.meta, m.resourceid, m.resourcetype, m.codigotienda
      FROM sensores s
      INNER JOIN sensores_message m ON s.sensores_message_id = m.id
      WHERE m.codigotienda = $1 
        AND m.resourcetype = $2
        ${resourceId ? 'AND m.resourceid = $3' : ''}
      ORDER BY s.type, m.timestamp DESC
    `;

    const params = resourceId 
      ? [filters.codigoTienda, filters.resourceType, resourceId]
      : [filters.codigoTienda, filters.resourceType];

    const result = await query(latestSensorsQuery, params);
    const sensors = result.rows || [];

    // Map sensor data to osmosis system format
    const osmosisData = {
      codigoTienda: filters.codigoTienda,
      resourceId: resourceId || null,
      resourceType: 'osmosis',
      status: [],
      online: false,
      lastUpdate: null
    };

    // Map sensor values to status array format (similar to v1.0)
    sensors.forEach(sensor => {
      let code = '';
      let label = sensor.label || sensor.name;
      
      // Map sensor types to status codes (matching v1.0 format)
      // IMPORTANT: Use sensor.type, not sensor.name
      switch (sensor.type) {
        case 'flujo_produccion':
          code = 'flowrate_speed_1';  // Flow speed production
          label = 'Flujo Producción';
          break;
        case 'flujo_rechazo':
          code = 'flowrate_speed_2';  // Flow speed rejection
          label = 'Flujo Rechazo';
          break;
        case 'tds':
          code = 'tds_out';  // TDS output
          label = 'TDS';
          break;
        case 'electronivel_purificada':
          code = 'electronivel_purificada';  // Purified water level percentage
          label = 'Nivel Purificada';
          break;
        case 'level_purificada':
          code = 'level_purificada';  // Purified water level percentage (alternative)
          label = 'Nivel Purificada';
          break;
        case 'electronivel_cruda':
          code = 'electronivel_cruda';  // Raw water level percentage
          label = 'Nivel Cruda';
          break;
        case 'level_cruda':
          code = 'level_cruda';  // Raw water level percentage (alternative)
          label = 'Nivel Cruda';
          break;
        case 'electronivel_recuperada':
          code = 'electronivel_recuperada';  // Recovered water level
          label = 'Nivel Recuperada';
          break;
        case 'level_recuperada':
          code = 'level_recuperada';  // Recovered water level (alternative)
          label = 'Nivel Recuperada';
          break;
        case 'presion_in':
          code = 'pressure_in';  // Input pressure
          label = 'Presión Entrada';
          break;
        case 'presion_out':
          code = 'pressure_out';  // Output pressure
          label = 'Presión Salida';
          break;
        default:
          code = sensor.type || sensor.name;
      }

      osmosisData.status.push({
        code,
        value: parseFloat(sensor.value) || 0,
        label,
        unit: sensor.meta?.unit || getUnitForSensor(sensor.name),
        timestamp: sensor.timestamp
      });

      // Update last update time
      if (!osmosisData.lastUpdate || new Date(sensor.timestamp) > new Date(osmosisData.lastUpdate)) {
        osmosisData.lastUpdate = sensor.timestamp;
      }
    });

    // Check if system is online (last update within 5 minutes)
    const now = new Date();
    const lastUpdate = osmosisData.lastUpdate ? new Date(osmosisData.lastUpdate) : null;
    osmosisData.online = lastUpdate && (now - lastUpdate < 5 * 60 * 1000);

    res.json({
      success: true,
      data: osmosisData
    });

  } catch (error) {
    console.error('[SensorDataV2] Error getting osmosis system:', error);
    res.status(500).json({
      success: false,
      message: 'Error getting osmosis system data',
      error: error.message
    });
  }
};

/**
 * Get punto de venta detail with osmosis system data from PostgreSQL
 */
/**
 * Get all puntos de venta (v2.0 - PostgreSQL)
 * @route   GET /api/v2.0/puntoVentas/all
 * @desc    Get all puntos de venta from PostgreSQL
 * @access  Private
 */
export const getPuntosVentaV2 = async (req, res) => {
  try {
    console.log('Fetching Puntos de Venta from PostgreSQL (v2.0)...');

    // Import PostgreSQL PuntoVenta model
    const PuntoVentaModel = (await import('../models/postgres/puntoVenta.model.js')).default;

    // Get all puntos de venta from PostgreSQL
    const puntosPG = await PuntoVentaModel.find({}, { limit: 1000, offset: 0 });

    // Online = sensor_latest has a row for this codigo_tienda with updated_at or timestamp within 5 minutes
    const ONLINE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes
    const thresholdTime = new Date(Date.now() - ONLINE_THRESHOLD_MS);
    let onlineCodigoTiendas = new Set();
    try {
      const onlineQuery = `
        SELECT DISTINCT codigo_tienda FROM sensor_latest
        WHERE (updated_at >= $1 OR "timestamp" >= $1)
      `;
      const onlineResult = await query(onlineQuery, [thresholdTime]);
      onlineResult.rows.forEach((row) => onlineCodigoTiendas.add((row.codigo_tienda || '').toString().trim().toUpperCase()));
    } catch (err) {
      // If sensor_latest table missing, fall back to sensores table
      try {
        const fallback = await query(
          'SELECT DISTINCT m.codigotienda FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id WHERE m.createdat >= $1',
          [thresholdTime]
        );
        fallback.rows.forEach((row) => onlineCodigoTiendas.add((row.codigotienda || '').toString().trim().toUpperCase()));
      } catch (_) {}
    }

    // Sensor count per punto from puntoventasensors (configuration table)
    const countsByPuntoId = {};
    try {
      const countResult = await query(
        'SELECT punto_venta_id, COUNT(*) AS cnt FROM puntoventasensors GROUP BY punto_venta_id',
        []
      );
      countResult.rows.forEach((row) => {
        const id = row.punto_venta_id != null ? String(row.punto_venta_id) : '';
        countsByPuntoId[id] = parseInt(row.cnt, 10) || 0;
      });
    } catch (err) {
      // puntoventasensors may not exist in some envs
    }

    // Last reading timestamp per codigo_tienda from sensor_latest (for Estado date display)
    const lastUpdatedByCode = {};
    const allCodes = puntosPG.map((p) => (p.codigo_tienda || p.code || '').toString().trim().toUpperCase()).filter(Boolean);
    const uniqueCodes = [...new Set(allCodes)];
    if (uniqueCodes.length > 0) {
      try {
        const placeholders = uniqueCodes.map((_, i) => `$${i + 1}`).join(', ');
        const lastUpdRes = await query(
          `SELECT codigo_tienda, MAX(updated_at) AS last_updated FROM sensor_latest WHERE codigo_tienda IN (${placeholders}) GROUP BY codigo_tienda`,
          uniqueCodes
        );
        lastUpdRes.rows.forEach((row) => {
          const code = (row.codigo_tienda || '').toString().trim().toUpperCase();
          if (code) lastUpdatedByCode[code] = row.last_updated;
        });
      } catch (_) {}
    }

    // Sensor latest values per codigo_tienda (for metric status evaluation)
    let sensorLatestByCode = {};
    if (uniqueCodes.length > 0) {
      try {
        sensorLatestByCode = await SensorLatestModel.getLatestByCodigoTiendas(uniqueCodes);
      } catch (_) {}
    }

    // All enabled metrics grouped by clientId (for evaluating nivel_cruda, nivel_purificada, eficiencia, etc.)
    const MetricModel = (await import('../models/postgres/metric.model.js')).default;
    let metricsByClientId = {};
    try {
      const allMetrics = await MetricModel.find({ enabled: true }, { limit: 2000 });
      allMetrics.forEach((m) => {
        const cid = m.clientId != null ? String(m.clientId) : '_';
        if (!metricsByClientId[cid]) metricsByClientId[cid] = [];
        metricsByClientId[cid].push(m);
      });
    } catch (_) {}

    // Region metrics by regionId (higher hierarchy: use when punto has no punto-specific metrics)
    const RegionMetricModel = (await import('../models/postgres/regionMetric.model.js')).default;
    let regionMetricsByRegionId = {};
    try {
      const allRegionMetrics = await RegionMetricModel.find({}, { limit: 500 });
      allRegionMetrics.forEach((rm) => {
        if (rm.enabled === false) return;
        const rid = rm.regionId != null ? String(rm.regionId) : '';
        if (!rid) return;
        if (!regionMetricsByRegionId[rid]) regionMetricsByRegionId[rid] = [];
        regionMetricsByRegionId[rid].push(rm);
      });
    } catch (_) {}

    // All regions by id (for display region from ciudad without N+1)
    let regionsById = {};
    try {
      const RegionModel = (await import('../models/postgres/region.model.js')).default;
      const allRegions = await RegionModel.findAll();
      allRegions.forEach((r) => {
        if (r?.id != null) regionsById[String(r.id)] = r;
      });
    } catch (_) {}

    // Build response: use online set + counts + last_reading_at + metric_status, fetch client/region/city per punto
    const puntoIds = puntosPG.map((p) => p.id);
    const v1ShadowMap = await (await import('../services/puntoVentaSource.service.js')).loadV1ShadowByPuntoIds(puntoIds);
    const tuyaOnlineMap = await (await import('../services/puntoVentaSource.service.js')).batchTuyaOnlineByPuntoIds(v1ShadowMap);

    const puntosConEstado = await Promise.all(
      puntosPG.map(async (pv) => {
        const codigoTienda = (pv.codigo_tienda || pv.code || '').toString().trim().toUpperCase();
        const sourceType = (pv.source_type || 'mqtt').toString().toLowerCase();
        const v1Shadow = v1ShadowMap.get(String(pv.id));
        const products_count = v1Shadow?.productIds?.length ?? 0;
        let online = codigoTienda ? onlineCodigoTiendas.has(codigoTienda) : false;
        const tuyaOnline = tuyaOnlineMap.get(String(pv.id)) === true;
        if (sourceType === 'tuya') {
          online = tuyaOnline;
        } else if (sourceType === 'hybrid') {
          online = online || tuyaOnline;
        }
        const sensors_count = countsByPuntoId[String(pv.id)] ?? 0;
        const last_reading_at = codigoTienda ? (lastUpdatedByCode[codigoTienda] || null) : null;

        // Region (needed for metric_status fallback and for response)
        let regionData = null;
        try {
          const RegionPuntoVentaModel = (await import('../models/postgres/regionPuntoVenta.model.js')).default;
          regionData = await RegionPuntoVentaModel.getRegionForPuntoVenta(pv.id);
        } catch (error) {
          console.warn(`[getPuntosVentaV2] Error fetching region for ${pv.id}:`, error.message);
        }

        // Metric status: use punto-specific metrics first; fallback to region metrics (higher hierarchy than client-only)
        let metric_status = 'normal';
        let metric_status_detail = null; // { metric_name, sensor_type, value, hint } for tooltip when critico/preventivo
        const sensors = sensorLatestByCode[codigoTienda] || [];
        const pvIdStr = String(pv.id);
        const clientIdStr = pv.clientId != null ? String(pv.clientId) : '_';
        const metricsForClient = metricsByClientId[clientIdStr] || [];
        const metricsForPunto = metricsForClient.filter((m) => m.punto_venta_id != null && String(m.punto_venta_id) === pvIdStr);
        const metricsToUse = metricsForPunto.length > 0
          ? metricsForPunto
          : (regionData && regionMetricsByRegionId[String(regionData.id)] ? regionMetricsByRegionId[String(regionData.id)] : []);
        // Normalize sensor type for matching (electronivel_cruda -> nivel_cruda, level_cruda -> nivel_cruda)
        const normalizeSensorTypeForMetric = (t) => {
          const lower = (t || '').toLowerCase().trim();
          return lower.replace(/^electronivel_/, 'nivel_').replace(/^level_/, 'nivel_');
        };
        for (const s of sensors) {
          const val = s.value;
          const sensorType = (s.type || '').toLowerCase();
          const sensorTypeNorm = normalizeSensorTypeForMetric(sensorType);
          for (const metric of metricsToUse) {
            const mt = (metric.sensor_type || '').toLowerCase();
            if (!mt) continue;
            const mtNorm = normalizeSensorTypeForMetric(mt);
            const typeMatches = mtNorm === sensorTypeNorm || sensorTypeNorm.includes(mtNorm) || mtNorm.includes(sensorTypeNorm) || sensorType.includes(mt) || mt.includes(sensorType);
            if (!typeMatches) continue;
            const { level } = evaluateLevelFromRulesWithDetail(val, metric.rules);
            if (level === 'critico') {
              metric_status = 'critico';
              const hint = getNormalRuleHint(metric.rules);
              const { min: normal_min, max: normal_max } = getNormalRuleMinMax(metric.rules);
              metric_status_detail = {
                metric_name: metric.metric_name || null,
                sensor_type: metric.sensor_type || null,
                value: val,
                hint: hint || null,
                normal_min: normal_min != null ? normal_min : null,
                normal_max: normal_max != null ? normal_max : null
              };
              break;
            }
            if (level === 'preventivo' && metric_status === 'normal') {
              metric_status = 'preventivo';
              const hint = getNormalRuleHint(metric.rules);
              const { min: normal_min, max: normal_max } = getNormalRuleMinMax(metric.rules);
              metric_status_detail = {
                metric_name: metric.metric_name || null,
                sensor_type: metric.sensor_type || null,
                value: val,
                hint: hint || null,
                normal_min: normal_min != null ? normal_min : null,
                normal_max: normal_max != null ? normal_max : null
              };
            }
          }
          if (metric_status === 'critico') break;
        }

        // Fetch client data if clientId exists
        let clienteData = null;
        if (pv.clientId) {
          try {
            const clientId = typeof pv.clientId === 'string' 
              ? parseInt(pv.clientId, 10) 
              : pv.clientId;
            if (!isNaN(clientId)) {
              clienteData = await ClientModel.findById(clientId);
            }
          } catch (error) {
            console.warn(`[getPuntosVentaV2] Error fetching client ${pv.clientId}:`, error.message);
          }
        }

        // Parse address if it's a JSON string
        let addressObj = null;
        if (pv.address) {
          try {
            addressObj = typeof pv.address === 'string' ? JSON.parse(pv.address) : pv.address;
          } catch (e) {
            // If parsing fails, treat as plain string or object
            addressObj = pv.address;
          }
        }

        // Try to fetch city data from cities table if address has city/state
        let cityData = null;
        if (addressObj && addressObj.city && addressObj.state) {
          try {
            const CityModel = (await import('../models/postgres/city.model.js')).default;
            cityData = await CityModel.findByStateAndCity(addressObj.state, addressObj.city);
          } catch (error) {
            console.warn(`[getPuntosVentaV2] Error fetching city for ${pv.id}:`, error.message);
          }
        }

        // Ciudad (region already fetched above for metric_status)
        let ciudadData = null;
        try {
          if (pv.ciudadId) {
            const CiudadModel = (await import('../models/postgres/ciudad.model.js')).default;
            ciudadData = await CiudadModel.findById(pv.ciudadId);
          }
        } catch (error) {
          console.warn(`[getPuntosVentaV2] Error fetching ciudad for ${pv.id}:`, error.message);
        }

        // Region for response (map/sidebar): prefer ciudad's region when present so map colors match geography
        let displayRegion = regionData;
        if (ciudadData?.regionId != null) {
          const ciudadRegionId = String(ciudadData.regionId).trim();
          if (ciudadRegionId && (!regionData || String(regionData.id) !== ciudadRegionId)) {
            const regionByCiudad = regionsById[ciudadRegionId];
            if (regionByCiudad) displayRegion = regionByCiudad;
          }
        }

        // Transform PostgreSQL format to MongoDB-compatible format
        return {
          _id: String(pv.id), // Use id as _id for compatibility (convert to string)
          id: String(pv.id),
          name: pv.name || 'Sin nombre',
          codigo_tienda: pv.codigo_tienda || pv.code || null,
          cliente: clienteData ? {
            _id: String(clienteData.id),
            id: String(clienteData.id),
            name: clienteData.name || null,
            email: clienteData.email || null,
            phone: clienteData.phone || null
          } : null,
          city: cityData ? {
            _id: String(cityData.id),
            id: String(cityData.id),
            city: cityData.city || null,
            state: cityData.state || null,
            lat: cityData.lat || pv.lat || null,
            lon: cityData.lon || pv.long || null
          } : (ciudadData ? {
            _id: String(ciudadData.id),
            id: String(ciudadData.id),
            city: ciudadData.name || null,
            state: null,
            lat: pv.lat || null,
            lon: pv.long || null
          } : (addressObj ? {
            _id: null,
            city: addressObj.city || null,
            state: addressObj.state || null,
            lat: pv.lat || addressObj.lat || null,
            lon: pv.long || addressObj.lon || null
          } : {
            _id: null,
            city: null,
            state: null,
            lat: pv.lat || null,
            lon: pv.long || null
          })),
          address: addressObj || null,
          productos: [], // Hydrated on detail; list exposes products_count
          controladores: [], // Controllers would need to be queried separately if needed
          online,
          source_type: sourceType,
          product_type: pv.product_type || null,
          products_count,
          status: pv.status || 'active',
          sensors_count,
          last_reading_at: last_reading_at ? (last_reading_at instanceof Date ? last_reading_at.toISOString() : String(last_reading_at)) : null,
          metric_status,
          metric_status_detail: metric_status_detail || undefined,
          owner: pv.owner || null,
          clientId: pv.clientId ? String(pv.clientId) : null,
          lat: pv.lat || null,
          long: pv.long || null,
          contactId: pv.contactId ? String(pv.contactId) : null,
          meta: pv.meta || null,
          createdAt: pv.createdAt || null,
          updatedAt: pv.updatedAt || null,
          dev_mode: pv.dev_mode === true,
          region: displayRegion ? { id: String(displayRegion.id), code: displayRegion.code, name: displayRegion.name, color: displayRegion.color || null } : null,
          ciudad: ciudadData ? { id: String(ciudadData.id), name: ciudadData.name, regionId: ciudadData.regionId } : null
        };
      })
    );

    console.log(`[getPuntosVentaV2] ✅ Found ${puntosConEstado.length} puntos de venta from PostgreSQL`);
    res.json(puntosConEstado);
  } catch (error) {
    console.error('Error fetching puntos de venta from PostgreSQL (v2.0):', error);
    res.status(500).json({ 
      success: false,
      message: 'Error fetching puntos de venta',
      error: error.message 
    });
  }
};

/**
 * Lazy-load historico for nivel charts (purificada, cruda, recuperada).
 * Separate endpoint to avoid heavy queries on main punto detalle.
 * @route GET /api/v2.0/puntoVentas/:id/historico
 * @query type=purificada|cruda|recuperada, resourceId=tiwater-system (default)
 * @query date=YYYY-MM-DD (optional, America/Hermosillo calendar day; default: hoy en Hermosillo). Hourly data: [00:00, 24:00) local.
 * @query daysBack=30 (optional, for historico_diario only; 1–365)
 */
export const getPuntoVentaHistoricoV2 = async (req, res) => {
  try {
    const { id } = req.params;
    const type = (req.query.type || 'purificada').toLowerCase();
    const resourceId = req.query.resourceId || 'tiwater-system';
    const productId = req.query.productId;
    const historicoRange = (req.query.range || req.query.historicoRange || '24h').toString().toLowerCase();

    // Tuya historico via product_logs (Osmosis + Nivel). productId may be DB id or Tuya device_id.
    if (productId != null && String(productId).trim() !== '') {
      const ProductModel = (await import('../models/postgres/product.model.js')).default;
      const { generateProductLogsReport } = await import('./report.controller.js');
      const moment = (await import('moment')).default;
      const pidRaw = String(productId).trim();
      const pidNum = parseInt(pidRaw, 10);
      let product = null;
      if (!Number.isNaN(pidNum) && String(pidNum) === pidRaw) {
        product = await ProductModel.findById(pidNum);
      }
      if (!product) {
        product = await ProductModel.findByDeviceId(pidRaw);
      }
      if (!product) {
        return res.status(404).json({ success: false, message: 'Producto no encontrado' });
      }
      let startDate;
      let endDate;
      if (historicoRange === '7d') {
        startDate = moment().subtract(7, 'days').toISOString();
        endDate = moment().toISOString();
      } else if (historicoRange === '30d') {
        startDate = moment().subtract(30, 'days').toISOString();
        endDate = moment().toISOString();
      } else {
        startDate = moment().subtract(24, 'hours').toISOString();
        endDate = moment().toISOString();
      }
      const productType = (product.product_type || 'Osmosis').toString();
      const useLastValue = productType === 'Nivel' || productType === 'nivel';
      // Prefer numeric DB id for report lookup; fall back to device_id (product.id)
      const reportProductId = product._id ?? product.id;
      const includeDetail =
        req.query.detail === '1' ||
        req.query.detail === 'true' ||
        req.query.detail === true;
      const result = await generateProductLogsReport(
        reportProductId,
        endDate,
        product,
        useLastValue,
        startDate,
        endDate,
        { detail: includeDetail }
      );
      if (!result?.success) {
        console.warn('[getPuntoVentaHistoricoV2] generateProductLogsReport failed:', result?.error);
      }
      const hours = result?.success && result?.data?.hours_with_data?.length
        ? result.data.hours_with_data
        : [];
      return res.json({
        success: true,
        data: {
          historico: hours.length ? { hours_with_data: hours } : null,
          range: historicoRange,
          productId: String(product._id ?? product.id),
          product_type: productType,
          source: 'tuya',
          error: result?.success === false ? result.error : undefined,
        },
      });
    }

    if (req.query.date != null && String(req.query.date).trim() !== '' && !isValidYmd(String(req.query.date).trim())) {
      return res.status(400).json({ success: false, message: 'Invalid date; use YYYY-MM-DD (America/Hermosillo)' });
    }
    const dateYmd = req.query.date && String(req.query.date).trim() !== '' && isValidYmd(String(req.query.date).trim())
      ? String(req.query.date).trim()
      : todayYmdHermosillo();
    let daysBack = parseInt(String(req.query.daysBack ?? '30'), 10);
    if (Number.isNaN(daysBack)) daysBack = 30;
    daysBack = Math.min(365, Math.max(1, daysBack));

    const { startUtc: dayStartUtc, endUtc: dayEndUtc } = hermosilloDayBoundsUtc(dateYmd);

    const PuntoVentaModel = (await import('../models/postgres/puntoVenta.model.js')).default;
    let puntoFromPG = null;
    if (/^\d+$/.test(id)) {
      puntoFromPG = await PuntoVentaModel.findById(parseInt(id, 10));
    }
    if (!puntoFromPG) {
      puntoFromPG = await PuntoVentaModel.findByCode(id);
    }
    if (!puntoFromPG) {
      return res.status(404).json({ success: false, message: 'Punto de venta no encontrado' });
    }

    const codigoTienda = (puntoFromPG.code || puntoFromPG.codigo_tienda || id).toString().trim().toUpperCase();
    const idStr = String(id).trim().toUpperCase();
    const codigosToTry = [codigoTienda];
    if (idStr && idStr !== codigoTienda) codigosToTry.push(idStr);

    const sensorMap = {
      purificada: 'Nivel Purificada',
      cruda: 'Nivel Cruda (%)',
      recuperada: 'Nivel Recuperada',
    };
    const sensorName = sensorMap[type] || sensorMap.purificada;

    let historicoHora = null;
    let historicoDiario = null;

    const runHistoricoPair = async (codigo, sensor) => {
      // Run hourly first; only request daily when there is hourly data.
      const hourly = await generateNivelHistoricoV2(codigo, resourceId, sensor, null, 'tiwater', {
        dayStartUtc,
        dayEndUtc,
        dateYmd,
      });
      if (!hourly || !hourly.hours_with_data || hourly.hours_with_data.length === 0) return null;
      const daily = await generateNivelHistoricoDiarioV2(codigo, resourceId, sensor, daysBack, 'tiwater', { endDayYmd: dateYmd });
      return { hourly, daily };
    };

    const crudaNames = ['Nivel Cruda (%)', 'Nivel Cruda', 'electronivel_cruda', 'level_cruda'];
    for (const codigo of codigosToTry) {
      if (type === 'cruda') {
        for (const name of crudaNames) {
          const result = await runHistoricoPair(codigo, name);
          if (result) {
            historicoHora = result.hourly;
            historicoDiario = result.daily;
            break;
          }
        }
      } else {
        const result = await runHistoricoPair(codigo, sensorName);
        historicoHora = result?.hourly || null;
        historicoDiario = result?.daily || null;
      }
      if (historicoHora && historicoHora.hours_with_data && historicoHora.hours_with_data.length > 0) break;
    }

    return res.json({
      success: true,
      data: {
        historico: historicoHora || null,
        historico_diario: historicoDiario || null,
        date: dateYmd,
        daysBack,
      },
    });
  } catch (error) {
    console.error('[getPuntoVentaHistoricoV2] Error:', error);
    return res.status(500).json({
      success: false,
      message: 'Error fetching historico',
      error: error.message,
    });
  }
};

export const getPuntoVentaDetalleV2 = async (req, res) => {
  const { id } = req.params;
  const light = req.query.light === '1' || req.query.light === 'true';
  console.log('[SensorDataV2] getPuntoVentaDetalleV2 start', { id, light });

  try {
    // Import PostgreSQL PuntoVenta model first (v2.0 uses PostgreSQL)
    const PuntoVentaModel = (await import('../models/postgres/puntoVenta.model.js')).default;
    
    let puntoFromPG = null;
    let codigoTienda = null;
    
    // Check if id is numeric (PostgreSQL ID)
    const isNumericId = /^\d+$/.test(id);
    
    if (isNumericId) {
      // Try to find by PostgreSQL numeric ID first
      puntoFromPG = await PuntoVentaModel.findById(parseInt(id, 10));
    }
    if (!puntoFromPG) {
      puntoFromPG = await PuntoVentaModel.findByCode(id);
    }
    console.log('[SensorDataV2] getPuntoVentaDetalleV2 punto fetched', { id, found: !!puntoFromPG, light });

    if (puntoFromPG) {
      codigoTienda = (puntoFromPG.code || puntoFromPG.codigo_tienda || id).toUpperCase();
    } else {
      // If not found in PostgreSQL, return 404
      return res.status(404).json({
        success: false,
        message: 'Punto de venta no encontrado'
      });
    }
    
    // Fetch client data if clientId exists
    let clienteData = null;
    if (puntoFromPG.clientId) {
      try {
        const clientId = typeof puntoFromPG.clientId === 'string' 
          ? parseInt(puntoFromPG.clientId, 10) 
          : puntoFromPG.clientId;
        if (!isNaN(clientId)) {
          clienteData = await ClientModel.findById(clientId);
        }
      } catch (error) {
        console.warn(`[getPuntoVentaDetalleV2] Error fetching client ${puntoFromPG.clientId}:`, error.message);
      }
    }

    // Fetch city data from address or try to match by lat/long
    let cityData = null;
    try {
      // Try to parse address to get city/state
      let addressObj = null;
      if (puntoFromPG.address) {
        try {
          addressObj = typeof puntoFromPG.address === 'string' 
            ? JSON.parse(puntoFromPG.address) 
            : puntoFromPG.address;
        } catch (e) {
          addressObj = null;
        }
      }
      
      // If address has city and state, try to find matching city
      if (addressObj && addressObj.city && addressObj.state) {
        const CityModel = (await import('../models/postgres/city.model.js')).default;
        cityData = await CityModel.findByStateAndCity(addressObj.state, addressObj.city);
      }
      
      // If not found and we have lat/long, we could try to find closest city, but for now just use address data
      if (!cityData && addressObj) {
        cityData = {
          city: addressObj.city || null,
          state: addressObj.state || null,
          lat: addressObj.lat || puntoFromPG.lat || null,
          lon: addressObj.lon || puntoFromPG.long || null
        };
      }
    } catch (error) {
      console.warn(`[getPuntoVentaDetalleV2] Error fetching city:`, error.message);
    }

    // Region and ciudad (MQTT topic hierarchy)
    let regionData = null;
    let ciudadData = null;
    try {
      const RegionPuntoVentaModel = (await import('../models/postgres/regionPuntoVenta.model.js')).default;
      const CiudadModel = (await import('../models/postgres/ciudad.model.js')).default;
      regionData = await RegionPuntoVentaModel.getRegionForPuntoVenta(puntoFromPG.id);
      if (puntoFromPG.ciudadId) ciudadData = await CiudadModel.findById(puntoFromPG.ciudadId);
    } catch (error) {
      console.warn(`[getPuntoVentaDetalleV2] Error fetching region/ciudad:`, error.message);
    }

    // Create punto object from PostgreSQL data
    const punto = {
      _id: String(puntoFromPG.id),
      id: String(puntoFromPG.id),
      name: puntoFromPG.name || `Punto de Venta ${codigoTienda}`,
      codigo_tienda: codigoTienda,
      cliente: clienteData ? {
        _id: String(clienteData.id),
        id: String(clienteData.id),
        name: clienteData.name || null,
        email: clienteData.email || null,
        phone: clienteData.phone || null
      } : null,
      city: cityData ? {
        _id: cityData.id ? String(cityData.id) : null,
        id: cityData.id ? String(cityData.id) : null,
        city: cityData.city || null,
        state: cityData.state || null,
        lat: cityData.lat || null,
        lon: cityData.lon || null
      } : null,
      productos: [],
      controladores: [],
      online: false,
      owner: puntoFromPG.owner,
      clientId: puntoFromPG.clientId,
      status: puntoFromPG.status,
      lat: puntoFromPG.lat,
      long: puntoFromPG.long,
      address: puntoFromPG.address,
      contactId: puntoFromPG.contactId,
      createdAt: puntoFromPG.createdAt,
      updatedAt: puntoFromPG.updatedAt,
      meta: puntoFromPG.meta,
      dev_mode: puntoFromPG.dev_mode === true,
      region: regionData ? { id: String(regionData.id), code: regionData.code, name: regionData.name, color: regionData.color || null } : null,
      ciudad: ciudadData ? { id: String(ciudadData.id), name: ciudadData.name, regionId: ciudadData.regionId } : null,
      source_type: (puntoFromPG.source_type || 'mqtt').toString().toLowerCase(),
      product_type: puntoFromPG.product_type || null,
      toObject: function() {
        return {
          _id: this._id,
          id: this.id,
          name: this.name,
          codigo_tienda: this.codigo_tienda,
          cliente: this.cliente,
          city: this.city,
          productos: this.productos,
          controladores: this.controladores,
          online: this.online,
          owner: this.owner,
          clientId: this.clientId,
          status: this.status,
          lat: this.lat,
          long: this.long,
          address: this.address,
          contactId: this.contactId,
          createdAt: this.createdAt,
          updatedAt: this.updatedAt,
          meta: this.meta,
          dev_mode: this.dev_mode,
          region: this.region,
          ciudad: this.ciudad,
          source_type: this.source_type,
          product_type: this.product_type
        };
      }
    };

    // Get osmosis systems from PostgreSQL (including tiwater systems)
    let osmosisSystems = [];

    // Normalize codigo so we match sensores regardless of stored case (same as simulate handlers)
    const codigoTiendaNorm = (codigoTienda || '').toString().trim().toUpperCase();

    // When light=true: use sensor_latest first; if empty, fall back to sensores (latest message) so detalle still gets data
    let lightLatestRows = [];
    if (light) {
      try {
        lightLatestRows = await SensorLatestModel.getLatestByCodigoTiendaNormalized(codigoTiendaNorm);
        if (lightLatestRows.length === 0) {
          lightLatestRows = await SensorLatestModel.getLatestByCodigoTienda(codigoTiendaNorm) || [];
        }
        // Fallback: if sensor_latest has no data, read latest tiwater snapshot from sensores (feeds detalle when sensor_latest not populated)
        if (lightLatestRows.length === 0) {
          try {
            const tsRes = await query(
              `SELECT MAX(m.timestamp) AS latest_timestamp FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
               WHERE UPPER(TRIM(m.codigotienda)) = UPPER(TRIM($1)) AND m.resourcetype = 'tiwater'`,
              [codigoTiendaNorm]
            );
            const latestTs = tsRes.rows[0]?.latest_timestamp;
            if (latestTs) {
              const sensoresRows = await query(
                `SELECT s.name, s.value, s.type, m.timestamp, m.resourceid, m.resourcetype FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
                 WHERE UPPER(TRIM(m.codigotienda)) = UPPER(TRIM($1)) AND m.resourcetype = 'tiwater' AND m.timestamp = $2
                 ORDER BY s.type`,
                [codigoTiendaNorm, latestTs]
              );
              lightLatestRows = (sensoresRows.rows || []).map((row) => ({
                type: row.type,
                name: row.name,
                value: row.value != null ? parseFloat(row.value) : null,
                timestamp: row.timestamp,
                resourceId: row.resourceid || 'tiwater-system',
                resourceType: row.resourcetype || 'tiwater',
              }));
              if (lightLatestRows.length > 0) {
                console.log(`[SensorDataV2] detalle: using sensores fallback for ${codigoTiendaNorm} (${lightLatestRows.length} rows)`);
              }
            }
          } catch (fallbackErr) {
            console.warn('[SensorDataV2] sensores fallback failed (table or DB may differ):', fallbackErr.message);
          }
        }
      } catch (err) {
        console.warn('[SensorDataV2] sensor_latest read failed (light path):', err.message);
      }
    }

    let systemRows = [];
    if (light) {
      if (lightLatestRows.length > 0) {
        const systemKeys = new Set();
        for (const r of lightLatestRows) {
          const rtype = (r.resourceType || '').toString().toLowerCase();
          if (rtype !== 'osmosis' && rtype !== 'tiwater') continue;
          const rid = (r.resourceId || '').toString().trim() || 'tiwater-system';
          const key = `${rid}|${rtype}`;
          if (!systemKeys.has(key)) {
            systemKeys.add(key);
            systemRows.push({ resourceid: rid, resourcetype: rtype });
          }
        }
        if (systemRows.length === 0 && lightLatestRows.some((r) => (r.resourceType || '').toString().toLowerCase() === 'tiwater')) {
          systemRows.push({ resourceid: 'tiwater-system', resourcetype: 'tiwater' });
        }
      } else {
        systemRows = [];
      }
    } else {
      // Query sensores for distinct systems (can block under heavy write load)
      const distinctSystemsQuery = `
      SELECT DISTINCT 
        COALESCE(m.resourceid, 'tiwater-system') AS resourceid,
        m.resourcetype
      FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
      WHERE UPPER(TRIM(m.codigotienda)) = UPPER(TRIM($1))
        AND (m.resourcetype = 'osmosis' OR m.resourcetype = 'tiwater')
      ORDER BY m.resourcetype, m.resourceid
    `;
      const systemsResult = await query(distinctSystemsQuery, [codigoTiendaNorm]);
      systemRows = systemsResult.rows || [];
      if (systemRows.length === 0) {
        const hasTiwaterData = await query(
          `SELECT COUNT(*) AS count FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id WHERE UPPER(TRIM(m.codigotienda)) = UPPER(TRIM($1)) AND m.resourcetype = 'tiwater'`,
          [codigoTiendaNorm]
        );
        if (hasTiwaterData.rows[0]?.count > 0) {
          systemRows.push({ resourceid: 'tiwater-system', resourcetype: 'tiwater' });
        }
      }
    }

    // Get osmosis/tiwater data for each system
    for (const row of systemRows) {
      const resourceId = row.resourceid;
      const resourceType = row.resourcetype || 'osmosis';

      try {
        const filters = {
          codigoTienda: codigoTiendaNorm,
          resourceType: resourceType,
          resourceId: resourceId
        };

        let sensors = [];
        if (light && lightLatestRows.length > 0) {
          sensors = lightLatestRows
            .filter((r) => {
              const rid = (r.resourceId || '').toString().trim() || 'tiwater-system';
              const rtype = (r.resourceType || '').toString().toLowerCase();
              const matchResource = resourceId === 'tiwater-system' ? (rid === 'tiwater-system' || !rid) : rid === resourceId;
              return matchResource && rtype === resourceType;
            })
            .map((r) => ({
              name: r.name,
              type: r.type,
              value: r.value,
              timestamp: r.timestamp,
              label: r.name,
              meta: {}
            }));
        } else {
          let latestSensorsQuery;
          let queryParams;
          if (resourceId === 'tiwater-system' && resourceType === 'tiwater') {
            latestSensorsQuery = `
            SELECT DISTINCT ON (s.type) 
              s.name, s.value, s.type, m.timestamp, m.meta, m.resourceid, m.resourcetype, m.codigotienda
            FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
            WHERE UPPER(TRIM(m.codigotienda)) = UPPER(TRIM($1))
              AND m.resourcetype = $2
              AND (m.resourceid IS NULL OR m.resourceid = 'tiwater-system')
            ORDER BY s.type, m.timestamp DESC
          `;
            queryParams = [filters.codigoTienda, filters.resourceType];
          } else {
            latestSensorsQuery = `
            SELECT DISTINCT ON (s.type) 
              s.name, s.value, s.type, m.timestamp, m.meta, m.resourceid, m.resourcetype, m.codigotienda
            FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
            WHERE UPPER(TRIM(m.codigotienda)) = UPPER(TRIM($1))
              AND m.resourcetype = $2
              AND m.resourceid = $3
            ORDER BY s.type, m.timestamp DESC
          `;
            queryParams = [filters.codigoTienda, filters.resourceType, resourceId];
          }
          const result = await query(latestSensorsQuery, queryParams);
          sensors = result.rows || [];
        }

        console.log(`[SensorDataV2] Found ${sensors.length} sensors for osmosis system ${resourceId} in ${filters.codigoTienda}`);
        console.log(`[SensorDataV2] Sensor names:`, sensors.map(s => s.name));
        console.log(`[SensorDataV2] Sensor types:`, sensors.map(s => s.type));
        console.log(`[SensorDataV2] All sensor details:`, sensors.map(s => ({ name: s.name, type: s.type, value: s.value })));
        
        // Check specifically for current sensors
        const currentSensors = sensors.filter(s => 
          s.name?.toLowerCase().includes('corriente') || 
          s.type?.toLowerCase().includes('corriente') ||
          s.name === 'ch1' || s.name === 'ch2' || s.name === 'ch3' || s.name === 'ch4' ||
          s.type === 'ch1' || s.type === 'ch2' || s.type === 'ch3' || s.type === 'ch4'
        );
        if (currentSensors.length > 0) {
          console.log(`[SensorDataV2] ⚡ Found ${currentSensors.length} current sensors:`, currentSensors.map(s => ({ name: s.name, type: s.type, value: s.value })));
        } else {
          console.log(`[SensorDataV2] ⚠️ No current sensors found in database for ${filters.codigoTienda}`);
        }

        // Map to osmosis format (works for both osmosis and tiwater)
        const osmosisData = {
          resourceId: resourceId || 'tiwater-system',
          resourceType: resourceType,
          status: [],
          online: false,
          lastUpdate: null
        };

        sensors.forEach(sensor => {
          console.log(`[SensorDataV2] Processing sensor: name="${sensor.name}", type="${sensor.type}", value=${sensor.value}`);
          let code = '';
          let label = sensor.label || sensor.name;
          
          // Map sensor names to status codes (supporting both osmosis and tiwater formats)
          // Note: sensor.name is the label stored in DB (e.g., "Corriente Canal 1")
          // sensor.type is the type code (e.g., "corriente_ch1")
          const sensorName = sensor.name || sensor.type || '';
          const sensorType = sensor.type || '';
          
          // Debug: Log specifically for current sensors
          if (sensorName.toLowerCase().includes('corriente') || sensorType.toLowerCase().includes('corriente') || 
              sensorName === 'ch1' || sensorName === 'ch2' || sensorName === 'ch3' || sensorName === 'ch4' ||
              sensorType === 'ch1' || sensorType === 'ch2' || sensorType === 'ch3' || sensorType === 'ch4') {
            console.log(`[SensorDataV2] ⚡ Processing current sensor: name="${sensorName}", type="${sensorType}"`);
          }
          
          // Try to match by type first (more reliable), then by name as fallback
          switch (sensorType) {
            case 'Flujo Producción':
            case 'flujo_produccion':
              code = 'flowrate_speed_1';
              label = 'Flujo Producción';
              break;
            case 'Flujo Rechazo':
            case 'flujo_rechazo':
              code = 'flowrate_speed_2';
              label = 'Flujo Rechazo';
              break;
            case 'Flujo Recuperación':
            case 'flujo_recuperacion':
              code = 'flowrate_recuperacion';
              label = 'Flujo Recuperación';
              break;
            case 'TDS':
            case 'tds':
              code = 'tds_out';
              label = 'TDS';
              break;
            case 'electronivel_purificada':
              code = 'electronivel_purificada';
              label = 'Nivel Purificada';
              break;
            case 'level_purificada':
              code = 'level_purificada';
              label = 'Nivel Purificada';
              break;
            case 'electronivel_recuperada':
              code = 'electronivel_recuperada';
              label = 'Nivel Recuperada';
              break;
            case 'level_recuperada':
              code = 'level_recuperada';
              label = 'Nivel Recuperada';
              break;
            case 'nivel_purificada':
            case 'nivel_purificada_absoluto':
              code = 'nivel_purificada_absoluto';
              label = 'Nivel Purificada (absoluto)';
              break;
            case 'electronivel_cruda':
              code = 'electronivel_cruda';
              label = 'Nivel Cruda';
              break;
            case 'level_cruda':
              code = 'level_cruda';
              label = 'Nivel Cruda';
              break;
            case 'nivel_cruda':
            case 'nivel_cruda_absoluto':
              code = 'nivel_cruda_absoluto';
              label = 'Nivel Cruda (absoluto)';
              break;
            case 'Caudal Cruda':
            case 'caudal_cruda':
              code = 'caudal_cruda';
              label = 'Caudal Cruda';
              break;
            case 'Caudal Cruda (L/min)':
            case 'caudal_cruda_lmin':
              code = 'caudal_cruda_lmin';
              label = 'Caudal Cruda (L/min)';
              break;
            case 'Acumulado Cruda':
            case 'acumulado_cruda':
              code = 'acumulado_cruda';
              label = 'Acumulado Cruda';
              break;
            case 'Presión Entrada':
            case 'presion_in':
            case 'pressure_in':
              code = 'pressure_in';
              label = 'Presión Entrada';
              break;
            case 'Presión Salida':
            case 'presion_out':
            case 'pressure_out':
              code = 'pressure_out';
              label = 'Presión Salida';
              break;
            case 'Presión CO2':
            case 'presion_co2':
              code = 'presion_co2';
              label = 'Presión CO2';
              break;
            case 'Eficiencia':
            case 'eficiencia':
              code = 'eficiencia';
              label = 'Eficiencia';
              break;
            case 'Vida':
            case 'Vida del Sistema':
            case 'vida':
              code = 'vida';
              label = 'Vida del Sistema';
              break;
            case 'Corriente Canal 1':
            case 'corriente_ch1':
              code = 'corriente_ch1';
              label = 'Corriente Canal 1';
              break;
            case 'Corriente Canal 2':
            case 'corriente_ch2':
              code = 'corriente_ch2';
              label = 'Corriente Canal 2';
              break;
            case 'Corriente Canal 3':
            case 'corriente_ch3':
              code = 'corriente_ch3';
              label = 'Corriente Canal 3';
              break;
            case 'Corriente Canal 4':
            case 'corriente_ch4':
              code = 'corriente_ch4';
              label = 'Corriente Canal 4';
              break;
            case 'Corriente Total':
            case 'corriente_total':
              code = 'corriente_total';
              label = 'Corriente Total';
              break;
            default:
              // Try to match by type if name didn't match
              switch (sensorType) {
                case 'flujo_produccion':
                  code = 'flowrate_speed_1';
                  label = 'Flujo Producción';
                  break;
                case 'flujo_rechazo':
                  code = 'flowrate_speed_2';
                  label = 'Flujo Rechazo';
                  break;
                case 'flujo_recuperacion':
                  code = 'flowrate_recuperacion';
                  label = 'Flujo Recuperación';
                  break;
                case 'corriente_ch1':
                  code = 'corriente_ch1';
                  label = 'Corriente Canal 1';
                  break;
                case 'corriente_ch2':
                  code = 'corriente_ch2';
                  label = 'Corriente Canal 2';
                  break;
                case 'corriente_ch3':
                  code = 'corriente_ch3';
                  label = 'Corriente Canal 3';
                  break;
                case 'corriente_ch4':
                  code = 'corriente_ch4';
                  label = 'Corriente Canal 4';
                  break;
                case 'corriente_total':
                  code = 'corriente_total';
                  label = 'Corriente Total';
                  break;
                case 'electronivel_cruda':
                  code = 'level_cruda';
                  label = 'Nivel Cruda';
                  break;
                case 'flujo_entrada':
                  code = 'flujo_entrada';
                  label = 'Flujo Entrada';
                  break;
                case 'flujo_purificada':
                  code = 'flujo_purificada';
                  label = 'Flujo Purificada';
                  break;
                case 'presion_2':
                  code = 'presion_2';
                  label = 'Presión 2';
                  break;
                case 'presion_3':
                  code = 'presion_3';
                  label = 'Presión 3';
                  break;
                case 'presion_4':
                  code = 'presion_4';
                  label = 'Presión 4';
                  break;
                case 'presion_5':
                  code = 'presion_5';
                  label = 'Presión 5';
                  break;
                case 'relay_1':
                  code = 'relay_1';
                  label = 'Relevador 1';
                  break;
                case 'relay_2':
                  code = 'relay_2';
                  label = 'Relevador 2';
                  break;
                case 'relay_3':
                  code = 'relay_3';
                  label = 'Relevador 3';
                  break;
                case 'relay_1_s':
                case 'Tiempo bomba (s)':
                  code = 'relay_1_s';
                  label = 'Tiempo bomba (s)';
                  break;
                case 'relay_2_s':
                case 'Tiempo cloro (s)':
                  code = 'relay_2_s';
                  label = 'Tiempo cloro (s)';
                  break;
                case 'relay_3_s':
                case 'Tiempo flush (s)':
                  code = 'relay_3_s';
                  label = 'Tiempo flush (s)';
                  break;
                case 'relay_1_on':
                case 'Último encendido bomba':
                  code = 'relay_1_on';
                  label = 'Último encendido bomba';
                  break;
                case 'relay_2_on':
                case 'Último encendido cloro':
                  code = 'relay_2_on';
                  label = 'Último encendido cloro';
                  break;
                case 'relay_3_on':
                case 'Último encendido flush':
                  code = 'relay_3_on';
                  label = 'Último encendido flush';
                  break;
                case 'relay_1_off':
                case 'Último apagado bomba':
                  code = 'relay_1_off';
                  label = 'Último apagado bomba';
                  break;
                case 'relay_2_off':
                case 'Último apagado cloro':
                  code = 'relay_2_off';
                  label = 'Último apagado cloro';
                  break;
                case 'relay_3_off':
                case 'Último apagado flush':
                  code = 'relay_3_off';
                  label = 'Último apagado flush';
                  break;
                default:
                  code = sensorName || sensorType || 'unknown';
              }
          }

          // Get unit based on the mapped code/name
          const unit = sensor.meta?.unit || getUnitForSensor(code) || getUnitForSensor(sensorName) || getUnitForSensor(sensorType);
          
          // Fix timestamp if it's invalid (check for weird years)
          let timestamp = sensor.timestamp;
          let validTimestamp = true;
          if (timestamp) {
            try {
              const date = new Date(timestamp);
              // If year is way off (like 57992), use current time instead
              if (isNaN(date.getTime()) || date.getFullYear() > 3000 || date.getFullYear() < 2000) {
                console.warn(`[SensorDataV2] Invalid timestamp detected: ${timestamp}, using current time`);
                timestamp = new Date().toISOString();
                validTimestamp = false;
              }
            } catch (e) {
              console.warn(`[SensorDataV2] Error parsing timestamp: ${timestamp}, using current time`);
              timestamp = new Date().toISOString();
              validTimestamp = false;
            }
          } else {
            timestamp = new Date().toISOString();
            validTimestamp = false;
          }

          // Debug: Log if this is a current sensor
          if (code.includes('corriente') || code.includes('ch1') || code.includes('ch2') || code.includes('ch3') || code.includes('ch4')) {
            console.log(`[SensorDataV2] ⚡ Adding current sensor to status: code="${code}", label="${label}", value=${sensor.value}`);
          }

          osmosisData.status.push({
            code,
            value: parseFloat(sensor.value) || 0,
            label,
            unit: unit,
            timestamp: timestamp
          });

          // Update lastUpdate only if timestamp is valid
          if (validTimestamp && timestamp) {
            try {
              const sensorDate = new Date(timestamp);
              if (!osmosisData.lastUpdate || sensorDate > new Date(osmosisData.lastUpdate)) {
                osmosisData.lastUpdate = timestamp;
              }
            } catch (e) {
              // Ignore timestamp comparison errors
            }
          }
        });

        const now = new Date();
        const lastUpdate = osmosisData.lastUpdate ? new Date(osmosisData.lastUpdate) : null;
        osmosisData.online = lastUpdate && (now - lastUpdate < 5 * 60 * 1000);

        // Histórico only when !light (light path uses separate /historico endpoint)
        if (!light && resourceType === 'tiwater' && resourceId) {
          const nivelCodes = osmosisData.status?.map(s => s.code) || [];
          const hasNivelPurificada = osmosisData.status?.some(s => s.code === 'level_purificada' || s.code === 'electronivel_purificada');
          const hasNivelRecuperada = osmosisData.status?.some(s => s.code === 'level_recuperada' || s.code === 'electronivel_recuperada');

          // Generar histórico para "Nivel Purificada" si existe
          if (hasNivelPurificada) {
            console.log(`[SensorDataV2] Generando histórico para TIWater ${resourceId} en osmosisSystems (Nivel Purificada)`);
            
            try {
              const [historicoHora, historicoDiario] = await Promise.all([
                generateNivelHistoricoV2(codigoTienda, resourceId, 'Nivel Purificada', null, 'tiwater'),
                generateNivelHistoricoDiarioV2(codigoTienda, resourceId, 'Nivel Purificada', 30, 'tiwater')
              ]);
              
              if (historicoHora || historicoDiario) {
                osmosisData.historico = historicoHora || null;
                osmosisData.historico_diario = historicoDiario || null;
                console.log(`📊 [SensorDataV2] Histórico agregado a osmosisSystems para TIWater ${resourceId} (Nivel Purificada): ${historicoHora?.hours_with_data?.length || 0} horas, ${historicoDiario?.days_with_data?.length || 0} días`);
              } else {
                console.warn(`⚠️ [SensorDataV2] No se generó histórico para TIWater ${resourceId} en osmosisSystems (Nivel Purificada) - ambos históricos son null`);
              }
            } catch (error) {
              console.error(`[SensorDataV2] Error generando histórico para TIWater ${resourceId} en osmosisSystems (Nivel Purificada):`, error);
            }
          }
          
          // Generar histórico para "Nivel Recuperada" si existe
          if (hasNivelRecuperada) {
            console.log(`[SensorDataV2] Generando histórico para TIWater ${resourceId} en osmosisSystems (Nivel Recuperada)`);
            
            try {
              const [historicoHoraRecuperada, historicoDiarioRecuperada] = await Promise.all([
                generateNivelHistoricoV2(codigoTienda, resourceId, 'Nivel Recuperada', null, 'tiwater'),
                generateNivelHistoricoDiarioV2(codigoTienda, resourceId, 'Nivel Recuperada', 30, 'tiwater')
              ]);
              
              if (historicoHoraRecuperada || historicoDiarioRecuperada) {
                osmosisData.historico_recuperada = historicoHoraRecuperada || null;
                osmosisData.historico_recuperada_diario = historicoDiarioRecuperada || null;
                console.log(`📊 [SensorDataV2] Histórico agregado a osmosisSystems para TIWater ${resourceId} (Nivel Recuperada): ${historicoHoraRecuperada?.hours_with_data?.length || 0} horas, ${historicoDiarioRecuperada?.days_with_data?.length || 0} días`);
              } else {
                console.warn(`⚠️ [SensorDataV2] No se generó histórico para TIWater ${resourceId} en osmosisSystems (Nivel Recuperada) - ambos históricos son null`);
              }
            } catch (error) {
              console.error(`[SensorDataV2] Error generando histórico para TIWater ${resourceId} en osmosisSystems (Nivel Recuperada):`, error);
            }
          }
          
          // Si no tiene ninguno de los dos, usar el fallback antiguo
          if (!hasNivelPurificada && !hasNivelRecuperada) {
            console.log(`[SensorDataV2] TIWater ${resourceId} en osmosisSystems no tiene datos de nivel para generar histórico`);
          }
        }

        osmosisSystems.push(osmosisData);
      } catch (error) {
        console.error(`[SensorDataV2] Error getting osmosis system ${resourceId}:`, error);
      }
    }

    if (osmosisSystems.length === 0) {
      console.log(`[SensorDataV2] No sensor data for ${codigoTiendaNorm}; checking Tuya source before default placeholders`);
    }

    const { enrichDetalleWithTuya, enrichDetalleWithExternal } = await import('../services/puntoVentaSource.service.js');
    const tuyaEnrichment = await enrichDetalleWithTuya({
      puntoFromPG,
      osmosisSystems,
      skipDefaultPlaceholder: osmosisSystems.length > 0,
    });
    osmosisSystems = tuyaEnrichment.osmosisSystems;

    const externalEnrichment = await enrichDetalleWithExternal({ puntoFromPG });

    const puntoIsTodoEnUno = normalizeReportedType(punto.product_type) === 'todo_en_uno';
    if (osmosisSystems.length === 0 && !puntoIsTodoEnUno && !tuyaEnrichment.skipDefaultPlaceholder && !externalEnrichment.externalMeters?.length) {
      console.log(`[SensorDataV2] No sensor/Tuya/external data for ${codigoTiendaNorm}; returning default TIWater placeholders`);
      osmosisSystems.push(buildDefaultTiwaterOsmosisSystem());
    }

    // If no osmosis/tiwater systems found, still return punto data
    // Map osmosis/tiwater systems to products format
    const productos = punto.productos || [];
    const osmosisProducts = await Promise.all(osmosisSystems.map(async (osmosis, index) => {
      // Find matching product or create new structure
      const matchingProduct = productos.find((p) =>
        p.device_id === osmosis.resourceId
        || p.id === osmosis.resourceId
        || String(p._id) === String(osmosis.productDbId)
        || ((p.product_type === 'Osmosis' || p.product_type === 'TIWater' || p.product_type === 'todo_en_uno') && !osmosis.source)
      );
      
      // Determine product type based on resourceType / Tuya enrichment / hydraulic readings
      const productType = resolveReportedProductType(osmosis, matchingProduct, punto.product_type);
      osmosis.product_type = productType;
      const defaultName = productType === 'todo_en_uno'
        ? `Todo en uno ${index + 1}`
        : osmosis.resourceType === 'tiwater'
        ? `Sistema TIWater ${index + 1}`
        : `Sistema Osmosis ${index + 1}`;
      
      // Para productos TIWater, agregar histórico de niveles si tienen datos de nivel
      let historicoHora = null;
      let historicoDiario = null;
      let historicoHoraRecuperada = null;
      let historicoDiarioRecuperada = null;
      let historicoHoraCruda = null;
      let historicoDiarioCruda = null;
      
      if (productType === 'TIWater' && osmosis.resourceId) {
        // Verificar si tiene datos de nivel (Purificada, Recuperada o Cruda %)
        const nivelCodes = osmosis.status?.map(s => s.code) || [];
        const hasNivelPurificada = osmosis.status?.some(s => s.code === 'level_purificada' || s.code === 'electronivel_purificada');
        const hasNivelRecuperada = osmosis.status?.some(s => s.code === 'level_recuperada' || s.code === 'electronivel_recuperada');
        const hasNivelCruda = osmosis.status?.some(s => s.code === 'level_cruda' || s.code === 'electronivel_cruda');
        
        console.log(`[SensorDataV2] Verificando histórico para TIWater ${osmosis.resourceId}:`, {
          hasNivelPurificada,
          hasNivelRecuperada,
          hasNivelCruda,
          nivelCodes: nivelCodes.filter(c => c.includes('nivel') || c.includes('level')),
          statusCount: osmosis.status?.length || 0
        });
        
        // Generar histórico para "Nivel Purificada" si existe (omitido si ?light=1)
        if (!light && hasNivelPurificada) {
          console.log(`[SensorDataV2] Generando histórico para TIWater ${osmosis.resourceId} (Nivel Purificada)`);
          
          try {
            [historicoHora, historicoDiario] = await Promise.all([
              generateNivelHistoricoV2(codigoTienda, osmosis.resourceId, 'Nivel Purificada', null, 'tiwater'),
              generateNivelHistoricoDiarioV2(codigoTienda, osmosis.resourceId, 'Nivel Purificada', 30, 'tiwater')
            ]);
            
            if (historicoHora || historicoDiario) {
              console.log(`📊 [SensorDataV2] Histórico agregado para producto TIWater ${osmosis.resourceId} (Nivel Purificada): ${historicoHora?.hours_with_data?.length || 0} horas, ${historicoDiario?.days_with_data?.length || 0} días`);
            } else {
              console.warn(`⚠️ [SensorDataV2] No se generó histórico para TIWater ${osmosis.resourceId} (Nivel Purificada) - ambos históricos son null`);
            }
          } catch (error) {
            console.error(`[SensorDataV2] Error generando histórico para TIWater ${osmosis.resourceId} (Nivel Purificada):`, error);
          }
        }
        
        // Generar histórico para "Nivel Recuperada" si existe (omitido si ?light=1)
        if (!light && hasNivelRecuperada) {
          console.log(`[SensorDataV2] Generando histórico para TIWater ${osmosis.resourceId} (Nivel Recuperada)`);
          
          try {
            [historicoHoraRecuperada, historicoDiarioRecuperada] = await Promise.all([
              generateNivelHistoricoV2(codigoTienda, osmosis.resourceId, 'Nivel Recuperada', null, 'tiwater'),
              generateNivelHistoricoDiarioV2(codigoTienda, osmosis.resourceId, 'Nivel Recuperada', 30, 'tiwater')
            ]);
            
            if (historicoHoraRecuperada || historicoDiarioRecuperada) {
              console.log(`📊 [SensorDataV2] Histórico agregado para producto TIWater ${osmosis.resourceId} (Nivel Recuperada): ${historicoHoraRecuperada?.hours_with_data?.length || 0} horas, ${historicoDiarioRecuperada?.days_with_data?.length || 0} días`);
            } else {
              console.warn(`⚠️ [SensorDataV2] No se generó histórico para TIWater ${osmosis.resourceId} (Nivel Recuperada) - ambos históricos son null`);
            }
          } catch (error) {
            console.error(`[SensorDataV2] Error generando histórico para TIWater ${osmosis.resourceId} (Nivel Recuperada):`, error);
          }
        }
        
        // Generar histórico para "Nivel Cruda (%)" si existe (omitido si ?light=1)
        if (!light && hasNivelCruda) {
          console.log(`[SensorDataV2] Generando histórico para TIWater ${osmosis.resourceId} (Nivel Cruda)`);
          try {
            [historicoHoraCruda, historicoDiarioCruda] = await Promise.all([
              generateNivelHistoricoV2(codigoTienda, osmosis.resourceId, 'Nivel Cruda (%)', null, 'tiwater'),
              generateNivelHistoricoDiarioV2(codigoTienda, osmosis.resourceId, 'Nivel Cruda (%)', 30, 'tiwater')
            ]);
            if (historicoHoraCruda || historicoDiarioCruda) {
              console.log(`📊 [SensorDataV2] Histórico agregado para producto TIWater ${osmosis.resourceId} (Nivel Cruda): ${historicoHoraCruda?.hours_with_data?.length || 0} horas, ${historicoDiarioCruda?.days_with_data?.length || 0} días`);
            }
          } catch (error) {
            console.error(`[SensorDataV2] Error generando histórico para TIWater ${osmosis.resourceId} (Nivel Cruda):`, error);
          }
        }
        
        if (!light && !hasNivelPurificada && !hasNivelRecuperada && !hasNivelCruda) {
          console.log(`[SensorDataV2] TIWater ${osmosis.resourceId} no tiene datos de nivel para generar histórico`);
        }
      }
      
      return {
        // Tuya: productDbId = products.id (numeric), id/resourceId = device_id
        _id: osmosis.productDbId || matchingProduct?._id || `${productType.toLowerCase()}-${index}`,
        id: osmosis.productDeviceId || osmosis.resourceId || matchingProduct?.id || `${productType.toLowerCase()}-${index}`,
        device_id: osmosis.productDeviceId || osmosis.resourceId || matchingProduct?.device_id || null,
        name: osmosis.name || matchingProduct?.name || defaultName,
        product_type: productType,
        status: osmosis.status || [],
        online: osmosis.online || false,
        lastUpdate: osmosis.lastUpdate,
        source: osmosis.source || matchingProduct?.source || null,
        historico: historicoHora || osmosis.historico || null,
        historico_diario: historicoDiario || osmosis.historico_diario || null,
        historico_recuperada: historicoHoraRecuperada || osmosis.historico_recuperada || null,
        historico_recuperada_diario: historicoDiarioRecuperada || osmosis.historico_recuperada_diario || null,
        historico_cruda: historicoHoraCruda || osmosis.historico_cruda || null,
        historico_cruda_diario: historicoDiarioCruda || osmosis.historico_cruda_diario || null
      };
    }));

    // Get nivel products (from sensor_latest when light, else sensores)
    const nivelProducts = [];
    let nivelResourceIds = [];
    if (light) {
      if (lightLatestRows.length > 0) {
        const nivelRows = lightLatestRows.filter((r) => (r.resourceType || '').toString().toLowerCase() === 'nivel');
        const byRes = new Map();
        for (const r of nivelRows) {
          const rid = (r.resourceId || '').toString().trim();
          if (!rid) continue;
          if (!byRes.has(rid)) byRes.set(rid, r);
        }
        for (const [resourceId, r] of byRes) {
          nivelProducts.push({
            _id: `nivel-${resourceId}`,
            id: resourceId,
            name: `Nivel ${resourceId}`,
            product_type: 'Nivel',
            status: [{ code: 'liquid_level_percent', value: parseFloat(r.value) || 0, label: 'Nivel', unit: '%', timestamp: r.timestamp }],
            online: true,
            historico: null,
            historico_diario: null
          });
        }
      }
      // else: test mode, nivelProducts stay empty, do not query sensores
    } else {
      const distinctNivelesQuery = `
      SELECT DISTINCT m.resourceid
      FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
      WHERE m.codigotienda = $1 
        AND m.resourcetype = 'nivel'
        AND m.resourceid IS NOT NULL
      ORDER BY m.resourceid
    `;
      const nivelesResult = await query(distinctNivelesQuery, [codigoTienda]);
      nivelResourceIds = nivelesResult.rows.map((row) => row.resourceid);
    }

    // Get nivel data for each system with historical data (only when !light)
    for (const resourceId of nivelResourceIds) {
      try {
        // Get latest sensor reading
        const latestNivelQuery = `
          SELECT DISTINCT ON (s.name) 
            s.name, s.value, s.type, m.timestamp, m.meta, m.resourceid, m.resourcetype, m.codigotienda
          FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
          WHERE m.codigotienda = $1 
            AND m.resourcetype = 'nivel'
            AND m.resourceid = $2
            AND s.name = 'liquid_level_percent'
          ORDER BY s.name, m.timestamp DESC
          LIMIT 1
        `;

        const latestResult = await query(latestNivelQuery, [codigoTienda, resourceId]);
        const latestSensor = latestResult.rows[0];

        if (!latestSensor) continue;

        // Generar histórico por hora (día actual) y histórico diario (últimos días); omitido si ?light=1
        let historicoHora = null;
        let historicoDiario = null;
        if (!light) {
          [historicoHora, historicoDiario] = await Promise.all([
            generateNivelHistoricoV2(codigoTienda, resourceId, 'liquid_level_percent'),
            generateNivelHistoricoDiarioV2(codigoTienda, resourceId, 'liquid_level_percent', 30)
          ]);
        }

        const nivelData = {
          _id: `nivel-${resourceId}`,
          id: resourceId,
          name: `Nivel ${resourceId}`,
          product_type: 'Nivel',
          status: [{
            code: 'liquid_level_percent',
            value: parseFloat(latestSensor.value) || 0,
            label: 'Nivel',
            unit: '%',
            timestamp: latestSensor.timestamp
          }],
          online: true,
          historico: historicoHora || null,
          historico_diario: historicoDiario || null // Histórico agrupado por día
        };

        if (historicoHora) {
          console.log(`📊 [SensorDataV2] Histórico por hora agregado para producto Nivel ${resourceId}: ${historicoHora.hours_with_data.length} horas con datos de ${historicoHora.total_logs} registros acumulados`);
        }
        if (historicoDiario) {
          console.log(`📊 [SensorDataV2] Histórico diario agregado para producto Nivel ${resourceId}: ${historicoDiario.days_with_data.length} días con datos de ${historicoDiario.total_logs} registros acumulados`);
        }
        if (!historicoHora && !historicoDiario) {
          console.warn(`⚠️ [SensorDataV2] No se pudo generar histórico para producto Nivel ${resourceId}`);
        }

        nivelProducts.push(nivelData);
      } catch (error) {
        console.error(`[SensorDataV2] Error getting nivel ${resourceId}:`, error);
      }
    }

    // Get metricas (from sensor_latest when light, else sensores)
    const metricaProducts = [];
    if (light) {
      if (lightLatestRows.length > 0) {
        const metricaRows = lightLatestRows.filter((r) => (r.resourceType || '').toString().toLowerCase() === 'metrica');
        const byRes = new Map();
        for (const r of metricaRows) {
          const rid = (r.resourceId || '').toString().trim();
          if (!rid) continue;
          if (!byRes.has(rid)) byRes.set(rid, r);
        }
        for (const [resourceId, r] of byRes) {
          metricaProducts.push({
            _id: `metrica-${resourceId}`,
            id: resourceId,
            name: r.name || `Métrica ${resourceId}`,
            product_type: 'Metrica',
            status: [{ code: 'liquid_level_percent', value: parseFloat(r.value) || 0, label: r.name || 'Nivel', unit: '%', timestamp: r.timestamp }],
            online: true
          });
        }
      }
      // else: test mode, metricaProducts stay empty, do not query sensores
    } else {
      const distinctMetricasQuery = `
      SELECT DISTINCT m.resourceid
      FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
      WHERE m.codigotienda = $1 
        AND m.resourcetype = 'metrica'
        AND m.resourceid IS NOT NULL
      ORDER BY m.resourceid
    `;
      const metricasResult = await query(distinctMetricasQuery, [codigoTienda]);
      const metricaResourceIds = metricasResult.rows.map((row) => row.resourceid);
      for (const resourceId of metricaResourceIds) {
        try {
          const latestMetricaQuery = `
          SELECT DISTINCT ON (s.name) 
            s.name, s.value, s.type, m.timestamp, m.meta, m.resourceid, m.resourcetype, m.codigotienda
          FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
          WHERE m.codigotienda = $1 
            AND m.resourcetype = 'metrica'
            AND m.resourceid = $2
            AND s.name = 'liquid_level_percent'
          ORDER BY s.name, m.timestamp DESC
          LIMIT 1
        `;
          const latestResult = await query(latestMetricaQuery, [codigoTienda, resourceId]);
          const latestSensor = latestResult.rows[0];
          if (!latestSensor) continue;
          metricaProducts.push({
            _id: `metrica-${resourceId}`,
            id: resourceId,
            name: latestSensor.name || `Métrica ${resourceId}`,
            product_type: 'Metrica',
            status: [{ code: 'liquid_level_percent', value: parseFloat(latestSensor.value) || 0, label: latestSensor.name || 'Nivel', unit: '%', timestamp: latestSensor.timestamp }],
            online: true
          });
        } catch (error) {
          console.error(`[SensorDataV2] Error getting metrica ${resourceId}:`, error);
        }
      }
    }

    // Combine all products
    if (tuyaEnrichment.tuyaProductos?.length) {
      for (const p of tuyaEnrichment.tuyaProductos) {
        const t = (p.product_type || '').toString();
        if (t === 'Nivel') nivelProducts.push(p);
      }
    }

    const allProductos = [
      ...productos.filter((p) => p.product_type !== 'Osmosis' && p.product_type !== 'Nivel' && p.product_type !== 'Metrica'),
      ...osmosisProducts,
      ...nivelProducts,
      ...metricaProducts
    ];

    // Determine if punto is online using same logic as puntoventa v2 list:
    // online = any row in sensor_latest for this codigo_tienda with (updated_at OR timestamp) within 5 minutes
    const now = Date.now();
    const ONLINE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes
    const thresholdTime = new Date(now - ONLINE_THRESHOLD_MS);

    let isOnline = false;
    let latestSensorTimestamp = null;

    try {
      // Same rule as getPuntosVentaV2: sensor_latest (updated_at >= threshold OR "timestamp" >= threshold)
      const onlineQuery = `
        SELECT 1 FROM sensor_latest
        WHERE UPPER(TRIM(codigo_tienda)) = $1
          AND (updated_at >= $2 OR "timestamp" >= $2)
        LIMIT 1
      `;
      const onlineResult = await query(onlineQuery, [codigoTiendaNorm, thresholdTime]);
      if (onlineResult.rows && onlineResult.rows.length > 0) {
        isOnline = true;
      }

      // Last reading timestamp from sensor_latest (same as list's last_reading_at: MAX(updated_at))
      const lastUpdQuery = `
        SELECT MAX(updated_at) AS last_updated FROM sensor_latest
        WHERE UPPER(TRIM(codigo_tienda)) = $1
      `;
      const lastUpdResult = await query(lastUpdQuery, [codigoTiendaNorm]);
      if (lastUpdResult.rows?.[0]?.last_updated) {
        latestSensorTimestamp = lastUpdResult.rows[0].last_updated;
      }
    } catch (err) {
      // If sensor_latest missing or fails, fall back to previous logic (light: lightLatestRows; else: sensores)
      try {
        if (light && lightLatestRows.length > 0) {
          const tsList = lightLatestRows.map((r) => r.timestamp || r.updated_at).filter(Boolean);
          if (tsList.length > 0) {
            latestSensorTimestamp = tsList.reduce((a, b) => (new Date(a) > new Date(b) ? a : b));
            const timestampMs = new Date(latestSensorTimestamp).getTime();
            isOnline = (now - timestampMs) <= ONLINE_THRESHOLD_MS;
          }
        } else {
          const latestSensorQuery = `
            SELECT MAX(m.timestamp) AS latest_timestamp FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
            WHERE UPPER(TRIM(m.codigotienda)) = UPPER(TRIM($1))
              AND m.timestamp IS NOT NULL AND m.timestamp > NOW() - INTERVAL '1 day'
          `;
          const latestResult = await query(latestSensorQuery, [codigoTiendaNorm]);
          if (latestResult.rows?.[0]?.latest_timestamp) {
            latestSensorTimestamp = latestResult.rows[0].latest_timestamp;
            isOnline = (now - new Date(latestSensorTimestamp).getTime()) <= ONLINE_THRESHOLD_MS;
          }
        }
      } catch (fallbackErr) {
        const tieneControladorOnline = punto.controladores?.some(
          (ctrl) => ctrl.last_time_active && (now - ctrl.last_time_active * 1000 <= 7 * 60 * 1000)
        );
        const tieneOsmosisOnline = osmosisSystems.some((osmosis) => osmosis.online);
        isOnline = tieneControladorOnline || tieneOsmosisOnline;
      }
    }

    const safePunto = {
      ...punto.toObject(),
      productos: allProductos,
      osmosisSystems,
      externalMeters: externalEnrichment.externalMeters || [],
      online: tuyaEnrichment.source_type === 'tuya'
        ? tuyaEnrichment.onlineFromTuya
        : tuyaEnrichment.source_type === 'external'
          ? (isOnline || externalEnrichment.onlineFromExternal)
          : (isOnline || tuyaEnrichment.onlineFromTuya || externalEnrichment.onlineFromExternal),
      source_type: tuyaEnrichment.source_type,
      latestSensorTimestamp: latestSensorTimestamp || undefined
    };

    res.json({
      success: true,
      data: safePunto
    });

  } catch (error) {
    console.error('[SensorDataV2] Error getting punto venta detalle:', error);
    res.status(500).json({
      success: false,
      message: 'Error getting punto de venta detail',
      error: error.message
    });
  }
};

function intervalSeconds(interval) {
  const match = String(interval || '1 hour').trim().match(/^(\d+)\s*(second|seconds|minute|minutes|hour|hours|day|days)$/i);
  if (!match) return 3600;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit.startsWith('second')) return amount;
  if (unit.startsWith('minute')) return amount * 60;
  if (unit.startsWith('hour')) return amount * 3600;
  return amount * 86400;
}

/**
 * Get sensor time series data for charts
 */
export const getSensorTimeSeries = async (req, res) => {
  try {
    const { codigoTienda, resourceId, sensorName, startDate, endDate, interval = '1 hour', resourceType } = req.query;
    const seriesResource = String(resourceType || 'osmosis').toLowerCase();
    const anyResource = seriesResource === 'any';

    if (!codigoTienda || !sensorName) {
      return res.status(400).json({
        success: false,
        message: 'codigoTienda and sensorName are required'
      });
    }

    const bucketSeconds = intervalSeconds(interval);
    let timeSeriesQuery = `
      SELECT 
        to_timestamp(floor(extract(epoch from m.timestamp) / $1) * $1) AS time_bucket,
        AVG(s.value) AS avg_value,
        MIN(s.value) AS min_value,
        MAX(s.value) AS max_value,
        COUNT(*) AS count
      FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
      WHERE UPPER(TRIM(m.codigotienda)) = $2
        AND (LOWER(s.name) = LOWER($3) OR LOWER(s.type) = LOWER($3))
    `;

    const params = [bucketSeconds, codigoTienda.toUpperCase(), sensorName];
    let paramIndex = 4;
    if (!anyResource) {
      timeSeriesQuery += ` AND LOWER(COALESCE(m.resourcetype, '')) = $${paramIndex}`;
      params.push(seriesResource);
      paramIndex += 1;
    }

    if (resourceId) {
      timeSeriesQuery += ` AND m.resourceid = $${paramIndex}`;
      params.push(resourceId);
      paramIndex++;
    }

    if (startDate) {
      timeSeriesQuery += ` AND m.timestamp >= $${paramIndex}`;
      params.push(new Date(startDate));
      paramIndex++;
    }

    if (endDate) {
      timeSeriesQuery += ` AND m.timestamp <= $${paramIndex}`;
      params.push(new Date(endDate));
      paramIndex++;
    }

    timeSeriesQuery += `
      GROUP BY time_bucket
      ORDER BY time_bucket DESC
      LIMIT 1000
    `;

    const result = await query(timeSeriesQuery, params);

    res.json({
      success: true,
      data: result.rows,
      count: result.rows.length
    });

  } catch (error) {
    console.error('[SensorDataV2] Error getting time series:', error);
    res.status(500).json({
      success: false,
      message: 'Error getting sensor time series',
      error: error.message
    });
  }
};

/**
 * Get latest tiwater sensor data for a punto de venta
 * Returns all sensor readings from the most recent MQTT message
 */
export const getTiwaterSensorData = async (req, res) => {
  try {
    const { codigoTienda } = req.query;

    if (!codigoTienda) {
      return res.status(400).json({
        success: false,
        message: 'codigoTienda is required'
      });
    }

    // Get latest timestamp for this codigo_tienda
    const latestTimestampQuery = `
      SELECT MAX(m.timestamp) AS latest_timestamp
      FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
      WHERE m.codigotienda = $1
        AND m.resourcetype = 'tiwater'
    `;

    const timestampResult = await query(latestTimestampQuery, [codigoTienda.toUpperCase()]);
    const latestTimestamp = timestampResult.rows[0]?.latest_timestamp;

    if (!latestTimestamp) {
      return res.json({
        success: true,
        data: buildDefaultTiwaterSensorData(codigoTienda),
        message: 'No sensor data found for this punto de venta; returning defaults'
      });
    }

    // Get all sensor readings from the latest timestamp
    const sensorsQuery = `
      SELECT 
        s.name, s.value, s.type, m.timestamp, m.meta
      FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
      WHERE m.codigotienda = $1
        AND m.resourcetype = 'tiwater'
        AND m.timestamp = $2
      ORDER BY s.name
    `;

    const sensorsResult = await query(sensorsQuery, [codigoTienda.toUpperCase(), latestTimestamp]);
    const sensors = sensorsResult.rows || [];

    // Organize data by sensor type
    const sensorData = {
      codigoTienda: codigoTienda.toUpperCase(),
      timestamp: latestTimestamp,
      online: true, // Consider online if we have recent data
      // Caudales
      caudales: {
        purificada: null,
        recuperacion: null,
        rechazo: null,
        cruda: null,
        cruda_lmin: null
      },
      // Niveles
      niveles: {
        purificada_absoluto: null,
        purificada_porcentaje: null,
        cruda_absoluto: null,
        cruda_porcentaje: null
      },
      // Acumulados
      acumulados: {
        cruda: null
      },
      // Presiones
      presiones: {
        co2: null
      },
      // Sistema
      sistema: {
        eficiencia: null,
        vida: null
      },
      // Corrientes
      corrientes: {
        ch1: null,
        ch2: null,
        ch3: null,
        ch4: null,
        total: null
      },
      // Raw data for reference
      raw: {}
    };

    // Map sensor values (use type for mapping; name in DB can be display name e.g. "Nivel Recuperada")
    sensors.forEach(sensor => {
      const value = parseFloat(sensor.value);
      const key = sensor.type || sensor.name;
      sensorData.raw[sensor.name] = value;
      if (sensor.type && sensor.type !== sensor.name) sensorData.raw[sensor.type] = value;

      switch (key) {
        case 'flujo_produccion':
          sensorData.caudales.purificada = value;
          break;
        case 'flujo_recuperacion':
          sensorData.caudales.recuperacion = value;
          break;
        case 'flujo_rechazo':
          sensorData.caudales.rechazo = value;
          break;
        case 'caudal_cruda':
          sensorData.caudales.cruda = value;
          break;
        case 'caudal_cruda_lmin':
          sensorData.caudales.cruda_lmin = value;
          break;
        case 'nivel_purificada':
        case 'nivel_purificada_absoluto':
          sensorData.niveles.purificada_absoluto = value;
          break;
        case 'electronivel_purificada':
        case 'level_purificada':
          sensorData.niveles.purificada_porcentaje = value;
          break;
        case 'nivel_cruda':
        case 'nivel_cruda_absoluto':
          sensorData.niveles.cruda_absoluto = value;
          break;
        case 'electronivel_cruda':
        case 'level_cruda':
        case 'electronivel_recuperada':
          sensorData.niveles.cruda_porcentaje = value;
          break;
        case 'acumulado_cruda':
          sensorData.acumulados.cruda = value;
          break;
        case 'presion_co2':
          sensorData.presiones.co2 = value;
          break;
        case 'eficiencia':
          sensorData.sistema.eficiencia = value;
          break;
        case 'vida':
          sensorData.sistema.vida = value;
          break;
        case 'corriente_ch1':
          sensorData.corrientes.ch1 = value;
          break;
        case 'corriente_ch2':
          sensorData.corrientes.ch2 = value;
          break;
        case 'corriente_ch3':
          sensorData.corrientes.ch3 = value;
          break;
        case 'corriente_ch4':
          sensorData.corrientes.ch4 = value;
          break;
        case 'corriente_total':
          sensorData.corrientes.total = value;
          break;
      }
    });

    // Check if data is recent (within 5 minutes)
    const now = new Date();
    const dataTime = new Date(latestTimestamp);
    sensorData.online = (now - dataTime) < 5 * 60 * 1000;

    res.json({
      success: true,
      data: sensorData
    });

  } catch (error) {
    console.error('[SensorDataV2] Error getting tiwater sensor data:', error);
    res.status(500).json({
      success: false,
      message: 'Error getting tiwater sensor data',
      error: error.message
    });
  }
};

/**
 * Helper function to get unit for sensor
 */
function getUnitForSensor(sensorName) {
  if (!sensorName) return '';
  
  const units = {
    // Flujos
    'flujo_produccion': 'L/min',
    'flowrate_speed_1': 'L/min',
    'flujo_rechazo': 'L/min',
    'flowrate_speed_2': 'L/min',
    'flujo_recuperacion': 'L/min',
    'flowrate_recuperacion': 'L/min',
    // TDS
    'tds': 'ppm',
    'tds_out': 'ppm',
    // Niveles (porcentajes)
    'electronivel_purificada': '%',
    'level_purificada': '%',
    'electronivel_recuperada': '%',
    'level_recuperada': '%',
    'electronivel_cruda': '%',
    'level_cruda': '%',
    // Niveles (absolutos)
    'nivel_purificada': 'mm',
    'nivel_purificada_absoluto': 'mm',
    'nivel_cruda': 'mm',
    'nivel_cruda_absoluto': 'mm',
    // Caudales
    'caudal_cruda': 'L/min',
    'caudal_cruda_lmin': 'L/min',
    'Caudal Cruda': 'L/min',
    'Caudal Cruda (L/min)': 'L/min',
    // Acumulados
    'acumulado_cruda': 'L',
    'Acumulado Cruda': 'L',
    // Presiones
    'presion_co2': 'PSI',
    'Presión CO2': 'PSI',
    'presion_in': 'PSI',
    'pressure_in': 'PSI',
    'Presión Entrada': 'PSI',
    'presion_out': 'PSI',
    'pressure_out': 'PSI',
    'Presión Salida': 'PSI',
    // Sistema
    'eficiencia': '%',
    'Eficiencia': '%',
    'vida': 'días',
    'Vida': 'días',
    'Vida del Sistema': 'días',
    // Corrientes
    'corriente_ch1': 'A',
    'Corriente Canal 1': 'A',
    'corriente_ch2': 'A',
    'Corriente Canal 2': 'A',
    'corriente_ch3': 'A',
    'Corriente Canal 3': 'A',
    'corriente_ch4': 'A',
    'Corriente Canal 4': 'A',
    'corriente_total': 'A',
    'Corriente Total': 'A'
  };
  
  // Try exact match first
  if (units[sensorName]) {
    return units[sensorName];
  }
  
  // Try case-insensitive match
  const lowerName = sensorName.toLowerCase();
  for (const [key, value] of Object.entries(units)) {
    if (key.toLowerCase() === lowerName) {
      return value;
    }
  }
  
  return '';
}

/** Evaluate sensor value against metric rules; returns 'normal' | 'preventivo' | 'critico' */
function evaluateLevelFromRules(value, rules) {
  const out = evaluateLevelFromRulesWithDetail(value, rules);
  return out ? out.level : 'normal';
}

/** Same as above but returns { level, matchedRule } for tooltip (metric_status_detail). */
function evaluateLevelFromRulesWithDetail(value, rules) {
  if (value == null || Number.isNaN(Number(value))) return { level: 'critico', matchedRule: null };
  const rulesArr = Array.isArray(rules) ? rules : [];
  if (rulesArr.length === 0) return { level: 'normal', matchedRule: null };

  const v = Number(value);
  for (const rule of rulesArr) {
    const min = rule.min != null ? Number(rule.min) : null;
    const max = rule.max != null ? Number(rule.max) : null;
    const inRange = (min === null || v >= min) && (max === null || v <= max);
    if (!inRange) continue;

    let level = 'normal';
    const s = (rule.severity || '').toLowerCase();
    if (s === 'critico') level = 'critico';
    else if (s === 'preventivo') level = 'preventivo';
    else if (s === 'normal') level = 'normal';
    else {
      const label = (rule.label || '').toLowerCase();
      if (label.includes('critico') || label.includes('crítico') || label.includes('correctivo') || label.includes('danger') || label.includes('peligro') || label.includes('muy bajo') || label.includes('urgente')) level = 'critico';
      else if (label.includes('preventivo') || label.includes('warning') || label.includes('advertencia') || label.includes('precaucion') || label.includes('bajo') || label.includes('nivel bajo')) level = 'preventivo';
      else if (label.includes('normal') || label.includes('ok') || label.includes('óptimo') || label.includes('optimo') || label.includes('buen') || label.includes('buen estado')) level = 'normal';
      else level = 'preventivo';
    }
    return { level, matchedRule: rule };
  }
  return { level: 'normal', matchedRule: null };
}

/** Get numeric min/max from a rule (supports min/max or min_value/max_value). */
function ruleMinMax(rule) {
  const min = rule.min != null ? Number(rule.min) : (rule.min_value != null ? Number(rule.min_value) : null);
  const max = rule.max != null ? Number(rule.max) : (rule.max_value != null ? Number(rule.max_value) : null);
  return { min: Number.isNaN(min) ? null : min, max: Number.isNaN(max) ? null : max };
}

/** Get the normal rule's min/max from metric rules (punto or region metrics). Returns { min, max } for tooltip compare value. */
function getNormalRuleMinMax(rules) {
  const rulesArr = Array.isArray(rules) ? rules : [];
  let fallbackByHighestMin = null; // rule with highest min (typical "normal" lower bound for level metrics)
  for (const rule of rulesArr) {
    const { min, max } = ruleMinMax(rule);
    const s = (rule.severity || '').toLowerCase();
    const label = (rule.label || '').toLowerCase();
    const isNormal = s === 'normal' || label.includes('normal') || label.includes('ok') || label.includes('óptimo') || label.includes('optimo') || label.includes('buen') || label.includes('buen estado');
    if (isNormal) return { min, max };
    if (min != null && (fallbackByHighestMin == null || min > fallbackByHighestMin.min)) {
      fallbackByHighestMin = { min, max };
    }
  }
  return fallbackByHighestMin || { min: null, max: null };
}

/** Build a short hint from metric rules for "to be back in normal" (e.g. "value should be ≥ 70"). */
function getNormalRuleHint(rules) {
  const rulesArr = Array.isArray(rules) ? rules : [];
  for (const rule of rulesArr) {
    const s = (rule.severity || '').toLowerCase();
    const label = (rule.label || '').toLowerCase();
    const isNormal = s === 'normal' || label.includes('normal') || label.includes('ok') || label.includes('óptimo') || label.includes('optimo') || label.includes('buen');
    if (!isNormal) continue;
    const { min, max } = ruleMinMax(rule);
    if (min != null && max != null) return `Debe estar entre ${min} y ${max}`;
    if (min != null) return `Debe ser ≥ ${min} para estar en normal`;
    if (max != null) return `Debe ser ≤ ${max} para estar en normal`;
  }
  return null;
}

/** Check if metric applies to nivel purificada (water level, not flow). Do not match flujo_produccion so we use level rules, not production rules. */
function isNivelPurificadaMetric(m) {
  const mt = (m.metric_type || '').toLowerCase().replace(/\s+/g, '_');
  const st = (m.sensor_type || '').toLowerCase();
  const mn = (m.metric_name || '').toLowerCase();
  return mt === 'nivel_agua_purificada' || (mn.includes('purificada') && mn.includes('nivel'))
    || st === 'nivel_purificada' || st === 'electronivel_purificada' || st === 'level_purificada';
}

/** Check if metric applies to nivel cruda (metric_type, sensor_type, or metric_name) */
function isNivelCrudaMetric(m) {
  const mt = (m.metric_type || '').toLowerCase().replace(/\s+/g, '_');
  const st = (m.sensor_type || '').toLowerCase();
  const mn = (m.metric_name || '').toLowerCase();
  return mt === 'nivel_agua_cruda' || (mn.includes('cruda') && mn.includes('nivel'))
    || st === 'nivel_cruda' || st === 'electronivel_cruda' || st === 'level_cruda' || st === 'caudal_cruda';
}

/**
 * Get global metrics for Main Dashboard V2 (summary of all puntos de venta).
 * Flow: 1) Get all PVs with latest sensor data 2) Get metrics by punto venta
 * 3) Map PV sensors evaluating metrics 4) Aggregate for dashboard 5) Return
 * @route   GET /api/v2.0/dashboard/global-metrics
 * @access  Private
 */
export const getMainDashboardV2Metrics = async (req, res) => {
  try {
    const PuntoVentaModel = (await import('../models/postgres/puntoVenta.model.js')).default;
    const MetricModel = (await import('../models/postgres/metric.model.js')).default;

    // 1. Get all puntos venta
    const puntosPG = await PuntoVentaModel.find({}, { limit: 1000, offset: 0 });
    const puntosVentaCount = puntosPG.length;

    if (puntosVentaCount === 0) {
      return res.json({
        puntosVentaCount: 0,
        productionSum: 0,
        rechazoSum: 0,
        eficienciaAvg: null,
        nivelPurificadaAvg: null,
        nivelCrudaAvg: null,
        byLevel: {
          nivelPurificada: { normal: 0, preventivo: 0, critico: 0 },
          nivelCruda: { normal: 0, preventivo: 0, critico: 0 },
        },
        perPvMetrics: [],
      });
    }

    // 1b. Get latest sensor data per codigotienda
    const latestSensorsQuery = `
      SELECT DISTINCT ON (UPPER(TRIM(m.codigotienda)), COALESCE(NULLIF(TRIM(s.type), ''), s.name))
        UPPER(TRIM(m.codigotienda)) AS codigotienda,
        s.type,
        s.name,
        s.value
      FROM sensores s INNER JOIN sensores_message m ON s.sensores_message_id = m.id
      WHERE (
        s.type IN (
          'flujo_produccion', 'flujo_rechazo', 'eficiencia',
          'electronivel_purificada', 'electronivel_cruda', 'electronivel_recuperada',
          'level_purificada', 'level_cruda',
          'nivel_purificada', 'nivel_cruda',
          'liquid_level_percent', 'water_level'
        )
        OR s.name IN ('Nivel Purificada', 'Nivel Cruda (%)', 'Nivel Purificada (absoluto)', 'Nivel Cruda (absoluto)', 'Nivel Recuperada')
      )
        AND m.codigotienda IS NOT NULL
        AND TRIM(m.codigotienda) != ''
      ORDER BY UPPER(TRIM(m.codigotienda)), COALESCE(NULLIF(TRIM(s.type), ''), s.name),
        COALESCE(m.timestamp, m.createdat) DESC NULLS LAST
    `;
    const { rows: latestRows } = await query(latestSensorsQuery);
    console.log(`[getMainDashboardV2Metrics] Sensores raw rows: ${latestRows?.length ?? 0}`);

    const perPvSensors = new Map();
    for (const row of latestRows) {
      const codigo = (row.codigotienda || '').toString().trim().toUpperCase();
      if (!codigo) continue;
      if (!perPvSensors.has(codigo)) perPvSensors.set(codigo, {});
      const v = parseFloat(row.value);
      if (Number.isNaN(v)) continue;
      const type = (row.type || '').toString().trim();
      const name = (row.name || '').toString().trim();
      if (type === 'flujo_produccion') perPvSensors.get(codigo).flujo_produccion = v;
      else if (type === 'flujo_rechazo') perPvSensors.get(codigo).flujo_rechazo = v;
      else if (type === 'eficiencia') perPvSensors.get(codigo).eficiencia = v;
      else if (type === 'electronivel_purificada' || type === 'level_purificada' || name === 'Nivel Purificada') {
        const p = perPvSensors.get(codigo);
        if (p.nivelPurificada == null) p.nivelPurificada = v;
      } else if (type === 'nivel_purificada' && v >= 0 && v <= 100) {
        const p = perPvSensors.get(codigo);
        if (p.nivelPurificada == null) p.nivelPurificada = v;
      } else if (type === 'electronivel_cruda' || type === 'level_cruda' || type === 'electronivel_recuperada' || name === 'Nivel Cruda (%)' || name === 'Nivel Recuperada') {
        const p = perPvSensors.get(codigo);
        if (p.nivelCruda == null) p.nivelCruda = v;
      } else if (type === 'nivel_cruda' && v >= 0 && v <= 100) {
        const p = perPvSensors.get(codigo);
        if (p.nivelCruda == null) p.nivelCruda = v;
      } else if (type === 'liquid_level_percent' || type === 'water_level') {
        const p = perPvSensors.get(codigo);
        if (p.nivelPurificada == null) p.nivelPurificada = v;
        if (p.nivelCruda == null) p.nivelCruda = v;
      }
    }

    for (const [codigo, sensors] of perPvSensors) {
      console.log(`[getMainDashboardV2Metrics] Sensors by codigo ${codigo}:`, {
        flujo_produccion: sensors.flujo_produccion,
        flujo_rechazo: sensors.flujo_rechazo,
        eficiencia: sensors.eficiencia,
        nivelPurificada: sensors.nivelPurificada,
        nivelCruda: sensors.nivelCruda,
      });
    }

    // 2. Get metrics by punto venta (all enabled metrics for all PVs in one query)
    const metricsByPv = new Map();
    const pvIds = puntosPG.map((pv) => parseInt(pv.id, 10)).filter((id) => !isNaN(id));
    if (pvIds.length > 0) {
      try {
        const { rows: metricsRows } = await query(
          `SELECT * FROM metrics WHERE enabled = true AND punto_venta_id = ANY($1::int[]) ORDER BY punto_venta_id, display_order ASC, createdat DESC`,
          [pvIds]
        );
        for (const row of metricsRows || []) {
          const pvId = row.punto_venta_id ? parseInt(row.punto_venta_id, 10) : null;
          if (pvId == null) continue;
          const metric = MetricModel.parseRow ? MetricModel.parseRow(row) : row;
          if (!metricsByPv.has(pvId)) metricsByPv.set(pvId, []);
          metricsByPv.get(pvId).push(metric);
        }
      } catch (err) {
        console.warn('[getMainDashboardV2Metrics] Error fetching metrics:', err.message);
      }
    }
    for (const [pvId, metrics] of metricsByPv) {
      const nivelMetrics = metrics.filter((m) => isNivelPurificadaMetric(m) || isNivelCrudaMetric(m));
      if (nivelMetrics.length > 0) {
        console.log(`[getMainDashboardV2Metrics] Metrics for PV ${pvId}:`, nivelMetrics.map((m) => ({ metric_type: m.metric_type, sensor_type: m.sensor_type, rulesCount: m.rules?.length ?? 0 })));
      }
    }

    let productionSum = 0;
    let rechazoSum = 0;
    const eficiencias = [];
    const nivelesPurificada = [];
    const nivelesCruda = [];
    const byLevel = {
      nivelPurificada: { normal: 0, preventivo: 0, critico: 0 },
      nivelCruda: { normal: 0, preventivo: 0, critico: 0 },
    };
    const debugPerPv = []; // Temporary: remove after debugging
    const perPvMetrics = []; // Per-PV values for nivel/produccion/rechazo/eficiencia charts

    // 3–4. Map every PV: evaluate sensors against metrics, push into aggregates
    for (const pv of puntosPG) {
      const codigo = (pv.codigo_tienda || pv.code || '').toString().trim().toUpperCase();
      if (!codigo) continue;
      const pvId = parseInt(pv.id, 10);
      const sensors = perPvSensors.get(codigo) || {};
      const metrics = metricsByPv.get(pvId) || [];
      const hasSensors = Object.keys(sensors).length > 0;
      console.log(`[getMainDashboardV2Metrics] PV ${pvId} "${pv.name}" codigo=${codigo} sensorsMatch=${hasSensors} nivelPurificada=${sensors.nivelPurificada ?? '—'} nivelCruda=${sensors.nivelCruda ?? '—'} metricsCount=${metrics.length}`);

      // Production, rechazo, eficiencia: sum/avg from sensors (no metric evaluation needed)
      if (sensors.flujo_produccion != null) productionSum += sensors.flujo_produccion;
      if (sensors.flujo_rechazo != null) rechazoSum += sensors.flujo_rechazo;
      if (sensors.eficiencia != null) eficiencias.push(sensors.eficiencia);

      // Nivel purificada: evaluate against PV metrics; if no metrics, default normal
      const purifMetric = metrics.find(isNivelPurificadaMetric);
      let nivelPurificadaLevel = null;
      if (sensors.nivelPurificada != null) {
        nivelesPurificada.push(sensors.nivelPurificada);
        nivelPurificadaLevel = purifMetric ? evaluateLevelFromRules(sensors.nivelPurificada, purifMetric.rules) : 'normal';
        byLevel.nivelPurificada[nivelPurificadaLevel] += 1;
      } else if (purifMetric) {
        nivelPurificadaLevel = 'critico';
        byLevel.nivelPurificada.critico += 1; // has metric but no data
      } else {
        nivelPurificadaLevel = 'normal';
        byLevel.nivelPurificada.normal += 1; // no metrics = default normal
      }

      // Nivel cruda: same
      const crudaMetric = metrics.find(isNivelCrudaMetric);
      let nivelCrudaLevel = null;
      if (sensors.nivelCruda != null) {
        nivelesCruda.push(sensors.nivelCruda);
        nivelCrudaLevel = crudaMetric ? evaluateLevelFromRules(sensors.nivelCruda, crudaMetric.rules) : 'normal';
        byLevel.nivelCruda[nivelCrudaLevel] += 1;
      } else if (crudaMetric) {
        nivelCrudaLevel = 'critico';
        byLevel.nivelCruda.critico += 1;
      } else {
        nivelCrudaLevel = 'normal';
        byLevel.nivelCruda.normal += 1;
      }

      const produccion = sensors.flujo_produccion ?? null;
      const rechazo = sensors.flujo_rechazo ?? null;
      const eficiencia = sensors.eficiencia ?? null;

      debugPerPv.push({
        pvId,
        name: pv.name,
        codigo,
        nivelPurificada: sensors.nivelPurificada ?? null,
        hasPurifMetric: !!purifMetric,
        purifRules: purifMetric?.rules ?? null,
        nivelPurificadaLevel: nivelPurificadaLevel ?? (purifMetric ? 'critico (no data)' : 'normal'),
        nivelCruda: sensors.nivelCruda ?? null,
        hasCrudaMetric: !!crudaMetric,
        crudaRules: crudaMetric?.rules ?? null,
        nivelCrudaLevel: nivelCrudaLevel ?? (crudaMetric ? 'critico (no data)' : 'normal'),
      });

      perPvMetrics.push({
        pvId: String(pvId),
        name: pv.name || `PV ${pvId}`,
        codigo,
        nivelPurificada: sensors.nivelPurificada != null ? Math.round(sensors.nivelPurificada * 10) / 10 : null,
        nivelCruda: sensors.nivelCruda != null ? Math.round(sensors.nivelCruda * 10) / 10 : null,
        nivelPurificadaLevel: nivelPurificadaLevel ?? null,
        nivelCrudaLevel: nivelCrudaLevel ?? null,
        produccion: produccion != null ? Math.round(produccion * 10) / 10 : null,
        rechazo: rechazo != null ? Math.round(rechazo * 10) / 10 : null,
        eficiencia: eficiencia != null ? Math.round(eficiencia * 10) / 10 : null,
      });
    }

    const eficienciaAvg = eficiencias.length > 0 ? eficiencias.reduce((a, b) => a + b, 0) / eficiencias.length : null;
    const nivelPurificadaAvg = nivelesPurificada.length > 0 ? nivelesPurificada.reduce((a, b) => a + b, 0) / nivelesPurificada.length : null;
    const nivelCrudaAvg = nivelesCruda.length > 0 ? nivelesCruda.reduce((a, b) => a + b, 0) / nivelesCruda.length : null;

    res.json({
      puntosVentaCount,
      productionSum: Math.round(productionSum * 10) / 10,
      rechazoSum: Math.round(rechazoSum * 10) / 10,
      eficienciaAvg: eficienciaAvg != null ? Math.round(eficienciaAvg * 10) / 10 : null,
      nivelPurificadaAvg: nivelPurificadaAvg != null ? Math.round(nivelPurificadaAvg * 10) / 10 : null,
      nivelCrudaAvg: nivelCrudaAvg != null ? Math.round(nivelCrudaAvg * 10) / 10 : null,
      byLevel,
      perPvMetrics,
      debug: {
        sensorsCodigos: [...perPvSensors.keys()],
        metricsPvIds: [...metricsByPv.keys()],
        perPv: debugPerPv,
      },
    });
  } catch (error) {
    console.error('[getMainDashboardV2Metrics]', error);
    res.status(500).json({
      message: 'Error al obtener métricas globales del dashboard',
      error: error.message,
    });
  }
};

/**
 * GET /api/v2.0/sensors/latest
 * Returns the most recent value per sensor from sensor_latest (no time-series scan).
 * Query: codigo_tienda (required) — single code or comma-separated list.
 * Single: { codigo_tienda, sensors: [ { type, name, value, timestamp, resourceId, resourceType }, ... ] }
 * Multiple: { [codigo_tienda]: [ ... ], ... }
 */
export async function getSensorLatest(req, res) {
  try {
    const raw = (req.query.codigo_tienda ?? req.query.codigoTienda ?? '').toString().trim();
    if (!raw) {
      return res.status(400).json({ message: 'codigo_tienda (or codigoTienda) is required' });
    }
    const codes = raw.split(',').map((c) => c.trim()).filter(Boolean);
    if (codes.length === 0) {
      return res.status(400).json({ message: 'At least one codigo_tienda is required' });
    }

    if (codes.length === 1) {
      const sensors = await SensorLatestModel.getLatestByCodigoTienda(codes[0]);
      return res.json({ codigo_tienda: codes[0], sensors });
    }
    const byCode = await SensorLatestModel.getLatestByCodigoTiendas(codes);
    return res.json(byCode);
  } catch (error) {
    console.error('[getSensorLatest]', error);
    res.status(500).json({
      message: 'Error al obtener últimos valores de sensores',
      error: error.message,
    });
  }
}

const MENSAJE_SENSOR_TYPE_RE = /^[a-zA-Z0-9_]{1,64}$/;

function parseMensajeDate(value, fallback) {
  if (value == null || String(value).trim() === '') return fallback;
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function readingsToPayload(readings) {
  const payload = {};
  for (const reading of readings) {
    const key = reading.type || reading.name;
    if (!key) continue;
    payload[key] = reading.value;
  }
  return payload;
}

/**
 * GET /api/v2.0/puntoVentas/:id/mensajes
 * Lista los mensajes recibidos del controlador para un punto de venta.
 * Query: start, end, sensor, q, relay, page, limit
 */
export const getPuntoVentaMensajesV2 = async (req, res) => {
  try {
    const { id } = req.params;
    const PuntoVentaModel = (await import('../models/postgres/puntoVenta.model.js')).default;
    let puntoFromPG = null;
    if (/^\d+$/.test(id)) {
      puntoFromPG = await PuntoVentaModel.findById(parseInt(id, 10));
    }
    if (!puntoFromPG) {
      puntoFromPG = await PuntoVentaModel.findByCode(id);
    }
    if (!puntoFromPG) {
      return res.status(404).json({ success: false, message: 'Punto de venta no encontrado' });
    }

    const codigoTienda = String(puntoFromPG.codigo_tienda || puntoFromPG.code || '').trim();
    if (!codigoTienda) {
      return res.status(400).json({ success: false, message: 'El punto de venta no tiene código de tienda' });
    }
    const storeCodes = [...new Set(
      [puntoFromPG.codigo_tienda, puntoFromPG.code, codigoTienda]
        .map((value) => String(value || '').trim())
        .filter(Boolean)
    )];

    const now = new Date();
    const defaultStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const start = parseMensajeDate(req.query.start, defaultStart);
    const end = parseMensajeDate(req.query.end, now);
    if (!start || !end) {
      return res.status(400).json({ success: false, message: 'El rango de fechas no es válido' });
    }
    if (start.getTime() > end.getTime()) {
      return res.status(400).json({ success: false, message: 'La fecha inicial debe ser anterior a la fecha final' });
    }
    const maxRangeMs = 31 * 24 * 60 * 60 * 1000;
    if (end.getTime() - start.getTime() > maxRangeMs) {
      return res.status(400).json({ success: false, message: 'El rango máximo es de 31 días' });
    }

    let page = parseInt(String(req.query.page ?? '1'), 10);
    let limit = parseInt(String(req.query.limit ?? '25'), 10);
    if (Number.isNaN(page) || page < 1) page = 1;
    if (Number.isNaN(limit) || limit < 1) limit = 25;
    limit = Math.min(100, limit);
    const offset = (page - 1) * limit;

    const sensor = req.query.sensor != null ? String(req.query.sensor).trim() : '';
    if (sensor && !MENSAJE_SENSOR_TYPE_RE.test(sensor)) {
      return res.status(400).json({ success: false, message: 'El filtro de dato no es válido' });
    }

    const search = req.query.q != null ? String(req.query.q).trim().slice(0, 80) : '';
    const relayRaw = req.query.relay != null ? String(req.query.relay).trim() : '';
    const relay = relayRaw === '1' || relayRaw === '2' || relayRaw === '3' ? relayRaw : '';
    if (relayRaw && !relay) {
      return res.status(400).json({ success: false, message: 'El filtro de relevador no es válido' });
    }

    const params = [storeCodes, start.toISOString(), end.toISOString()];
    const where = [
      `(
        UPPER(TRIM(m.codigotienda)) = ANY(SELECT UPPER(TRIM(code)) FROM unnest($1::text[]) AS code)
        OR UPPER(TRIM(COALESCE(m.resourceid, ''))) = ANY(SELECT UPPER(TRIM(code)) FROM unnest($1::text[]) AS code)
      )`,
      'COALESCE(m.timestamp, m.createdat) >= $2::timestamptz',
      'COALESCE(m.timestamp, m.createdat) <= $3::timestamptz',
    ];

    if (sensor) {
      params.push(sensor);
      where.push(`EXISTS (
        SELECT 1 FROM sensores s
        WHERE s.sensores_message_id = m.id
          AND (s.type = $${params.length} OR s.name = $${params.length})
      )`);
    }

    if (relay) {
      params.push(`relay_${relay}`);
      where.push(`EXISTS (
        SELECT 1 FROM sensores s
        WHERE s.sensores_message_id = m.id
          AND s.type = $${params.length}
          AND COALESCE(s.value, 0) >= 1
      )`);
    }

    if (search) {
      params.push(`%${search}%`);
      const idx = params.length;
      where.push(`(
        m.resourceid ILIKE $${idx}
        OR COALESCE(m.resourcetype, '') ILIKE $${idx}
        OR COALESCE(m.meta::text, '') ILIKE $${idx}
        OR EXISTS (
          SELECT 1 FROM sensores s
          WHERE s.sensores_message_id = m.id
            AND (
              COALESCE(s.name, '') ILIKE $${idx}
              OR COALESCE(s.type, '') ILIKE $${idx}
              OR COALESCE(s.value::text, '') ILIKE $${idx}
            )
        )
      )`);
    }

    const whereSql = where.join(' AND ');
    const countResult = await query(
      `SELECT COUNT(*)::int AS total FROM sensores_message m WHERE ${whereSql}`,
      params
    );
    const total = countResult.rows?.[0]?.total || 0;

    params.push(limit, offset);
    const listResult = await query(
      `SELECT
         m.id,
         m.timestamp,
         m.createdat,
         m.resourceid,
         m.resourcetype,
         m.meta,
         COALESCE(
           json_agg(
             json_build_object(
               'name', s.name,
               'type', s.type,
               'value', s.value
             )
             ORDER BY s.id
           ) FILTER (WHERE s.id IS NOT NULL),
           '[]'::json
         ) AS readings
       FROM sensores_message m
       LEFT JOIN sensores s ON s.sensores_message_id = m.id
       WHERE ${whereSql}
       GROUP BY m.id
       ORDER BY COALESCE(m.timestamp, m.createdat) DESC, m.id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const typesResult = await query(
      `SELECT DISTINCT s.type
       FROM sensores s
       INNER JOIN sensores_message m ON m.id = s.sensores_message_id
       WHERE (
           UPPER(TRIM(m.codigotienda)) = ANY(SELECT UPPER(TRIM(code)) FROM unnest($1::text[]) AS code)
           OR UPPER(TRIM(COALESCE(m.resourceid, ''))) = ANY(SELECT UPPER(TRIM(code)) FROM unnest($1::text[]) AS code)
         )
         AND COALESCE(m.timestamp, m.createdat) >= $2::timestamptz
         AND COALESCE(m.timestamp, m.createdat) <= $3::timestamptz
         AND s.type IS NOT NULL
       ORDER BY s.type`,
      [storeCodes, start.toISOString(), end.toISOString()]
    );

    const items = (listResult.rows || []).map((row) => {
      const readings = Array.isArray(row.readings) ? row.readings : [];
      const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
      const original = meta.original_payload && typeof meta.original_payload === 'object'
        ? meta.original_payload
        : null;
      const payload = original || readingsToPayload(readings);
      if (!original && Array.isArray(meta.relay_eventos)) payload.relay_eventos = meta.relay_eventos;
      return {
        id: row.id,
        timestamp: row.timestamp,
        received_at: row.createdat,
        resource_id: row.resourceid,
        resource_type: row.resourcetype,
        source: meta.source || null,
        readings,
        payload,
        has_original_payload: Boolean(original),
      };
    });

    return res.json({
      success: true,
      data: {
        codigo_tienda: codigoTienda,
        start: start.toISOString(),
        end: end.toISOString(),
        page,
        limit,
        total,
        sensor_types: (typesResult.rows || []).map((row) => row.type).filter(Boolean),
        items,
      },
    });
  } catch (error) {
    console.error('[getPuntoVentaMensajesV2]', error);
    return res.status(500).json({
      success: false,
      message: 'Error al obtener los mensajes recibidos',
      error: error.message,
    });
  }
};

