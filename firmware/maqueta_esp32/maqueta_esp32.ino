/*
  Maqueta física del Visor Arquitectónico — ESP32
  ------------------------------------------------
  Enciende los faroles LED de la maqueta según el modo noche del visor web.

  Cómo funciona:
    - La ESP32 se conecta al Wi-Fi y cada ~2 s pregunta al servidor:
        GET  <SERVIDOR_URL>/api/maqueta/dispositivo?firmware=..&canales=N&rssi=..&pines=25,26,..
        cabecera  X-Maqueta-Token: <token>
      y recibe  {"noche": true, "canales": [80, 0, 60, ...], "intervalo_ms": 2000}
    - Cada canal es un pin con PWM (0–100 %), con transición suave y corrección gamma.
    - No necesita IP fija ni abrir puertos: siempre es la ESP32 la que llama al servidor.
    - Si el servidor o el Wi-Fi se caen, mantiene el último estado y tras APAGAR_SIN_SERVIDOR_MS
      apaga los faroles suavemente. Cuando vuelve la conexión, se recupera sola.

  Requisitos (Arduino IDE o arduino-cli):
    - Placa: "ESP32 Dev Module" (paquete esp32 de Espressif, versión 2.x o 3.x).
    - Librería: ArduinoJson (Benoit Blanchon) versión 7.

  LED de estado: parpadeo rápido = buscando Wi-Fi · parpadeo lento = sin servidor · fijo = conectada.
*/
#include <Arduino.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <ArduinoJson.h>
#include <math.h>

#if __has_include("config.h")
#include "config.h"
#else
#error "Falta config.h: copia config.example.h como config.h y completa tus datos."
#endif

#define FIRMWARE_VERSION "1.1.0"

static const int NUM_CANALES = sizeof(PINES_CANALES) / sizeof(PINES_CANALES[0]);
static const int PWM_FREQ = 5000;   // Hz: sin parpadeo visible
static const int PWM_BITS = 10;     // 0..1023
static const int PWM_MAX = (1 << PWM_BITS) - 1;
static const float GAMMA = 2.2f;    // el ojo percibe el brillo de forma no lineal
static const float VELOCIDAD_FUNDIDO = 120.0f;  // % por segundo

float brilloObjetivo[16] = {0};   // 0..100, lo que pide el servidor
float brilloActual[16] = {0};     // 0..100, lo que se muestra (con fundido)
unsigned long intervaloMs = 2000;
unsigned long ultimoContactoOk = 0;
unsigned long ultimaConsulta = 0;
unsigned long ultimoFundido = 0;
bool servidorOk = false;
bool nocheActual = false;

// ───────────── PWM (compatible con el core ESP32 2.x y 3.x) ─────────────

void configurarPwm(int canal, int pin) {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(pin, PWM_FREQ, PWM_BITS);
#else
  ledcSetup(canal, PWM_FREQ, PWM_BITS);
  ledcAttachPin(pin, canal);
#endif
}

void escribirPwm(int canal, int pin, int valor) {
  if (LOGICA_INVERTIDA) valor = PWM_MAX - valor;
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(pin, valor);
#else
  ledcWrite(canal, valor);
#endif
}

void aplicarBrillo(int canal, float porcentaje) {
  float x = constrain(porcentaje, 0.0f, 100.0f) / 100.0f;
  int valor = (int)roundf(powf(x, GAMMA) * PWM_MAX);
  escribirPwm(canal, PINES_CANALES[canal], valor);
}

// ───────────── LED de estado ─────────────

void actualizarLedEstado() {
  if (PIN_LED_ESTADO < 0) return;
  unsigned long t = millis();
  bool encendido;
  if (WiFi.status() != WL_CONNECTED) encendido = (t / 150) % 2;      // rápido: sin Wi-Fi
  else if (!servidorOk) encendido = (t / 700) % 2;                   // lento: sin servidor
  else encendido = true;                                             // fijo: todo bien
  digitalWrite(PIN_LED_ESTADO, encendido ? HIGH : LOW);
}

// ───────────── Wi-Fi ─────────────

void conectarWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  static unsigned long ultimoIntento = 0;
  if (ultimoIntento && millis() - ultimoIntento < 10000) return;  // reintenta cada 10 s
  ultimoIntento = millis();
  Serial.printf("[wifi] conectando a %s...\n", WIFI_SSID);
  WiFi.disconnect();
  WiFi.begin(WIFI_SSID, WIFI_CLAVE);
}

// ───────────── Servidor ─────────────

bool consultarServidor() {
  String url = String(SERVIDOR_URL) + "/api/maqueta/dispositivo?firmware=" FIRMWARE_VERSION
               "&canales=" + String(NUM_CANALES) + "&rssi=" + String(WiFi.RSSI()) + "&pines=";
  // Los GPIO de cada canal, para que el visor muestre «GPIO 25» en vez de «canal 0».
  for (int i = 0; i < NUM_CANALES; i++) url += String(PINES_CANALES[i]) + (i + 1 < NUM_CANALES ? "," : "");
  HTTPClient http;
  WiFiClient cliente;
  WiFiClientSecure clienteSeguro;
  bool https = url.startsWith("https://");
  if (https) {
    // La conexión va cifrada; no se valida el certificado para no tener que actualizar
    // el firmware cuando el certificado del servidor se renueve.
    clienteSeguro.setInsecure();
    if (!http.begin(clienteSeguro, url)) return false;
  } else {
    if (!http.begin(cliente, url)) return false;
  }
  http.setTimeout(4000);
  http.addHeader("X-Maqueta-Token", MAQUETA_TOKEN);
  int codigo = http.GET();
  if (codigo != 200) {
    Serial.printf("[servidor] respuesta %d %s\n", codigo, codigo == 401 ? "(token incorrecto)" : "");
    http.end();
    return false;
  }
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, http.getStream());
  http.end();
  if (err) {
    Serial.printf("[servidor] JSON inválido: %s\n", err.c_str());
    return false;
  }
  nocheActual = doc["noche"] | false;
  JsonArray canales = doc["canales"].as<JsonArray>();
  for (int i = 0; i < NUM_CANALES; i++) {
    brilloObjetivo[i] = (i < (int)canales.size()) ? constrain((float)(canales[i] | 0), 0.0f, 100.0f) : 0.0f;
  }
  unsigned long intervalo = doc["intervalo_ms"] | 2000;
  intervaloMs = constrain(intervalo, 500UL, 30000UL);
  return true;
}

// ───────────── Programa ─────────────

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.printf("\nMaqueta ESP32 v%s · %d canales\n", FIRMWARE_VERSION, NUM_CANALES);
  if (PIN_LED_ESTADO >= 0) pinMode(PIN_LED_ESTADO, OUTPUT);
  for (int i = 0; i < NUM_CANALES; i++) {
    configurarPwm(i, PINES_CANALES[i]);
    aplicarBrillo(i, 0);
  }
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  conectarWifi();
  ultimoFundido = millis();
}

void loop() {
  unsigned long ahora = millis();
  conectarWifi();

  if (WiFi.status() == WL_CONNECTED && ahora - ultimaConsulta >= intervaloMs) {
    ultimaConsulta = ahora;
    bool ok = consultarServidor();
    if (ok && !servidorOk) Serial.printf("[servidor] conectada (IP %s)\n", WiFi.localIP().toString().c_str());
    if (!ok && servidorOk) Serial.println("[servidor] se perdió la conexión");
    servidorOk = ok;
    if (ok) ultimoContactoOk = ahora;
  }
  if (WiFi.status() != WL_CONNECTED) servidorOk = false;

  // Sin servidor por mucho tiempo: apagar suavemente.
  if (APAGAR_SIN_SERVIDOR_MS > 0 && !servidorOk && ahora - ultimoContactoOk > APAGAR_SIN_SERVIDOR_MS) {
    for (int i = 0; i < NUM_CANALES; i++) brilloObjetivo[i] = 0;
  }

  // Fundido hacia el brillo objetivo.
  float dt = (ahora - ultimoFundido) / 1000.0f;
  ultimoFundido = ahora;
  float paso = VELOCIDAD_FUNDIDO * dt;
  for (int i = 0; i < NUM_CANALES; i++) {
    float d = brilloObjetivo[i] - brilloActual[i];
    if (fabsf(d) < 0.01f) continue;
    brilloActual[i] += constrain(d, -paso, paso);
    aplicarBrillo(i, brilloActual[i]);
  }

  actualizarLedEstado();
  delay(10);
}
