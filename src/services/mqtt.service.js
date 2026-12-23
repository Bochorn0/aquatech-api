// src/services/mqtt.service.js
// Servicio MQTT para consumir mensajes de Mosquitto

import mqtt from 'mqtt';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import tls from 'tls';
import ControllerModel from '../models/postgres/controller.model.js';
import PuntoVentaModel from '../models/postgres/puntoVenta.model.js';
import ProductModel from '../models/postgres/product.model.js';
import PostgresService from './postgres.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Configuración MQTT desde variables de entorno
const MQTT_BROKER = process.env.MQTT_BROKER || '146.190.143.141';
const MQTT_PORT = parseInt(process.env.MQTT_PORT) || 1883;
const MQTT_CLIENT_ID = process.env.MQTT_CLIENT_ID || 'tiwater-api-consumer';
const MQTT_USE_TLS = process.env.MQTT_USE_TLS === 'true' || MQTT_PORT === 8883;
const MQTT_USERNAME = process.env.MQTT_USERNAME || null;
const MQTT_PASSWORD = process.env.MQTT_PASSWORD || null;
// Azure Event Grid: client cert for X.509 auth (mutual TLS)
// Option A: File paths (MQTT_CLIENT_CERT_PATH, MQTT_CLIENT_KEY_PATH)
// Option B: Base64 env vars (MQTT_CLIENT_CERT_B64, MQTT_CLIENT_KEY_B64) - for Azure App Service
const MQTT_CLIENT_CERT_PATH = process.env.MQTT_CLIENT_CERT_PATH || null;
const MQTT_CLIENT_KEY_PATH = process.env.MQTT_CLIENT_KEY_PATH || null;
const MQTT_CLIENT_CERT_B64 = process.env.MQTT_CLIENT_CERT_B64 || null;
const MQTT_CLIENT_KEY_B64 = process.env.MQTT_CLIENT_KEY_B64 || null;

// Certificado CA para TLS - Prioridad:
// 1. Variable de entorno MQTT_CA_CERT (recomendado)
// 2. Archivo en MQTT_CA_CERT_PATH
// 3. Certificado embebido (fallback, no recomendado para producción)
const MQTT_CA_CERT = process.env.MQTT_CA_CERT || null;
const MQTT_CA_CERT_PATH = process.env.MQTT_CA_CERT_PATH || null;

// Tiwater save queue: limit concurrent DB writes to avoid OOM under MQTT bursts
const MQTT_TIWATER_SAVE_CONCURRENCY = Math.max(1, parseInt(process.env.MQTT_TIWATER_SAVE_CONCURRENCY, 10) || 10);
const MQTT_TIWATER_QUEUE_MAX = Math.max(10, parseInt(process.env.MQTT_TIWATER_QUEUE_MAX, 10) || 200);

// Certificado CA embebido (solo como fallback si no se configura en .env)
const MQTT_CA_CERT_EMBEDDED = `-----BEGIN CERTIFICATE-----
MIIECTCCAvGgAwIBAgIUaeT7mWBE0krpOQdDiG/akjnNe9MwDQYJKoZIhvcNAQEL
BQAwgZMxCzAJBgNVBAYTAk1YMQ8wDQYDVQQIDAZTb25vcmExEzARBgNVBAcMCkhl
cm1vc2lsbG8xETAPBgNVBAoMCEFxdWF0ZWNoMQswCQYDVQQLDAJUSTETMBEGA1UE
AwwKQXF1YXRlY2hUSTEpMCcGCSqGSIb3DQEJARYaYXF1YXRlY2guaXQuMjAyNUBn
bWFpbC5jb20wHhcNMjUxMjI2MTQwMzE4WhcNMzUxMjI0MTQwMzE4WjCBkzELMAkG
A1UEBhMCTVgxDzANBgNVBAgMBlNvbm9yYTETMBEGA1UEBwwKSGVybW9zaWxsbzER
MA8GA1UECgwIQXF1YXRlY2gxCzAJBgNVBAsMAlRJMRMwEQYDVQQDDApBcXVhdGVj
aFRJMSkwJwYJKoZIhvcNAQkBFhphcXVhdGVjaC5pdC4yMDI1QGdtYWlsLmNvbTCC
ASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAKY2bVSij845H6cMaX3CHHdu
zN/EAa5bYHCt8Y5ACphCzLmS5BwBCG0MTgKBLckYaH3qdzjEvMt+jeZ37N2f/Kmh
DDj1LXeSzXAG/tKeNt/dp2FgsF2mblCRaYZxwyBpZjaa/pv30kahNmeiU1euLoBi
BaKOKgyXbSvU7AJ3trT09ZDWUIzicoEw7zr4zPe4eL/0A7yE03JSNNrsb06QJjcz
JIJUeg15GlzIi2hWmYYg/rX11znYq94CUNEf6wbbwZmh7oaEYwO/ru9nq0JaCzDs
lqpKEkSo4VedfamD2zE7v8ncD+SSWzR/gSI+dJejAxsJ3HCVCeUzA1IOsVqkZG0C
AwEAAaNTMFEwHQYDVR0OBBYEFMJCox/DWSVVUDcl0+AOZyxGkMy8MB8GA1UdIwQY
MBaAFMJCox/DWSVVUDcl0+AOZyxGkMy8MA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZI
hvcNAQELBQADggEBAJ2q5IZdQSg1lLG2nKu9/HY2QUVf2lsi2lD+x9bA1DX6rw5+
s8Fz+ytZKrsDEciVcYgs9BhEVmP8AnZPcaE9pimJXqSBK8tehh/ZJtUZv2Vvp5g/
K6EvShFcvHqXsXQW8nhPvESRaE7bucSCONNS8Cuy/BDQ+ffE6USWzeVY4YwYcJ4g
C0l3buWSVNfbwL5HHTupUze06pn9zZgJbfcFk+WlwNwIizK3DPg39bom/0HT8+Fz
BYZgMEvHi/6B83pecj+MoAVPhpwl8549NE92Sszv8OIKpR59WOuC+a4NiVktCctS
U0YBXM/WsHxY/PyQl3qShJMZT3Q65aQAnC2Wocg=
-----END CERTIFICATE-----`;

// Configuración de logging
const MQTT_LOG_DIR = process.env.MQTT_LOG_DIR || path.join(__dirname, '../../logs');
const MQTT_LOG_FILE = path.join(MQTT_LOG_DIR, 'mqtt_messages.log');

// Asegurar que el directorio de logs existe
if (!fs.existsSync(MQTT_LOG_DIR)) {
  fs.mkdirSync(MQTT_LOG_DIR, { recursive: true });
}

// Topics a los que nos suscribimos
// Nuevo: tiwater/CODIGO_REGION/CIUDAD/CODIGO_TIENDA/data
// Legacy: tiwater/CODIGO_TIENDA/data (usa NoRegion, ciudad vacía)
const TOPICS = {
  TIWATER_DATA: 'tiwater/+/data',           // Legacy: tiwater/CODIGO_TIENDA/data
  TIWATER_DATA_V2: 'tiwater/+/+/+/data'    // Nuevo: tiwater/REGION/CIUDAD/CODIGO_TIENDA/data
};

class MQTTService {
  constructor() {
    this.client = null;
    this.isConnected = false;
    this.messageHandlers = new Map();
    this.lastError = null;  // For debugging (status endpoint)
    // Tiwater save queue: limit concurrent saves to avoid OOM on MQTT bursts
    this._tiwaterQueue = [];
    this._tiwaterRunning = 0;
    this._tiwaterDropped = 0;
    this._authRejectCount = 0;
    this._authDiagLogged = false;
    this._connecting = false;
  }

  /** Enqueue a tiwater save job; runs up to MQTT_TIWATER_SAVE_CONCURRENCY at a time. */
  _enqueueTiwaterSave(sensorDataPayload) {
    if (this._tiwaterQueue.length >= MQTT_TIWATER_QUEUE_MAX) {
      this._tiwaterQueue.shift();
      this._tiwaterDropped += 1;
      if (this._tiwaterDropped === 1 || this._tiwaterDropped % 50 === 0) {
        console.warn(`[MQTT] Tiwater queue full (max ${MQTT_TIWATER_QUEUE_MAX}), dropped ${this._tiwaterDropped} jobs so far`);
      }
    }
    this._tiwaterQueue.push({
      run: () => this.saveSensorData(sensorDataPayload),
    });
    this._drainTiwaterQueue();
  }

  _drainTiwaterQueue() {
    while (this._tiwaterRunning < MQTT_TIWATER_SAVE_CONCURRENCY && this._tiwaterQueue.length > 0) {
      const job = this._tiwaterQueue.shift();
      this._tiwaterRunning += 1;
      job.run()
        .catch((err) => {
          console.error('[MQTT] Tiwater save error:', err?.message || err);
        })
        .finally(() => {
          this._tiwaterRunning -= 1;
          this._drainTiwaterQueue();
        });
    }
  }

  _authDiagnostics(isEventGrid) {
    const hasCertB64 = !!(MQTT_CLIENT_CERT_B64 && MQTT_CLIENT_KEY_B64);
    const hasCertFiles = !!(
      MQTT_CLIENT_CERT_PATH &&
      MQTT_CLIENT_KEY_PATH &&
      fs.existsSync(MQTT_CLIENT_CERT_PATH) &&
      fs.existsSync(MQTT_CLIENT_KEY_PATH)
    );
    return {
      broker: MQTT_BROKER,
      port: MQTT_PORT,
      useTLS: MQTT_USE_TLS,
      isEventGrid,
      hasUsername: Boolean(MQTT_USERNAME),
      // Password must NOT be sent to Event Grid; flag only for App Service misconfig checks
      passwordEnvSet: Boolean(MQTT_PASSWORD),
      hasClientCert: hasCertB64 || hasCertFiles,
      certSource: hasCertB64 ? 'env_b64' : hasCertFiles ? 'files' : 'none',
      clientId: MQTT_CLIENT_ID,
    };
  }

  /** Log once: Event Grid rejected the client (TLS ok, auth failed). */
  _logNotAuthorizedOnce(isEventGrid) {
    if (this._authDiagLogged) return;
    this._authDiagLogged = true;
    const d = this._authDiagnostics(isEventGrid);
    console.error('[MQTT] ❌ Not authorized — Event Grid / broker rejected this client (not a network outage).');
    console.error('[MQTT] Auth diagnostics (no secrets):', JSON.stringify(d));
    if (isEventGrid) {
      console.error(
        '[MQTT] Checklist: (1) MQTT_CLIENT_CERT_B64 thumbprint matches Azure Client Primary thumbprint; ' +
          '(2) MQTT_USERNAME equals Client authentication name; ' +
          '(3) remove MQTT_PASSWORD on App Service for Event Grid; ' +
          '(4) only ONE session per auth name (API + mocker + mqtt-consumer cannot share the same client); ' +
          '(5) Client still Enabled in Event Grid → MQTT broker → Clients.'
      );
    }
  }

  /** Diagnostic info for MQTT status endpoint (no secrets) */
  getStatus() {
    const isEventGrid = (MQTT_BROKER || '').includes('eventgrid.azure.net');
    const hasCertB64 = !!(MQTT_CLIENT_CERT_B64 && MQTT_CLIENT_KEY_B64);
    const hasCertFiles = !!(
      MQTT_CLIENT_CERT_PATH && MQTT_CLIENT_KEY_PATH &&
      fs.existsSync(MQTT_CLIENT_CERT_PATH) && fs.existsSync(MQTT_CLIENT_KEY_PATH)
    );
    return {
      broker: MQTT_BROKER,
      port: MQTT_PORT,
      useTLS: MQTT_USE_TLS,
      username: MQTT_USERNAME ? '***' : null,
      isEventGrid,
      hasCert: hasCertB64 || hasCertFiles,
      certSource: hasCertB64 ? 'env (base64)' : hasCertFiles ? 'files' : 'none',
      passwordEnvSet: Boolean(MQTT_PASSWORD),
      isConnected: this.isConnected,
      lastError: this.lastError ? String(this.lastError) : null,
      authRejectCount: this._authRejectCount,
      tiwaterQueue: {
        queued: this._tiwaterQueue.length,
        running: this._tiwaterRunning,
        concurrency: MQTT_TIWATER_SAVE_CONCURRENCY,
        maxQueue: MQTT_TIWATER_QUEUE_MAX,
        dropped: this._tiwaterDropped,
      },
    };
  }

  // Escribir mensaje MQTT a archivo de log
  logMessageToFile(topic, message) {
    try {
      const timestamp = new Date().toISOString();
      const logEntry = `${timestamp} | ${topic} | ${message}\n`;
      
      // Append al archivo de log (no bloqueante)
      fs.appendFile(MQTT_LOG_FILE, logEntry, (err) => {
        if (err) {
          console.error('[MQTT] ❌ Error escribiendo a log file:', err.message);
        }
      });
    } catch (error) {
      console.error('[MQTT] ❌ Error en logMessageToFile:', error.message);
    }
  }

  // Conectar al broker MQTT
  connect() {
    // Idempotent: avoid a second mqtt.connect() with the same Event Grid auth name
    // (maximumClientSessionsPerAuthenticationName=1 → "Not authorized" storms).
    if (this.client) {
      if (this.isConnected) {
        console.log('[MQTT] Already connected; skip connect()');
        return this.client;
      }
      if (this._connecting) {
        console.log('[MQTT] Connect already in progress; skip duplicate connect()');
        return this.client;
      }
      console.warn('[MQTT] Replacing existing client before reconnect');
      try {
        this.client.removeAllListeners();
        this.client.end(true);
      } catch (_) {
        /* ignore */
      }
      this.client = null;
    }

    // Determinar si usar TLS basado en puerto o configuración explícita
    const useTLS = MQTT_USE_TLS;
    const protocol = useTLS ? 'mqtts' : 'mqtt';
    const mqttUrl = `${protocol}://${MQTT_BROKER}:${MQTT_PORT}`;

    console.log(`[MQTT] Conectando a ${mqttUrl}${useTLS ? ' (TLS)' : ''}...`);

    const isEventGrid = (MQTT_BROKER || '').includes('eventgrid.azure.net');
    this._connecting = true;

    if (isEventGrid && MQTT_PASSWORD) {
      console.warn(
        '[MQTT] ⚠️  MQTT_PASSWORD is set but Event Grid uses X.509 only. ' +
          'Remove MQTT_PASSWORD from App Service settings (password is not sent, but it usually means leftover Mosquitto config).'
      );
    }

    // Configuración base de conexión
    const connectOptions = {
      clientId: MQTT_CLIENT_ID,
      clean: true,
      // Back off harder after auth rejects to avoid flooding App Service logs
      reconnectPeriod: this._authRejectCount > 0 ? 60000 : 5000,
      connectTimeout: 10000,
    };

    // Autenticación: Event Grid usa solo username (client auth name) + X.509; Mosquitto usa username+password
    if (MQTT_USERNAME) {
      connectOptions.username = MQTT_USERNAME;
      if (!isEventGrid && MQTT_PASSWORD) {
        connectOptions.password = MQTT_PASSWORD;
        console.log(`[MQTT] Usando autenticación: ${MQTT_USERNAME}`);
      } else if (isEventGrid) {
        console.log(`[MQTT] Event Grid: username=${MQTT_USERNAME} (X.509, sin password)`);
      }
    }

    // Configurar TLS si es necesario
    if (useTLS) {
      let caCert = null;

      // Azure Event Grid: usa CA del sistema (Azure); no requiere CA personalizada
      if (isEventGrid) {
        console.log(`[MQTT] Azure Event Grid: usando TLS con CA del sistema`);
        connectOptions.rejectUnauthorized = process.env.MQTT_REJECT_UNAUTHORIZED !== 'false';
        // Required for Azure App Service: SNI hostname for TLS handshake
        connectOptions.servername = MQTT_BROKER;
      } else {
        // Mosquitto/self-hosted: cargar CA
        if (MQTT_CA_CERT) {
          caCert = MQTT_CA_CERT;
          console.log(`[MQTT] ✅ Certificado CA desde variable de entorno`);
        } else if (MQTT_CA_CERT_PATH && fs.existsSync(MQTT_CA_CERT_PATH)) {
          try {
            caCert = fs.readFileSync(MQTT_CA_CERT_PATH);
            console.log(`[MQTT] ✅ Certificado CA desde archivo: ${MQTT_CA_CERT_PATH}`);
          } catch (error) {
            console.warn(`[MQTT] ⚠️  No se pudo leer CA:`, error.message);
          }
        }
        if (!caCert) {
          caCert = MQTT_CA_CERT_EMBEDDED;
          console.warn(`[MQTT] ⚠️  Usando certificado CA embebido`);
        }
        connectOptions.ca = caCert;
        connectOptions.rejectUnauthorized = process.env.MQTT_REJECT_UNAUTHORIZED !== 'false';
        connectOptions.checkServerIdentity = (servername, cert) => {
          if (servername === MQTT_BROKER && cert.subject && cert.subject.CN === MQTT_BROKER) {
            return undefined;
          }
          return tls.checkServerIdentity(servername, cert);
        };
      }

      // Azure Event Grid: client certificate (X.509) para autenticación
      let certLoaded = false;
      if (MQTT_CLIENT_CERT_B64 && MQTT_CLIENT_KEY_B64) {
        try {
          connectOptions.cert = Buffer.from(MQTT_CLIENT_CERT_B64, 'base64').toString('utf8');
          connectOptions.key = Buffer.from(MQTT_CLIENT_KEY_B64, 'base64').toString('utf8');
          certLoaded = true;
          console.log(`[MQTT] ✅ Certificado cliente desde env (base64)`);
        } catch (error) {
          console.error(`[MQTT] ❌ Error decodificando certificado base64:`, error.message);
        }
      }
      if (!certLoaded && MQTT_CLIENT_CERT_PATH && MQTT_CLIENT_KEY_PATH && fs.existsSync(MQTT_CLIENT_CERT_PATH) && fs.existsSync(MQTT_CLIENT_KEY_PATH)) {
        try {
          connectOptions.cert = fs.readFileSync(MQTT_CLIENT_CERT_PATH);
          connectOptions.key = fs.readFileSync(MQTT_CLIENT_KEY_PATH);
          certLoaded = true;
          console.log(`[MQTT] ✅ Certificado cliente desde archivos (X.509 auth)`);
        } catch (error) {
          console.error(`[MQTT] ❌ Error cargando certificado cliente:`, error.message);
          throw error;
        }
      }
      if (!certLoaded && isEventGrid) {
        console.warn(`[MQTT] ⚠️  Event Grid requiere MQTT_CLIENT_CERT_B64/MQTT_CLIENT_KEY_B64 o MQTT_CLIENT_CERT_PATH/MQTT_CLIENT_KEY_PATH`);
      }
    }

    this.client = mqtt.connect(mqttUrl, connectOptions);

    // Evento: Conexión exitosa
    this.client.on('connect', () => {
      this.isConnected = true;
      this._connecting = false;
      this._authRejectCount = 0;
      this._authDiagLogged = false;
      if (this.client?.options) this.client.options.reconnectPeriod = 5000;
      console.log(`[MQTT] ✅ Conectado al broker ${MQTT_BROKER}:${MQTT_PORT}`);

      // Suscribirse a todos los topics
      this.subscribeToTopics();
    });

    // Evento: Error de conexión
    this.client.on('error', (error) => {
      this.lastError = error?.message || error;
      this.isConnected = false;
      this._connecting = false;
      const msg = String(this.lastError || '');
      const isNotAuthorized = /not authorized/i.test(msg);
      if (isNotAuthorized) {
        this._authRejectCount += 1;
        this._logNotAuthorizedOnce(isEventGrid);
        // Slow down reconnect loop (was every 5s → log flood)
        if (this.client?.options) this.client.options.reconnectPeriod = 60000;
        if (this._authRejectCount === 1 || this._authRejectCount % 10 === 0) {
          console.error(`[MQTT] ❌ Error de conexión: ${msg} (authRejectCount=${this._authRejectCount}, next reconnect ~60s)`);
        }
        return;
      }
      console.error('[MQTT] ❌ Error de conexión:', this.lastError);
    });

    // Evento: Desconexión
    this.client.on('close', () => {
      console.log('[MQTT] ⚠️  Desconectado del broker');
      this.isConnected = false;
      this._connecting = false;
    });

    // Evento: Reconexión
    this.client.on('reconnect', () => {
      if (this._authRejectCount > 0 && this._authRejectCount % 10 !== 1) return;
      console.log(
        this._authRejectCount > 0
          ? `[MQTT] 🔄 Reintentando conexión… (tras Not authorized; backoff ~60s)`
          : '[MQTT] 🔄 Reintentando conexión...'
      );
    });

    // Evento: Mensaje recibido
    this.client.on('message', (topic, message) => {
      this.handleMessage(topic, message.toString());
    });
  }

  // Suscribirse a los topics (ambos formatos para compatibilidad)
  subscribeToTopics() {
    const topics = Object.values(TOPICS);
    const uniqueTopics = [...new Set(topics)];
    uniqueTopics.forEach(topic => {
      this.client.subscribe(topic, (err) => {
        if (err) {
          console.error(`[MQTT] ❌ Error al suscribirse a ${topic}:`, err);
        } else {
          console.log(`[MQTT] ✅ Suscrito a topic: ${topic}`);
        }
      });
    });
  }

  // Manejar mensajes recibidos
  handleMessage(topic, message) {
    try {
      console.log(`[MQTT] 📨 Mensaje recibido en ${topic}:`, message);

      // Guardar mensaje en archivo de log
      this.logMessageToFile(topic, message);

      // Parsear topic: tiwater/.../data
      const topicParts = topic.split('/');
      
      // Nuevo formato: {cliente}/CODIGO_REGION/CIUDAD/CODIGO_TIENDA/data (5 parts) – first segment = cliente identifier
      if (topicParts.length === 5 && topicParts[4] === 'data') {
        const cliente_identifier = topicParts[0];
        const codigo_region = topicParts[1];
        const ciudad = topicParts[2];
        const codigo_tienda = topicParts[3];
        this.handleTiwaterData(codigo_tienda, message, { cliente_identifier, codigo_region, ciudad });
      } else if (topicParts.length === 3 && topicParts[0] === 'tiwater' && topicParts[2] === 'data') {
        // Legacy: tiwater/CODIGO_TIENDA/data (usa NoRegion, ciudad vacía)
        const codigo_tienda = topicParts[1];
        this.handleTiwaterData(codigo_tienda, message, { cliente_identifier: 'tiwater', codigo_region: 'NoRegion', ciudad: '' });
      } else {
        console.log(`[MQTT] ⚠️  Topic desconocido: ${topic}`);
      }

      // Ejecutar handlers personalizados si existen
      if (this.messageHandlers.has(topic)) {
        const handler = this.messageHandlers.get(topic);
        handler(topic, message);
      }

    } catch (error) {
      console.error(`[MQTT] ❌ Error al procesar mensaje de ${topic}:`, error);
    }
  }

  // Manejar presión IN
  handlePresionIn(message) {
    const presionIn = parseFloat(message);
    console.log(`[MQTT] Presión IN: ${presionIn}`);
    
    // Aquí puedes guardar en la base de datos o procesar el dato
    // Ejemplo: await this.savePresionData({ presion_in: presionIn });
  }

  // Manejar presión OUT
  handlePresionOut(message) {
    const presionOut = parseFloat(message);
    console.log(`[MQTT] Presión OUT: ${presionOut}`);
    
    // Aquí puedes guardar en la base de datos o procesar el dato
    // Ejemplo: await this.savePresionData({ presion_out: presionOut });
  }

  // Manejar datos combinados (JSON)
  handleData(message) {
    try {
      const data = JSON.parse(message);
      console.log(`[MQTT] 📊 Datos completos recibidos:`, JSON.stringify(data, null, 2));
      
      // Aquí puedes guardar en la base de datos
      // Ejemplo: await this.savePresionData(data);
      
      // Los datos vienen en formato:
      // {
      //   "presion_in": 45.3,
      //   "presion_out": 67.8,
      //   "timestamp": 123,
      //   "source": "WiFi" o "LoRa"
      // }
    } catch (error) {
      console.error('[MQTT] ❌ Error al parsear JSON:', error);
      console.error('[MQTT] Mensaje recibido:', message);
    }
  }

  // Manejar estado del dispositivo
  handleStatus(message) {
    try {
      const status = JSON.parse(message);
      console.log(`[MQTT] Estado del dispositivo:`, status);
      
      // Los datos vienen en formato:
      // {
      //   "status": "online",
      //   "ip": "192.168.1.100"
      // }
    } catch (error) {
      console.error('[MQTT] ❌ Error al parsear status JSON:', error);
    }
  }

  // Manejar datos del gateway (nuevo formato)
  async handleGatewayData(topic, message) {
    try {
      // Extraer gateway_id del topic: tiwater/gateway/{gateway_id}/data
      const topicParts = topic.split('/');
      const gatewayId = topicParts[2]; // Índice 2 es el gateway_id
      
      const data = JSON.parse(message);
      console.log(`[MQTT] 📊 Datos del gateway ${gatewayId}:`, JSON.stringify(data, null, 2));
      
      // Buscar el controller asociado al gateway_id (Postgres)
      const controller = await ControllerModel.findByDeviceId(gatewayId);
      
      if (!controller) {
        console.warn(`[MQTT] ⚠️  Controller no encontrado para gateway_id: ${gatewayId}`);
        // Guardar datos sin referencias si el controller no existe
        await this.saveSensorData({
          gateway_id: gatewayId,
          ...data.sensors,
          source: data.source || 'LoRa',
          rssi: data.rssi,
          timestamp: data.timestamp ? new Date(data.timestamp * 1000) : new Date()
        });
        return;
      }
      
      // Guardar datos con referencias
      await this.saveSensorData({
        gateway_id: gatewayId,
        controller: controller?._id,
        product: controller?.product_id ?? controller?.product,
        cliente: controller?.client_id ?? controller?.cliente,
        pressure_in: data.sensors?.pressure_in,
        pressure_out: data.sensors?.pressure_out,
        water_level: data.sensors?.water_level,
        source: data.source || 'LoRa',
        rssi: data.rssi,
        timestamp: data.timestamp ? new Date(data.timestamp * 1000) : new Date(),
        metadata: data.metadata || {}
      });
      
      console.log(`[MQTT] ✅ Datos guardados para gateway ${gatewayId}`);
      
    } catch (error) {
      console.error('[MQTT] ❌ Error al procesar datos del gateway:', error);
      console.error('[MQTT] Mensaje recibido:', message);
    }
  }

  // Manejar estado del gateway
  async handleGatewayStatus(topic, message) {
    try {
      // Extraer gateway_id del topic
      const topicParts = topic.split('/');
      const gatewayId = topicParts[2];
      
      const status = JSON.parse(message);
      console.log(`[MQTT] 📡 Estado del gateway ${gatewayId}:`, status);
      
      // Actualizar estado online del controller (Postgres)
      const controller = await ControllerModel.findByDeviceId(gatewayId);
      if (controller) {
        await ControllerModel.update(controller.id, {
          online: status.status === 'online',
          ip: status.ip || controller.ip,
          last_time_active: Math.floor(Date.now() / 1000)
        });
        console.log(`[MQTT] ✅ Estado del controller ${gatewayId} actualizado: ${status.status}`);
      }
      
    } catch (error) {
      console.error('[MQTT] ❌ Error al procesar status del gateway:', error);
    }
  }

  // Manejar datos de tiwater (formatos: tiwater/CODIGO_TIENDA/data o tiwater/REGION/CIUDAD/CODIGO_TIENDA/data)
  async handleTiwaterData(codigo_tienda, message, topicContext = {}) {
    try {
      const data = JSON.parse(message);
      console.log(`[MQTT] 📊 Datos de tiwater/${codigo_tienda}:`, JSON.stringify(data, null, 2));
      
      // Debug: Verificar corrientes en el mensaje original
      if (data.ch1 !== undefined || data.ch2 !== undefined || data.ch3 !== undefined || data.ch4 !== undefined || data.total_corriente !== undefined) {
        console.log(`[MQTT] ⚡ Corrientes en mensaje original:`, {
          ch1: data.ch1,
          ch2: data.ch2,
          ch3: data.ch3,
          ch4: data.ch4,
          total_corriente: data.total_corriente
        });
      } else {
        console.log(`[MQTT] ⚠️ No se encontraron corrientes en el mensaje original`);
      }
      
      // Mapear campos del nuevo formato a estructura estándar
      const mappedData = this.mapTiwaterDataToStandard(data);
      
      // Debug: Verificar corrientes después del mapeo
      if (mappedData.corriente_ch1 !== undefined || mappedData.corriente_ch2 !== undefined || mappedData.corriente_ch3 !== undefined || mappedData.corriente_ch4 !== undefined || mappedData.corriente_total !== undefined) {
        console.log(`[MQTT] ⚡ Corrientes después de mapTiwaterDataToStandard:`, {
          corriente_ch1: mappedData.corriente_ch1,
          corriente_ch2: mappedData.corriente_ch2,
          corriente_ch3: mappedData.corriente_ch3,
          corriente_ch4: mappedData.corriente_ch4,
          corriente_total: mappedData.corriente_total
        });
      } else {
        console.log(`[MQTT] ⚠️ No se encontraron corrientes después del mapeo`);
      }
      
      // MQTT data → PostgreSQL only. Punto/cliente/region/ciudad se resuelven en PostgresService.
      const sensorDataPayload = {
        codigo_tienda: codigo_tienda ? codigo_tienda.toUpperCase() : null,
        codigo_region: topicContext.codigo_region || 'NoRegion',
        ciudad: topicContext.ciudad || '',
        cliente_identifier: topicContext.cliente_identifier || 'tiwater',
        punto_venta: null,
        cliente: null,
        lat: data.lat != null ? parseFloat(data.lat) : null,
        long: data.long != null ? parseFloat(data.long) : (data.lon != null ? parseFloat(data.lon) : null),
        // Sensores mapeados
        ...mappedData,
        
        // Mapear corrientes también con los nombres que espera postgres.service.js
        ch1: mappedData.corriente_ch1,
        ch2: mappedData.corriente_ch2,
        ch3: mappedData.corriente_ch3,
        ch4: mappedData.corriente_ch4,
        total_corriente: mappedData.corriente_total,
        
        // Metadatos
        source: 'tiwater',
        // Usar timestamp del mensaje si está disponible (mantener como número Unix en segundos para PostgreSQL)
        // Si viene como número, usarlo directamente; si viene como Date, convertirlo a Unix timestamp
        timestamp: data.timestamp 
          ? (typeof data.timestamp === 'number' ? data.timestamp : (data.timestamp instanceof Date ? Math.floor(data.timestamp.getTime() / 1000) : Math.floor(Date.now() / 1000)))
          : Math.floor(Date.now() / 1000),
        metadata: {
          original_payload: data,
          topic_format: 'tiwater'
        }
      };
      
      // Debug: Log de corrientes mapeadas
      if (mappedData.corriente_ch1 || mappedData.corriente_ch2 || mappedData.corriente_ch3 || mappedData.corriente_ch4 || mappedData.corriente_total) {
        console.log(`[MQTT] ⚡ Corrientes mapeadas para tiwater/${codigo_tienda}:`, {
          ch1: mappedData.corriente_ch1,
          ch2: mappedData.corriente_ch2,
          ch3: mappedData.corriente_ch3,
          ch4: mappedData.corriente_ch4,
          total: mappedData.corriente_total
        });
        console.log(`[MQTT] ⚡ Corrientes en payload:`, {
          ch1: sensorDataPayload.ch1,
          ch2: sensorDataPayload.ch2,
          ch3: sensorDataPayload.ch3,
          ch4: sensorDataPayload.ch4,
          total_corriente: sensorDataPayload.total_corriente
        });
      }
      
      this._enqueueTiwaterSave(sensorDataPayload);

      if (data.source === 'controlador' && data.product) {
        const readings = {
          presion_in: data.presion_in,
          presion_2: data.presion_2,
          presion_3: data.presion_3,
          presion_4: data.presion_4,
          presion_5: data.presion_5,
          flujo_entrada: data.flujo_entrada,
          caudal_cruda: data.caudal_cruda,
          flujo_produccion: data.flujo_produccion,
          flujo_rechazo: data.flujo_rechazo,
          flujo_purificada: data.flujo_purificada,
          acumulado_cruda: data.acumulado_cruda,
          acumulado_produccion: data.acumulado_produccion,
          acumulado_rechazo: data.acumulado_rechazo,
          eficiencia: data.eficiencia,
          relay_1: data.relay_1,
          relay_2: data.relay_2,
          relay_3: data.relay_3,
          relay_1_s: data.relay_1_s,
          relay_2_s: data.relay_2_s,
          relay_3_s: data.relay_3_s,
          relay_1_on: data.relay_1_on,
          relay_2_on: data.relay_2_on,
          relay_3_on: data.relay_3_on,
          relay_1_off: data.relay_1_off,
          relay_2_off: data.relay_2_off,
          relay_3_off: data.relay_3_off,
        };
        try {
          const saved = await ProductModel.mergeStatus(String(data.product).trim(), readings);
          if (!saved) console.warn(`[MQTT] producto de prueba no encontrado: ${data.product}`);
        } catch (error) {
          console.error('[MQTT] no se pudieron guardar las lecturas en el producto:', error.message);
        }
        const controllerId = String(data.device_id || codigo_tienda || '').trim();
        if (controllerId) {
          try {
            const controller = await ControllerModel.findByDeviceId(controllerId);
            if (controller) {
              await ControllerModel.update(controller.id, {
                online: true,
                last_time_active: Math.floor(Date.now() / 1000),
              });
            }
          } catch (error) {
            console.error('[MQTT] no se pudo marcar el controlador en línea:', error.message);
          }
        }
      }
      
    } catch (error) {
      console.error(`[MQTT] ❌ Error al procesar datos de tiwater/${codigo_tienda}:`, error);
      console.error('[MQTT] Mensaje recibido:', message);
    }
  }

  // Mapear datos de formato tiwater a estructura estándar
  mapTiwaterDataToStandard(data) {
    return {
      // Mapear campos con espacios a formato estándar
      flujo_produccion: data['CAUDAL PURIFICADA'] || data['caudal_purificada'] || data['flujo_produccion'] || null,
      flujo_rechazo: data['CAUDAL RECHAZO'] || data['caudal_rechazo'] || data['flujo_rechazo'] || null,
      flujo_recuperacion: data['CAUDAL RECUPERACION'] || data['caudal_recuperacion'] || null,
      tds: data['TDS'] ?? data['tds'] ?? null,
      
      // Niveles absolutos (valores pueden ser > 100). Para payloads parciales, usar porcentaje si no viene nivel.
      nivel_purificada: data['NIVEL PURIFICADA'] ?? data['nivel_purificada'] ?? data['PORCENTAJE NIVEL PURIFICADA'] ?? data['porcentaje_nivel_purificada'] ?? null,
      nivel_cruda: data['NIVEL CRUDA'] ?? data['nivel_cruda'] ?? data['PORCENTAJE NIVEL CRUDA'] ?? data['porcentaje_nivel_cruda'] ?? null,

      // Porcentajes (valores 0-100). Nivel cruda % y nivel recuperada por separado.
      electronivel_cruda: data['PORCENTAJE NIVEL CRUDA'] ?? data['porcentaje_nivel_cruda'] ?? data['NIVEL CRUDA'] ?? data['nivel_cruda'] ?? null,
      electronivel_purificada: data['PORCENTAJE NIVEL PURIFICADA'] ?? data['porcentaje_nivel_purificada'] ?? data['NIVEL PURIFICADA'] ?? data['nivel_purificada'] ?? null,
      electronivel_recuperada: data['PORCENTAJE NIVEL RECUPERADA'] ?? data['porcentaje_nivel_recuperada'] ?? null,
      
      caudal_cruda: data['CAUDAL CRUDA'] || data['caudal_cruda'] || null,
      caudal_cruda_lmin: data['CAUDAL CRUDA L/min'] || data['caudal_cruda_l_min'] || null,
      acumulado_cruda: data['ACUMULADO CRUDA'] || data['acumulado_cruda'] || null,
      flujo_entrada: data['flujo_entrada'] || data['caudal_entrada'] || null,
      flujo_purificada: data['flujo_purificada'] || data['caudal_purificada'] || null,
      acumulado_produccion: data['acumulado_produccion'] || null,
      acumulado_rechazo: data['acumulado_rechazo'] || null,
      presion_in: data['presion_in'] || data['pressure_in'] || null,
      presion_2: data['presion_2'] || data['pressure_2'] || null,
      presion_3: data['presion_3'] || data['pressure_3'] || null,
      presion_4: data['presion_4'] || data['pressure_4'] || null,
      presion_5: data['presion_5'] || data['pressure_5'] || null,
      relay_1: data['relay_1'] ?? null,
      relay_2: data['relay_2'] ?? null,
      relay_3: data['relay_3'] ?? null,
      relay_1_s: data['relay_1_s'] ?? null,
      relay_2_s: data['relay_2_s'] ?? null,
      relay_3_s: data['relay_3_s'] ?? null,
      relay_1_on: data['relay_1_on'] ?? null,
      relay_2_on: data['relay_2_on'] ?? null,
      relay_3_on: data['relay_3_on'] ?? null,
      relay_1_off: data['relay_1_off'] ?? null,
      relay_2_off: data['relay_2_off'] ?? null,
      relay_3_off: data['relay_3_off'] ?? null,
      relay_eventos: Array.isArray(data['relay_eventos']) ? data['relay_eventos'] : null,
      presion_out: data['presion_out'] || data['pressure_out'] || null,
      presion_co2: data['PRESION CO2'] || data['presion_co2'] || null,
      eficiencia: data['EFICIENCIA'] || data['eficiencia'] || null,
      vida: data['vida'] || data['VIDA'] || null,
      
      // Campos de corriente
      corriente_ch1: data['ch1'] || data['ch1'] || null,
      corriente_ch2: data['ch2'] || data['ch2'] || null,
      corriente_ch3: data['ch3'] || data['ch3'] || null,
      corriente_ch4: data['ch4'] || data['ch4'] || null,
      corriente_total: data['total_corriente'] || data['total_corriente'] || null,
      
      // Almacenar todos los campos originales en metadata para referencia
      metadata: {
        ...data,
        mapped_at: new Date().toISOString()
      }
    };
  }

  // Manejar datos de tienda/equipo (nuevo formato principal)
  async handleTiendaEquipoData(codigo_tienda, equipo_id, message) {
    try {
      const data = JSON.parse(message);
      console.log(`[MQTT] 📊 Datos de ${codigo_tienda}/${equipo_id}:`, JSON.stringify(data, null, 2));
      
      // Buscar el punto de venta por código_tienda (Postgres)
      let puntoVenta = null;
      if (codigo_tienda) {
        puntoVenta = await PuntoVentaModel.findByCode(codigo_tienda.toUpperCase());
        if (!puntoVenta) {
          console.warn(`[MQTT] ⚠️  Punto de venta no encontrado para codigo_tienda: ${codigo_tienda}`);
        }
      }
      
      // Buscar controller/product por equipo_id (Postgres)
      let controller = null;
      let product = null;
      if (equipo_id) {
        controller = await ControllerModel.findByDeviceId(equipo_id);
        if (!controller) {
          product = await ProductModel.findByDeviceId(equipo_id);
        }
      }
      
      // Preparar datos para guardar
      const sensorDataPayload = {
        // Solo incluir codigo_tienda y equipo_id si existen
        ...(codigo_tienda && { codigo_tienda: codigo_tienda.toUpperCase() }),
        ...(equipo_id && { equipo_id: equipo_id }),
        punto_venta: puntoVenta?.id,
        controller: controller?._id,
        product: product?._id,
        cliente: puntoVenta?.clientId || controller?.client_id || controller?.cliente || product?.client_id || product?.cliente,
        
        // Sensores del equipo
        flujo_produccion: data.flujo_produccion,
        flujo_rechazo: data.flujo_rechazo,
        tds: data.tds,
        electronivel_purificada: data.electronivel_purificada,
        electronivel_recuperada: data.electronivel_recuperada,
        presion_in: data.presion_in,
        presion_out: data.presion_out,
        
        // Metadatos
        source: data.source || 'Siemens2050',
        gateway_ip: data.gateway_ip || data.ip,
        timestamp: data.timestamp ? new Date(data.timestamp * 1000) : new Date(),
        metadata: data.metadata || {}
      };
      
      // Guardar datos (queued; concurrency limited)
      this._enqueueTiwaterSave(sensorDataPayload);
      
    } catch (error) {
      console.error(`[MQTT] ❌ Error al procesar datos de ${codigo_tienda}/${equipo_id}:`, error);
      console.error('[MQTT] Mensaje recibido:', message);
    }
  }

  // Manejar estado de tienda/equipo
  async handleTiendaEquipoStatus(codigo_tienda, equipo_id, message) {
    try {
      const status = JSON.parse(message);
      console.log(`[MQTT] 📡 Estado de ${codigo_tienda || 'N/A'}/${equipo_id || 'N/A'}:`, status);
      
      // Buscar controller por equipo_id (si existe)
      let controller = null;
      
      if (equipo_id) {
        // Buscar controller por equipo_id (Postgres)
        controller = await ControllerModel.findByDeviceId(equipo_id);
        
        if (controller) {
          await ControllerModel.update(controller.id, {
            online: status.status === 'online',
            ip: status.ip || controller.ip,
            last_time_active: Math.floor(Date.now() / 1000)
          });
          console.log(`[MQTT] ✅ Estado del controller ${equipo_id} actualizado: ${status.status}`);
        } else {
          console.warn(`[MQTT] ⚠️  Controller no encontrado para equipo_id: ${equipo_id}`);
        }
      }
      
    } catch (error) {
      console.error(`[MQTT] ❌ Error al procesar status de ${codigo_tienda}/${equipo_id}:`, error);
    }
  }

  // Guardar datos de sensores en PostgreSQL (MongoDB removed)
  async saveSensorData(data, _topicContext = null) {
    const isTiwater = data.source === 'tiwater' || data.metadata?.topic_format === 'tiwater';

    try {
      if (isTiwater) {
        await this.saveMultipleSensorsToPostgreSQL(data, null);
      } else {
        await this.saveToPostgreSQL(data, null);
      }
      return null;
    } catch (error) {
      console.error('[MQTT] ❌ Error al guardar datos de sensores:', error);
      throw error;
    }
  }

  // Guardar múltiples sensores en PostgreSQL (uno por tipo de sensor)
  async saveMultipleSensorsToPostgreSQL(data, mongoId = null) {
    try {
      // Determinar resource_type: si es tiwater, usar 'tiwater', sino usar la lógica normal
      const isTiwater = data.source === 'tiwater' || data.metadata?.topic_format === 'tiwater';
      const resourceType = isTiwater 
        ? 'tiwater' 
        : (data.controller ? 'controller' : (data.product ? 'product' : 'equipo'));
      
      const context = {
        codigo_tienda: data.codigo_tienda,
        codigo_region: data.codigo_region || 'NoRegion',
        ciudad: data.ciudad || '',
        cliente_identifier: data.cliente_identifier || 'tiwater',
        equipo_id: data.equipo_id,
        cliente_id: data.cliente ? data.cliente.toString() : null,
        owner_id: data.ownerId || null,
        resource_type: resourceType,
        source: data.source || 'tiwater',
        metadata: {
          mongo_id: mongoId,
          ...data.metadata
        }
      };

      // Guardar múltiples sensores (uno por tipo)
      await PostgresService.saveMultipleSensorsFromMQTT(data, context);
      
    } catch (error) {
      console.error('[MQTT] Error saving multiple sensors to PostgreSQL:', error);
      throw error;
    }
  }

  // Guardar datos en PostgreSQL
  async saveToPostgreSQL(data, mongoId = null) {
    try {
      // Extract context from data
      const context = {
        codigo_tienda: data.codigo_tienda,
        equipo_id: data.equipo_id,
        cliente_id: data.cliente ? data.cliente.toString() : null,
        owner_id: data.ownerId || null,
        resource_type: data.controller ? 'controller' : (data.product ? 'product' : null),
        source: data.source || 'Siemens2050',
        lat: data.lat || null,
        long: data.long || null,
        metadata: {
          mongo_id: mongoId,
          ...data.metadata
        }
      };

      // Option 1: Save as single record with all sensor values in meta
      // This is more flexible and stores everything
      await PostgresService.saveSensorFromMQTT(data, context);
      
      // Option 2: Save as multiple records (one per sensor type)
      // Uncomment if you want separate records for each sensor type
      // await PostgresService.saveMultipleSensorsFromMQTT(data, context);
      
    } catch (error) {
      // Log error but don't throw - this is a non-critical operation
      console.error('[MQTT] Error saving to PostgreSQL:', error);
      throw error; // Re-throw so caller can handle if needed
    }
  }

  // Registrar un handler personalizado para un topic
  onMessage(topic, handler) {
    this.messageHandlers.set(topic, handler);
  }

  // Publicar un mensaje (opcional, si necesitas enviar comandos)
  publish(topic, message) {
    if (!this.isConnected) {
      console.error('[MQTT] ❌ No conectado, no se puede publicar');
      return false;
    }

    this.client.publish(topic, message, (err) => {
      if (err) {
        console.error(`[MQTT] ❌ Error al publicar en ${topic}:`, err);
      } else {
        console.log(`[MQTT] ✅ Publicado en ${topic}: ${message}`);
      }
    });

    return true;
  }

  // Desconectar
  disconnect() {
    if (this.client) {
      this.client.end();
      console.log('[MQTT] Desconectado');
    }
  }

  // Obtener estado de conexión
  getConnectionStatus() {
    const isEventGrid = (MQTT_BROKER || '').includes('eventgrid.azure.net');
    const hasCert = !!(
      (MQTT_CLIENT_CERT_B64 && MQTT_CLIENT_KEY_B64) ||
      (MQTT_CLIENT_CERT_PATH && MQTT_CLIENT_KEY_PATH)
    );
    return {
      connected: this.isConnected,
      broker: `${MQTT_BROKER}:${MQTT_PORT}`,
      clientId: MQTT_CLIENT_ID,
      tls: MQTT_USE_TLS,
      protocol: MQTT_USE_TLS ? 'mqtts' : 'mqtt',
      authenticated: isEventGrid
        ? !!(MQTT_USERNAME && hasCert)
        : !!(MQTT_USERNAME && MQTT_PASSWORD),
      lastError: this.lastError ? String(this.lastError) : null,
      authRejectCount: this._authRejectCount,
    };
  }

  // Publicar mensaje MQTT (para modo pruebas/dev)
  publish(topic, message, options = {}) {
    return new Promise((resolve, reject) => {
      if (!this.client || !this.isConnected) {
        reject(new Error('MQTT client no está conectado'));
        return;
      }

      const publishOptions = {
        qos: options.qos || 0,
        retain: options.retain || false,
        ...options
      };

      this.client.publish(topic, message, publishOptions, (error) => {
        if (error) {
          console.error(`[MQTT Publisher] ❌ Error publicando en ${topic}:`, error);
          reject(error);
        } else {
          console.log(`[MQTT Publisher] ✅ Publicado en ${topic}: ${message.substring(0, 100)}...`);
          this.logMessageToFile(topic, message);
          resolve(true);
        }
      });
    });
  }
}

// Crear instancia singleton
const mqttService = new MQTTService();

export default mqttService;

