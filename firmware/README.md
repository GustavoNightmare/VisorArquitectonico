# Maqueta física con ESP32

La ESP32 enciende los faroles LED de la maqueta cuando en el visor es de noche.
Cada luz del visor se puede asignar a un **canal**; cada canal es un pin de la ESP32.

```
Visor (navegador) ──POST /api/maqueta/estado──▶ Servidor ◀──GET /api/maqueta/dispositivo── ESP32 ──PWM──▶ faroles
```

- La ESP32 **pregunta** al servidor cada ~2 s; el servidor nunca tiene que buscarla. Funciona en la misma red
  Wi-Fi o desde cualquier lugar con la URL pública, sin abrir puertos.
- El visor muestra **«Maqueta conectada»** si la ESP32 consultó en los últimos 10 s. Si no está, la página funciona
  igual y no intenta nada.
- Si la ESP32 pierde el servidor, mantiene el último estado y a los 2 min apaga los faroles suavemente.

## 1. Preparar el programa

1. Instala **Arduino IDE 2** y en *Preferencias → URLs adicionales* agrega
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`.
2. *Herramientas → Placa → Gestor de placas*: instala **esp32** (Espressif).
3. *Gestor de librerías*: instala **ArduinoJson** (Benoit Blanchon), versión 7.
4. Copia `maqueta_esp32/config.example.h` como `maqueta_esp32/config.h` y completa:
   - `WIFI_SSID` / `WIFI_CLAVE`
   - `SERVIDOR_URL`: `http://192.168.18.200:8780` en la misma red, o la URL pública `https://…`
   - `MAQUETA_TOKEN`: el valor `token` de `datos/maqueta.json` en el servidor
     (`cat datos/maqueta.json`). Se crea solo la primera vez que arranca el backend.
   - `PINES_CANALES`: los pines de cada canal, en orden (canal 0, canal 1…).
5. Abre `maqueta_esp32/maqueta_esp32.ino`, elige la placa **ESP32 Dev Module** y el puerto, y súbelo.
6. Abre el *Monitor serie* (115200 baudios): debe decir `[servidor] conectada`.

Con arduino-cli:

```bash
arduino-cli compile --fqbn esp32:esp32:esp32 firmware/maqueta_esp32
arduino-cli upload  --fqbn esp32:esp32:esp32 -p /dev/ttyUSB0 firmware/maqueta_esp32
```

## 2. Conexión eléctrica

Un pin de la ESP32 da **3,3 V y como máximo ~12 mA**. Alcanza para **un LED pequeño por pin**; para varios
faroles por canal, o tiras LED de 5/12 V, usa un transistor MOSFET.

**Un LED por canal (directo):**

```
GPIO ──[ resistencia 150 Ω ]──▶|── GND
                              LED
```

**Varios LED o tira LED por canal (con MOSFET de nivel lógico, p. ej. AO3400, IRLZ44N, IRLB8721):**

```
                    + 5 V (o 12 V para tira)
                         │
                   LEDs / tira (+)
                         │
                   LEDs / tira (–)
                         │
                       Drain
GPIO ──[ 220 Ω ]──── Gate      MOSFET N
         │             Source
       [10 kΩ]           │
         │               │
GND ─────┴───────────────┴───── GND común con la ESP32
```

- Cada LED de 5 V necesita su propia resistencia (≈ 150 Ω para LED blanco/cálido a 5 V, ~20 mA).
- **Une las tierras (GND)** de la fuente y de la ESP32.
- No alimentes muchos LED desde el pin 3V3 de la placa: usa una fuente de 5 V aparte.
- Pines recomendados: 4, 13, 14, 16–19, 21–23, 25–27, 32, 33. Evita 0, 2, 5, 12 y 15 para faroles
  (afectan el arranque) y 34–39 (solo entrada).

## 3. Asignar faroles en el visor

1. Abre el proyecto y pulsa **Editar luces**.
2. Haz clic sobre cada farol del modelo para poner una luz (o usa las que vienen de Blender).
3. En la luz seleccionada elige **Canal maqueta** (canal 0 = primer pin de `PINES_CANALES`, etc.).
4. **Guardar luces**.
5. Mueve la hora a la noche (o pulsa **Ver de noche**): si la maqueta está conectada, los faroles se
   encienden con el brillo de cada luz, y se atenúan en el atardecer.

Varias luces pueden compartir canal (por ejemplo, todos los faroles de un sendero en el mismo pin):
el canal toma el brillo de la más fuerte.

## Probar sin ESP32

Se puede imitar a la ESP32 con `curl` (cambia el token):

```bash
curl -H "X-Maqueta-Token: TU_TOKEN" "http://192.168.18.200:8780/api/maqueta/dispositivo?firmware=prueba&canales=8"
```

Mientras se repita cada pocos segundos, el visor mostrará «Maqueta conectada».

## Seguridad

- Solo quien tenga el token puede hacerse pasar por la maqueta. No publiques `config.h` ni `datos/maqueta.json`
  (ambos están en `.gitignore`).
- Cambiar el estado de los faroles (`POST /api/maqueta/estado`) lo puede hacer cualquiera que abra el visor; si
  la página es pública y eso molesta, se puede limitar más adelante con una clave de administrador.
