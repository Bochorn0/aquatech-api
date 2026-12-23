// src/routes/sensorDataV2.routes.js
// Routes for v2.0 API endpoints using PostgreSQL

import express from 'express';
import {
  getMainDashboardV2Metrics,
  getOsmosisSystemByPuntoVenta,
  getPuntoVentaDetalleV2,
  getPuntoVentaHistoricoV2,
  getPuntoVentaMensajesV2,
  getPuntosVentaV2,
  getSensorLatest,
  getSensorTimeSeries,
  getTiwaterSensorData
} from '../controllers/sensorDataV2.controller.js';

const router = express.Router();

// Request timeout for detalle so we return 503 instead of gateway 502 when DB pool is congested
const DETALLE_TIMEOUT_MS = parseInt(process.env.PUNTO_VENTA_DETALLE_TIMEOUT_MS || '25000', 10);
const detalleTimeoutMiddleware = (req, res, next) => {
  const timer = setTimeout(() => {
    if (!res.headersSent) {
      console.warn('[SensorDataV2] getPuntoVentaDetalleV2 request timeout – returning 503', { id: req.params.id });
      res.set('Retry-After', '10');
      res.status(503).json({
        success: false,
        message: 'Servicio temporalmente ocupado. Reintente en unos segundos.'
      });
    }
  }, DETALLE_TIMEOUT_MS);
  res.once('finish', () => clearTimeout(timer));
  next();
};

/**
 * @route   GET /api/v2.0/dashboard/global-metrics
 * @desc    Global summary for Main Dashboard V2 (production sum, rechazo sum, eficiencia avg, nivel by level)
 * @access  Private
 */
router.get('/dashboard/global-metrics', getMainDashboardV2Metrics);

/**
 * @route   GET /api/v2.0/sensors/osmosis
 * @desc    Get osmosis system data by punto de venta
 * @access  Private
 * @query   codigoTienda (required), resourceId (optional)
 */
router.get('/osmosis', getOsmosisSystemByPuntoVenta);

/**
 * @route   GET /api/v2.0/puntoVentas/all
 * @desc    Get all puntos de venta (MongoDB - v2.0 compatible)
 * @access  Private
 */
router.get('/puntoVentas/all', getPuntosVentaV2);

/**
 * @route   GET /api/v2.0/puntoVentas/:id/historico
 * @desc    Lazy-load nivel historico (purificada, cruda, recuperada) for charts
 * @query   type=purificada|cruda|recuperada, resourceId=tiwater-system
 */
router.get('/puntoVentas/:id/historico', getPuntoVentaHistoricoV2);

/**
 * @route   GET /api/v2.0/puntoVentas/:id/mensajes
 * @desc    Mensajes recibidos del controlador, con rango de fechas y filtros
 * @query   start, end, sensor, q, relay, page, limit
 */
router.get('/puntoVentas/:id/mensajes', getPuntoVentaMensajesV2);

/**
 * @route   GET /api/v2.0/puntoVentas/:id
 * @desc    Get punto de venta detail with osmosis data from PostgreSQL
 * @access  Private
 * @param   id - Can be numeric ID or codigo_tienda
 * NOTE: Using regex to prevent matching /puntoVentas/:id/sensors (sensors routes are in customizationV2Routes)
 * Timeout: 25s by default (PUNTO_VENTA_DETALLE_TIMEOUT_MS) to avoid gateway 502 when DB pool is congested.
 */
router.get('/puntoVentas/:id([^/]+)$', detalleTimeoutMiddleware, getPuntoVentaDetalleV2);

/**
 * @route   GET /api/v2.0/sensors/timeseries
 * @desc    Get sensor time series data for charts
 * @access  Private
 * @query   codigoTienda, sensorName, resourceId, startDate, endDate, interval
 */
router.get('/timeseries', getSensorTimeSeries);

/**
 * @route   GET /api/v2.0/sensors/tiwater
 * @desc    Get latest tiwater sensor data for a punto de venta
 * @access  Private
 * @query   codigoTienda (required)
 */
router.get('/tiwater', getTiwaterSensorData);

/**
 * @route   GET /api/v2.0/sensors/latest
 * @desc    Get most recent value per sensor from sensor_latest (no time-series scan)
 * @access  Private
 * @query   codigo_tienda (required) — single code or comma-separated list
 */
router.get('/latest', getSensorLatest);

export default router;

