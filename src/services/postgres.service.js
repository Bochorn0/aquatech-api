// src/services/postgres.service.js
// Service layer for PostgreSQL operations

import SensoresModel from '../models/postgres/sensores.model.js';
import SensorLatestModel from '../models/postgres/sensorLatest.model.js';
import * as SensoresMessageModel from '../models/postgres/sensoresMessage.model.js';
import PuntoVentaModel from '../models/postgres/puntoVenta.model.js';
import PuntoVentaSensorModel from '../models/postgres/puntoVentaSensor.model.js';
import RegionModel from '../models/postgres/region.model.js';
import CiudadModel from '../models/postgres/ciudad.model.js';
import RegionPuntoVentaModel from '../models/postgres/regionPuntoVenta.model.js';
import ClientModel from '../models/postgres/client.model.js';
import MetricNotificationService from './metricNotification.service.js';

/**
 * PostgreSQL Service
 * Handles business logic for PostgreSQL operations
 */
class PostgresService {
  /**
   * Save sensor data from MQTT message
   * Maps MQTT payload to sensores table structure
   * Automatically creates or updates puntoVenta if codigo_tienda is provided
   * @param {Object} mqttData - Data received from MQTT
   * @param {Object} context - Additional context (codigo_tienda, equipo_id, etc.)
   * @returns {Promise<Object>} Created sensor record
   */
  static async saveSensorFromMQTT(mqttData, context = {}) {
    try {
      // Get codigo_tienda from context or mqttData
      const codigoTienda = context.codigo_tienda || mqttData.codigo_tienda || mqttData.codigoTienda;
      
      // Automatically create or get puntoVenta if codigo_tienda is provided
      if (codigoTienda) {
        try {
          // Generar nombre por defecto si no se proporciona
          const defaultName = mqttData.punto_venta_name || context.punto_venta_name || `Punto de Venta ${codigoTienda}`;
          
          const puntoVenta = await PuntoVentaModel.getOrCreate({
            code: codigoTienda,
            codigo_tienda: codigoTienda,
            name: defaultName,
            owner: context.owner_id || mqttData.owner_id || null,
            clientId: context.cliente_id || mqttData.cliente_id || null,
            status: 'active',
            lat: mqttData.lat || context.lat || null,
            long: mqttData.long || context.long || mqttData.lon || null,
            address: mqttData.address || context.address || null,
            contactId: context.contact_id || mqttData.contact_id || null,
            meta: {
              source: 'MQTT',
              created_from: 'sensor_data',
              created_at: new Date().toISOString(),
              gateway_ip: mqttData.gateway_ip || mqttData.ip || null,
              auto_created: true
            }
          });
          
          if (puntoVenta) {
            console.log(`[PostgresService] ✅ PuntoVenta ${puntoVenta.id ? 'creado' : 'encontrado'} para codigo_tienda: ${codigoTienda} (ID: ${puntoVenta.id})`);
          } else {
            console.log(`[PostgresService] ✅ PuntoVenta procesado para codigo_tienda: ${codigoTienda}`);
          }
        } catch (error) {
          // Log error but don't fail sensor data save
          console.error(`[PostgresService] ⚠️  Error ensuring puntoVenta for ${codigoTienda}:`, error.message);
        }
      }

      // Get clientId from puntoVenta if not provided in context
      let clientId = context.cliente_id || mqttData.cliente_id || null;
      if (!clientId && codigoTienda) {
        try {
          const puntoVenta = await PuntoVentaModel.findByCode(codigoTienda);
          if (puntoVenta && puntoVenta.clientId) {
            clientId = puntoVenta.clientId;
            console.log(`[PostgresService] ✅ ClientId ${clientId} obtenido de puntoVenta para ${codigoTienda}`);
          }
        } catch (error) {
          console.warn(`[PostgresService] ⚠️  Error getting clientId from puntoVenta:`, error.message);
        }
      }

      // Map MQTT data to sensores table structure
      // This is a flexible mapping - adjust based on your actual MQTT payload structure
      
      const sensorData = {
        // Basic information
        name: mqttData.name || context.equipo_id || null,
        type: mqttData.type || this.detectSensorType(mqttData),
        value: mqttData.value || this.extractValue(mqttData),
        
        // Timestamp
        timestamp: mqttData.timestamp 
          ? new Date(mqttData.timestamp * 1000) 
          : (mqttData.timestamp ? new Date(mqttData.timestamp) : new Date()),
        
        // Context from MQTT topic/context
        codigoTienda: context.codigo_tienda || mqttData.codigo_tienda || null,
        resourceId: context.equipo_id || mqttData.equipo_id || mqttData.gateway_id || null,
        resourceType: context.resource_type || this.detectResourceType(context),
        clientId: clientId,
        ownerId: context.owner_id || mqttData.owner_id || null,
        
        // Status and metadata
        status: mqttData.status || 'active',
        label: mqttData.label || context.label || null,
        lat: mqttData.lat || context.lat || null,
        long: mqttData.long || context.long || mqttData.lon || null,
        
        // Metadata - slim to avoid bloat at scale (set SENSORES_META_STORE_ORIGINAL_PAYLOAD=true to include full payload)
        meta: (() => {
          const base = {
            source: mqttData.source || context.source || 'MQTT',
            gateway_ip: mqttData.gateway_ip || mqttData.ip || null,
            rssi: mqttData.rssi || null,
            ...context.metadata
          };
          if (process.env.SENSORES_META_STORE_ORIGINAL_PAYLOAD === 'true') {
            return { ...base, ...mqttData };
          }
          return base;
        })()
      };

      // Save to PostgreSQL (message + detail schema: one row in sensores_message, one in sensores)
      const timestamp = sensorData.timestamp;
      const codigoRegion = (context.codigo_region || mqttData.codigo_region || '').trim() || null;
      const ciudadName = (context.ciudad || mqttData.ciudad || '').trim() || null;
      const clienteIdentifier = (context.cliente_identifier || mqttData.cliente_identifier || '').trim() || null;
      const { id: messageId } = await SensoresMessageModel.createMessage({
        timestamp,
        clientid: sensorData.clientId ?? null,
        lat: sensorData.lat ?? null,
        long: sensorData.long ?? null,
        codigotienda: sensorData.codigoTienda ?? null,
        resourceid: sensorData.resourceId ?? null,
        resourcetype: sensorData.resourceType ?? null,
        meta: sensorData.meta != null ? (typeof sensorData.meta === 'object' ? sensorData.meta : JSON.parse(sensorData.meta)) : null,
        region: codigoRegion || null,
        ciudad: ciudadName || null,
        cliente_identifier: clienteIdentifier || null
      });
      await SensoresMessageModel.createDetails(messageId, [{ name: sensorData.name, type: sensorData.type, value: sensorData.value }]);

      try {
        await SensorLatestModel.upsertOne(sensorData);
      } catch (latestErr) {
        console.warn('[PostgresService] ⚠️  sensor_latest upsert failed:', latestErr.message);
      }

      const savedSensor = { id: messageId, ...sensorData };
      console.log(`[PostgresService] ✅ Sensor data saved to PostgreSQL: message ID ${messageId}`);
      
      // Evaluate saved sensor against metric alerts and create notifications
      setImmediate(() => {
        MetricNotificationService.evaluateAndNotify(savedSensor).catch(error => {
          console.error('[PostgresService] Error evaluating metrics for notifications:', error);
        });
      });
      
      return savedSensor;
    } catch (error) {
      console.error('[PostgresService] ❌ Error saving sensor data to PostgreSQL:', error);
      throw error;
    }
  }

  /**
   * Save multiple sensor readings from a single MQTT message
   * Useful when one MQTT message contains multiple sensor values
   * Automatically creates or updates puntoVenta if codigo_tienda is provided
   * @param {Object} mqttData - Data received from MQTT
   * @param {Object} context - Additional context
   * @returns {Promise<Array>} Array of created sensor records
   */
  static async saveMultipleSensorsFromMQTT(mqttData, context = {}) {
    try {
      // Get codigo_tienda from context or mqttData
      const codigoTienda = context.codigo_tienda || mqttData.codigo_tienda || mqttData.codigoTienda;
      const codigoRegion = (context.codigo_region || mqttData.codigo_region || 'NoRegion').trim();
      const ciudadName = (context.ciudad || mqttData.ciudad || '').trim();
      const clienteIdentifier = (context.cliente_identifier || mqttData.cliente_identifier || 'tiwater').trim() || 'tiwater';

      // Region + Ciudad + Cliente (from topic first segment) + PuntoVenta + region_punto_venta link
      if (codigoTienda) {
        try {
          const defaultName = mqttData.punto_venta_name || context.punto_venta_name || `Punto de Venta ${codigoTienda}`;

          // 1. Get or create Region
          const region = await RegionModel.getOrCreate({ code: codigoRegion || 'NoRegion', name: codigoRegion || 'Sin región' });
          if (region) {
            console.log(`[PostgresService] ✅ Region ${region.code} (ID: ${region.id})`);
          }

          // 2. Get or create Ciudad (if name provided). New cities are stored with no coordinates (ciudades table has no lat/long).
          let ciudadRecord = null;
          if (ciudadName && region) {
            ciudadRecord = await CiudadModel.getOrCreate({ name: ciudadName, region_id: region.id });
            if (ciudadRecord) {
              console.log(`[PostgresService] ✅ Ciudad ${ciudadRecord.name} (ID: ${ciudadRecord.id})`);
            }
          }

          // 3. Resolve client from topic first segment (e.g. "tiwater" → LCC Default; customCliente → get/create by name)
          let resolvedClientId = context.cliente_id || mqttData.cliente_id || null;
          if (!resolvedClientId) {
            try {
              const client = await ClientModel.getOrCreateByName(clienteIdentifier);
              if (client && client.id) {
                resolvedClientId = String(client.id);
                console.log(`[PostgresService] ✅ ClientId ${resolvedClientId} (${client.name}) from topic segment "${clienteIdentifier}"`);
              }
            } catch (err) {
              console.warn(`[PostgresService] ⚠️  Error resolving client for "${clienteIdentifier}":`, err.message);
            }
          }

          // 4. Get or create PuntoVenta (with ciudad_id and clientId)
          const puntoVenta = await PuntoVentaModel.getOrCreate({
            code: codigoTienda,
            codigo_tienda: codigoTienda,
            name: defaultName,
            owner: context.owner_id || mqttData.owner_id || null,
            clientId: resolvedClientId || null,
            status: 'active',
            lat: mqttData.lat || context.lat || null,
            long: mqttData.long || context.long || mqttData.lon || null,
            address: mqttData.address || context.address || null,
            contactId: context.contact_id || mqttData.contact_id || null,
            ciudad_id: ciudadRecord?.id || null,
            meta: {
              source: 'MQTT',
              created_from: 'sensor_data',
              created_at: new Date().toISOString(),
              gateway_ip: mqttData.gateway_ip || mqttData.ip || null,
              auto_created: true
            }
          });

          if (puntoVenta) {
            console.log(`[PostgresService] ✅ PuntoVenta ${puntoVenta.id ? 'creado' : 'encontrado'} para codigo_tienda: ${codigoTienda} (ID: ${puntoVenta.id})`);

            // 5. One region per punto: unlink from any other region, then link to this topic's region
            if (region && puntoVenta.id) {
              await RegionPuntoVentaModel.unlinkAllForPunto(puntoVenta.id);
              await RegionPuntoVentaModel.link(region.id, puntoVenta.id);
            }

            // 6. Update existing punto if it was missing ciudad_id or clientId
            const updates = {};
            if (ciudadRecord && puntoVenta.id && !puntoVenta.ciudadId) updates.ciudad_id = ciudadRecord.id;
            if (resolvedClientId && puntoVenta.id && !puntoVenta.clientId) updates.clientId = resolvedClientId;
            if (Object.keys(updates).length > 0) {
              await PuntoVentaModel.update(puntoVenta.id, updates);
            }
          } else {
            console.log(`[PostgresService] ✅ PuntoVenta procesado para codigo_tienda: ${codigoTienda}`);
          }
        } catch (error) {
          // Log error but don't fail sensor data save
          console.error(`[PostgresService] ⚠️  Error ensuring puntoVenta for ${codigoTienda}:`, error.message);
        }
      }

      // Get clientId from puntoVenta if not provided in context
      let clientId = context.cliente_id || mqttData.cliente_id || null;
      if (!clientId && codigoTienda) {
        try {
          const puntoVenta = await PuntoVentaModel.findByCode(codigoTienda);
          if (puntoVenta && puntoVenta.clientId) {
            clientId = puntoVenta.clientId;
            console.log(`[PostgresService] ✅ ClientId ${clientId} obtenido de puntoVenta para ${codigoTienda}`);
          }
        } catch (error) {
          console.warn(`[PostgresService] ⚠️  Error getting clientId from puntoVenta:`, error.message);
        }
      }

      const sensors = [];
      // Manejar timestamp: puede venir como número Unix (segundos), Date, o string ISO
      let timestamp;
      if (mqttData.timestamp) {
        if (typeof mqttData.timestamp === 'number') {
          // Si es número, verificar si es Unix timestamp en segundos o milisegundos
          // Si es menor que un timestamp razonable en segundos (año 2000), asumir que es en segundos
          const year2000Unix = 946684800; // Unix timestamp para 2000-01-01
          if (mqttData.timestamp < year2000Unix) {
            // Probablemente es un timestamp en milisegundos, usar directamente
            timestamp = new Date(mqttData.timestamp);
          } else {
            // Probablemente es un timestamp en segundos, convertir a milisegundos
            timestamp = new Date(mqttData.timestamp * 1000);
          }
          
          // Validar que la fecha sea razonable (entre 2000 y 3000)
          if (timestamp.getFullYear() < 2000 || timestamp.getFullYear() > 3000) {
            console.warn(`[PostgresService] Timestamp inválido generado desde número ${mqttData.timestamp}, usando fecha actual`);
            timestamp = new Date();
          }
        } else if (mqttData.timestamp instanceof Date) {
          timestamp = mqttData.timestamp;
          // Validar que la fecha sea razonable
          if (timestamp.getFullYear() < 2000 || timestamp.getFullYear() > 3000) {
            console.warn(`[PostgresService] Timestamp Date inválido (año ${timestamp.getFullYear()}), usando fecha actual`);
            timestamp = new Date();
          }
        } else {
          // Intentar parsear como string ISO
          timestamp = new Date(mqttData.timestamp);
          // Validar que la fecha sea razonable
          if (isNaN(timestamp.getTime()) || timestamp.getFullYear() < 2000 || timestamp.getFullYear() > 3000) {
            console.warn(`[PostgresService] Timestamp string inválido: ${mqttData.timestamp}, usando fecha actual`);
            timestamp = new Date();
          }
        }
      } else {
        timestamp = new Date();
      }

      // Extract individual sensor values and create separate records
      // Incluir todos los tipos de sensores del formato tiwater
      const sensorMappings = [
        { type: 'flujo_produccion', value: mqttData.flujo_produccion, name: 'Flujo Producción' },
        { type: 'flujo_rechazo', value: mqttData.flujo_rechazo, name: 'Flujo Rechazo' },
        { type: 'flujo_recuperacion', value: mqttData.flujo_recuperacion, name: 'Flujo Recuperación' },
        { type: 'tds', value: mqttData.tds, name: 'TDS' },
        { type: 'electronivel_purificada', value: mqttData.electronivel_purificada || mqttData.nivel_purificada, name: 'Nivel Purificada' },
        { type: 'electronivel_recuperada', value: mqttData.electronivel_recuperada, name: 'Nivel Recuperada' },
        { type: 'electronivel_cruda', value: mqttData.electronivel_cruda, name: 'Nivel Cruda (%)' },
        { type: 'nivel_purificada', value: mqttData.nivel_purificada, name: 'Nivel Purificada (absoluto)' },
        { type: 'nivel_cruda', value: mqttData.nivel_cruda, name: 'Nivel Cruda (absoluto)' },
        { type: 'caudal_cruda', value: mqttData.caudal_cruda, name: 'Caudal Cruda' },
        { type: 'caudal_cruda_lmin', value: mqttData.caudal_cruda_lmin, name: 'Caudal Cruda (L/min)' },
        { type: 'acumulado_cruda', value: mqttData.acumulado_cruda, name: 'Acumulado Cruda' },
        { type: 'flujo_entrada', value: mqttData.flujo_entrada, name: 'Flujo Entrada' },
        { type: 'flujo_purificada', value: mqttData.flujo_purificada, name: 'Flujo Purificada' },
        { type: 'acumulado_produccion', value: mqttData.acumulado_produccion, name: 'Acumulado Producción' },
        { type: 'acumulado_rechazo', value: mqttData.acumulado_rechazo, name: 'Acumulado Rechazo' },
        { type: 'presion_in', value: mqttData.presion_in || mqttData.pressure_in, name: 'Presión Entrada' },
        { type: 'presion_2', value: mqttData.presion_2, name: 'Presión 2' },
        { type: 'presion_3', value: mqttData.presion_3, name: 'Presión 3' },
        { type: 'presion_4', value: mqttData.presion_4, name: 'Presión 4' },
        { type: 'presion_5', value: mqttData.presion_5, name: 'Presión 5' },
        { type: 'relay_1', value: mqttData.relay_1, name: 'Relevador 1' },
        { type: 'relay_2', value: mqttData.relay_2, name: 'Relevador 2' },
        { type: 'relay_3', value: mqttData.relay_3, name: 'Relevador 3' },
        { type: 'relay_1_s', value: mqttData.relay_1_s, name: 'Tiempo bomba (s)' },
        { type: 'relay_2_s', value: mqttData.relay_2_s, name: 'Tiempo cloro (s)' },
        { type: 'relay_3_s', value: mqttData.relay_3_s, name: 'Tiempo flush (s)' },
        { type: 'relay_1_on', value: mqttData.relay_1_on, name: 'Último encendido bomba' },
        { type: 'relay_2_on', value: mqttData.relay_2_on, name: 'Último encendido cloro' },
        { type: 'relay_3_on', value: mqttData.relay_3_on, name: 'Último encendido flush' },
        { type: 'relay_1_off', value: mqttData.relay_1_off, name: 'Último apagado bomba' },
        { type: 'relay_2_off', value: mqttData.relay_2_off, name: 'Último apagado cloro' },
        { type: 'relay_3_off', value: mqttData.relay_3_off, name: 'Último apagado flush' },
        { type: 'presion_out', value: mqttData.presion_out || mqttData.pressure_out, name: 'Presión Salida' },
        { type: 'presion_co2', value: mqttData.presion_co2, name: 'Presión CO2' },
        { type: 'eficiencia', value: mqttData.eficiencia, name: 'Eficiencia' },
        { type: 'vida', value: mqttData.vida, name: 'Vida' },
        { type: 'water_level', value: mqttData.water_level, name: 'Nivel Agua' },
        // Nuevos campos de corriente (verificar tanto ch1 como corriente_ch1)
        { type: 'corriente_ch1', value: mqttData.ch1 || mqttData.corriente_ch1, name: 'Corriente Canal 1' },
        { type: 'corriente_ch2', value: mqttData.ch2 || mqttData.corriente_ch2, name: 'Corriente Canal 2' },
        { type: 'corriente_ch3', value: mqttData.ch3 || mqttData.corriente_ch3, name: 'Corriente Canal 3' },
        { type: 'corriente_ch4', value: mqttData.ch4 || mqttData.corriente_ch4, name: 'Corriente Canal 4' },
        { type: 'corriente_total', value: mqttData.total_corriente || mqttData.corriente_total, name: 'Corriente Total' }
      ];

      // Get puntoVenta ID for sensor registration
      let puntoVentaId = null;
      if (codigoTienda) {
        try {
          const puntoVenta = await PuntoVentaModel.findByCode(codigoTienda);
          if (puntoVenta) {
            puntoVentaId = parseInt(puntoVenta.id, 10);
          }
        } catch (error) {
          console.warn(`[PostgresService] ⚠️  Could not get puntoVenta ID for sensor registration:`, error.message);
        }
      }

      for (const mapping of sensorMappings) {
        if (mapping.value !== undefined && mapping.value !== null) {
          // Debug: Log específico para corrientes
          if (mapping.type.includes('corriente')) {
            console.log(`[PostgresService] ⚡ Guardando corriente: type="${mapping.type}", name="${mapping.name}", value=${mapping.value}`);
          }

          // Register sensor configuration if puntoVenta exists
          if (puntoVentaId) {
            try {
              const resourceId = context.equipo_id || mqttData.equipo_id || mqttData.gateway_id || null;
              const resourceType = context.resource_type || this.detectResourceType(context);

              // Get or create sensor configuration
              await PuntoVentaSensorModel.getOrCreate({
                punto_venta_id: puntoVentaId,
                sensor_name: mapping.name,
                sensor_type: mapping.type,
                resource_id: resourceId,
                resource_type: resourceType,
                label: mapping.name,
                unit: this.getUnitForSensorType(mapping.type),
                enabled: true,
                meta: {
                  auto_registered: true,
                  registered_at: new Date().toISOString(),
                  source: mqttData.source || context.source || 'MQTT'
                }
              });
            } catch (error) {
              // Log but don't fail - sensor registration is optional
              console.warn(`[PostgresService] ⚠️  Could not register sensor configuration:`, error.message);
            }
          }

          // Slim meta: avoid storing full MQTT payload in every row (~20x per message) to reduce storage at 200k msg/day
          const storeOriginalPayload = process.env.SENSORES_META_STORE_ORIGINAL_PAYLOAD === 'true';
          const sensorData = {
            name: mapping.name,
            type: mapping.type,
            value: parseFloat(mapping.value),
            timestamp: timestamp,
            codigoTienda: context.codigo_tienda || mqttData.codigo_tienda || null,
            resourceId: context.equipo_id || mqttData.equipo_id || mqttData.gateway_id || null,
            resourceType: context.resource_type || this.detectResourceType(context),
            clientId: clientId, // Use the clientId fetched from puntoVenta
            ownerId: context.owner_id || mqttData.owner_id || null,
            status: 'active',
            label: context.label || null,
            lat: mqttData.lat || context.lat || null,
            long: mqttData.long || context.long || mqttData.lon || null,
            meta: {
              source: mqttData.source || context.source || 'MQTT',
              gateway_ip: mqttData.gateway_ip || mqttData.ip || null,
              rssi: mqttData.rssi || null,
              ...(storeOriginalPayload ? { original_payload: mqttData } : {})
            }
          };
          
          sensors.push(sensorData);
        }
      }

      if (sensors.length === 0) {
        console.warn('[PostgresService] ⚠️  No sensor values found in MQTT data');
        return [];
      }

      // Message + detail: one row in sensores_message (meta once), N rows in sensores (name, type, value only)
      const resourceId = context.equipo_id || mqttData.equipo_id || mqttData.gateway_id || null;
      const resourceType = context.resource_type || this.detectResourceType(context);
      const relayEvents = Array.isArray(mqttData.relay_eventos) ? mqttData.relay_eventos : null;
      const messageMeta = process.env.SENSORES_META_STORE_ORIGINAL_PAYLOAD === 'true'
        ? { source: mqttData.source || context.source || 'MQTT', gateway_ip: mqttData.gateway_ip || mqttData.ip || null, rssi: mqttData.rssi || null, original_payload: mqttData, ...(relayEvents ? { relay_eventos: relayEvents } : {}) }
        : { source: mqttData.source || context.source || 'MQTT', gateway_ip: mqttData.gateway_ip || mqttData.ip || null, rssi: mqttData.rssi || null, ...(relayEvents ? { relay_eventos: relayEvents } : {}) };
      const { id: messageId } = await SensoresMessageModel.createMessage({
        timestamp,
        clientid: clientId,
        lat: mqttData.lat || context.lat || null,
        long: mqttData.long || context.long || mqttData.lon || null,
        codigotienda: context.codigo_tienda || mqttData.codigo_tienda || null,
        resourceid: resourceId,
        resourcetype: resourceType,
        meta: messageMeta,
        region: codigoRegion !== 'NoRegion' ? codigoRegion : null,
        ciudad: ciudadName || null,
        cliente_identifier: clienteIdentifier !== 'tiwater' ? clienteIdentifier : null
      });
      const detailRows = sensors.map((s) => ({ name: s.name, type: s.type, value: s.value }));
      await SensoresMessageModel.createDetails(messageId, detailRows);
      // For metric notifications: same shape (type, value, codigoTienda, clientId, timestamp)
      const savedSensors = sensors.map((s) => ({ ...s, id: null }));

      // Update sensor_latest (one row per sensor type per store) for efficient "current value" reads
      try {
        await SensorLatestModel.upsertMany(sensors);
      } catch (latestErr) {
        console.warn('[PostgresService] ⚠️  sensor_latest upsert failed (table may not exist yet):', latestErr.message);
      }

      console.log(`[PostgresService] ✅ ${savedSensors.length} sensor readings saved to PostgreSQL`);
      
      // Evaluate saved sensors against metric alerts and create notifications
      // Run in background to avoid blocking sensor save
      setImmediate(() => {
        MetricNotificationService.batchEvaluateAndNotify(savedSensors).catch(error => {
          console.error('[PostgresService] Error evaluating metrics for notifications:', error);
        });
      });
      
      return savedSensors;
    } catch (error) {
      console.error('[PostgresService] ❌ Error saving multiple sensors to PostgreSQL:', error);
      throw error;
    }
  }

  /**
   * Detect sensor type from MQTT data
   * @param {Object} data - MQTT data
   * @returns {String} Sensor type
   */
  static detectSensorType(data) {
    // Try to detect from field names
    if (data.flujo_produccion !== undefined) return 'flujo_produccion';
    if (data.flujo_rechazo !== undefined) return 'flujo_rechazo';
    if (data.tds !== undefined) return 'tds';
    if (data.electronivel_purificada !== undefined) return 'electronivel_purificada';
    if (data.electronivel_recuperada !== undefined) return 'electronivel_recuperada';
    if (data.presion_in !== undefined || data.pressure_in !== undefined) return 'presion_in';
    if (data.presion_out !== undefined || data.pressure_out !== undefined) return 'presion_out';
    if (data.water_level !== undefined) return 'water_level';
    
    return 'unknown';
  }

  /**
   * Extract value from MQTT data
   * @param {Object} data - MQTT data
   * @returns {Number|null} Sensor value
   */
  static extractValue(data) {
    // Try common value fields
    if (data.value !== undefined) return parseFloat(data.value);
    if (data.flujo_produccion !== undefined) return parseFloat(data.flujo_produccion);
    if (data.tds !== undefined) return parseFloat(data.tds);
    if (data.presion_in !== undefined) return parseFloat(data.presion_in);
    if (data.pressure_in !== undefined) return parseFloat(data.pressure_in);
    
    return null;
  }

  /**
   * Detect resource type from context
   * @param {Object} context - Context object
   * @returns {String} Resource type
   */
  static detectResourceType(context) {
    if (context.resource_type) return context.resource_type;
    if (context.equipo_id) return 'equipo';
    if (context.gateway_id) return 'gateway';
    if (context.controller_id) return 'controller';
    if (context.product_id) return 'product';
    
    return 'unknown';
  }

  /**
   * Get unit for sensor type
   * @param {String} sensorType - Sensor type
   * @returns {String} Unit string
   */
  static getUnitForSensorType(sensorType) {
    const unitMap = {
      'flujo_produccion': 'L/min',
      'flujo_rechazo': 'L/min',
      'flujo_recuperacion': 'L/min',
      'tds': 'ppm',
      'electronivel_purificada': '%',
      'electronivel_recuperada': '%',
      'nivel_purificada': 'mm',
      'nivel_cruda': 'mm',
      'caudal_cruda': 'L/min',
      'caudal_cruda_lmin': 'L/min',
      'acumulado_cruda': 'L',
      'presion_in': 'PSI',
      'presion_2': 'PSI',
      'presion_3': 'PSI',
      'presion_4': 'PSI',
      'presion_5': 'PSI',
      'presion_out': 'PSI',
      'flujo_entrada': 'L/min',
      'flujo_purificada': 'L/min',
      'acumulado_produccion': 'L',
      'acumulado_rechazo': 'L',
      'relay_1': '',
      'relay_2': '',
      'relay_3': '',
      'relay_1_s': 's',
      'relay_2_s': 's',
      'relay_3_s': 's',
      'relay_1_on': '',
      'relay_2_on': '',
      'relay_3_on': '',
      'relay_1_off': '',
      'relay_2_off': '',
      'relay_3_off': '',
      'presion_co2': 'PSI',
      'eficiencia': '%',
      'vida': 'días',
      'water_level': '%',
      'corriente_ch1': 'A',
      'corriente_ch2': 'A',
      'corriente_ch3': 'A',
      'corriente_ch4': 'A',
      'corriente_total': 'A'
    };

    return unitMap[sensorType] || '';
  }

  /**
   * Get sensor readings with filters
   * @param {Object} filters - Filter criteria
   * @param {Object} options - Query options
   * @returns {Promise<Object>} Query result with data and pagination
   */
  static async getSensorReadings(filters = {}, options = {}) {
    try {
      const { page = 1, limit = 100 } = options;
      const offset = (page - 1) * limit;

      const [data, total] = await Promise.all([
        SensoresModel.find(filters, { ...options, offset }),
        SensoresModel.count(filters)
      ]);

      return {
        success: true,
        data,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total,
          pages: Math.ceil(total / limit)
        }
      };
    } catch (error) {
      console.error('[PostgresService] Error getting sensor readings:', error);
      throw error;
    }
  }

  /**
   * Get latest sensor reading
   * @param {Object} filters - Filter criteria
   * @returns {Promise<Object|null>} Latest sensor record
   */
  static async getLatestReading(filters = {}) {
    try {
      return await SensoresModel.findLatest(filters);
    } catch (error) {
      console.error('[PostgresService] Error getting latest reading:', error);
      throw error;
    }
  }
}

export default PostgresService;

