// Copia este archivo como config.h y cambia los valores (config.h no se sube al repositorio).
#pragma once

// ── Wi-Fi ──
#define WIFI_SSID "NOMBRE_DE_TU_WIFI"
#define WIFI_CLAVE "CLAVE_DE_TU_WIFI"

// ── Servidor del visor ──
// En la misma red es más rápido usar la IP local:      "http://192.168.18.200:8780"
// Desde cualquier lugar, la URL pública (HTTPS):       "https://orangepi.tailee86db.ts.net"
#define SERVIDOR_URL "http://192.168.18.200:8780"

// Token de la maqueta: está en datos/maqueta.json del servidor (campo "token").
#define MAQUETA_TOKEN "PEGA_AQUI_EL_TOKEN"

// ── Faroles ──
// Un pin por canal. El canal 0 es el primero de la lista, el 1 el segundo, etc.
// En el visor, cada luz se asigna a un canal ("Canal maqueta").
// Pines PWM seguros en ESP32 clásica: 4, 13, 14, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33.
static const int PINES_CANALES[] = {25, 26, 27, 14, 16, 17, 18, 19};

// true si el LED enciende con el pin en LOW (por ejemplo, ánodo común o ciertos módulos de relé).
#define LOGICA_INVERTIDA false

// LED de estado (el azul de la placa suele ser el 2). -1 para no usarlo.
#define PIN_LED_ESTADO 2

// Si el servidor no responde durante este tiempo, los faroles se apagan suavemente.
// 0 = mantener el último estado indefinidamente.
#define APAGAR_SIN_SERVIDOR_MS 120000UL
