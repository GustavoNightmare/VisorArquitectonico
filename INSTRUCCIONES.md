# Instrucciones de uso — Visor arquitectónico 3D

Guía paso a paso para instalar, arrancar y usar el visor. Para detalles técnicos (API, estructura, datos) ver [README.md](README.md).

---

## 1. Requisitos

| Programa | Versión | Para qué | Descarga |
|---|---|---|---|
| **Node.js** | 20 o superior (probado con 24) | Compilar el frontend | https://nodejs.org |
| **uv** | 0.5 o superior | Instalar Python y las dependencias del backend | https://docs.astral.sh/uv/ |
| **Python** | 3.11 o superior | Backend (uv lo instala solo si falta) | — |
| **Blender** | 4.2 o superior | *Solo* si vas a subir archivos `.blend` desde la página | https://www.blender.org |
| **Git** | cualquiera | Clonar el repositorio | https://git-scm.com |

Instalar **uv** en Windows (PowerShell):

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

---

## 2. Instalación (primera vez)

```bash
git clone <URL-del-repositorio> VisorArquitectonico
cd VisorArquitectonico

# Frontend
cd frontend
npm install
npm run build          # genera frontend/dist

# Backend
cd ../backend
uv sync                # crea backend/.venv con FastAPI, SQLModel, etc.
```

> La carpeta `datos/` (base de datos y modelos) **no viene en el repositorio**: se crea sola la primera vez que arrancas.

### Configurar la ruta de Blender (opcional)

Por defecto el backend busca Blender en `E:\Blender\blender.exe`. Si lo tienes en otro sitio, define la variable `VISOR_BLENDER` antes de arrancar:

```powershell
# PowerShell (solo para esa ventana)
$env:VISOR_BLENDER = "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"

# o de forma permanente
setx VISOR_BLENDER "C:\Program Files\Blender Foundation\Blender 4.5\blender.exe"
```

Otras variables opcionales:

| Variable | Por defecto | Qué cambia |
|---|---|---|
| `VISOR_BLENDER` | `E:/Blender/blender.exe` | Ejecutable de Blender usado para convertir |
| `VISOR_DATOS` | `<repo>/datos` | Dónde se guardan `visor.db`, `proyectos/` y `subidas/` |
| `VISOR_FRONTEND` | `<repo>/frontend/dist` | Carpeta del frontend compilado |

---

## 3. Arrancar el visor

### Opción fácil (Windows)

Doble clic en **`Iniciar visor.cmd`**.
Compila el frontend si hace falta, arranca el servidor y abre el navegador en **http://localhost:8780**.
Para detenerlo, cierra la ventana negra o pulsa `Ctrl + C`.

### Opción manual

```bash
cd backend
uv run uvicorn app.main:create_app --factory --host 0.0.0.0 --port 8780
```

### Abrirlo desde el celular o la tablet

1. El PC y el celular deben estar en **la misma red Wi‑Fi**.
2. En el PC, ejecuta `ipconfig` y copia la **Dirección IPv4** del adaptador Wi‑Fi (ej. `192.168.1.25`).
3. En el celular abre `http://192.168.1.25:8780`.
4. Si no carga, permite Python/uvicorn en el **Firewall de Windows** (red privada) la primera vez que lo pida.

---

## 4. Usar la página

### Catálogo

- Muestra todos los proyectos con su nombre, descripción, número de capas y peso.
- **Abrir recorrido**: entra al visor 3D (solo cuando el proyecto está *listo*).
- **Reconvertir**: vuelve a convertir el proyecto con los archivos originales que se subieron.
- **Eliminar**: borra el proyecto, sus modelos y los originales (no se puede deshacer).

### Subir un proyecto

1. Pulsa **«+ Subir proyecto»**.
2. Escribe un **nombre** (y una descripción si quieres).
3. Elige el archivo, de una de estas tres formas:
   - **`.blend` con texturas empaquetadas** — la más sencilla. En Blender: *Archivo › Datos externos › Empaquetar recursos* y guarda.
   - **`.blend` + `.zip` de texturas** — si las texturas están en otra carpeta, comprime esa carpeta y súbela en «Texturas y recursos».
   - **Un solo `.zip` con todo** — el `.blend` principal se detecta solo (el más grande y menos anidado).
4. Pulsa **Subir**. Verás la barra de progreso de subida y luego el estado *procesando*.
5. La conversión se hace con Blender en segundo plano (puede tardar varios minutos; el límite es 3 horas). Cuando termine, el proyecto pasa a **listo** y aparece «Abrir recorrido».

**Cómo se convierte tu archivo:**

- Cada **colección principal** de Blender se convierte en una **capa** que se puede mostrar u ocultar (máximo 12).
- La capa de mayor tamaño se usa como **base**.
- Cada **cámara** de la escena se convierte en una **vista** del visor.
- Solo se exportan los objetos **visibles** y renderizables.

**Consejos para que salga bien:**

- Organiza el modelo en pocas colecciones con nombres claros (Terreno, Edificio, Vegetación…).
- Pon nombre descriptivo a las cámaras: ese nombre aparece en la lista de vistas.
- Los materiales procedurales complejos (mezclas, máscaras) aún no se hornean: pueden verse oscuros o sin color. Hornéalos a imagen antes de subir.
- La vegetación muy densa no se simplifica: reduce polígonos o instancias si el modelo va lento en el celular.

### Recorrer el modelo (visor 3D)

| Acción | Ratón (PC) | Pantalla táctil | Teclado (con el modelo enfocado) |
|---|---|---|---|
| Desplazarse | Arrastrar sobre el modelo | Arrastrar con un dedo | Flechas |
| Girar la vista | Arrastrar la esfera **Girar** | Arrastrar la esfera **Girar** | `Mayús` + flechas |
| Acercar / alejar | Rueda del ratón o botones **+ / −** | Pellizcar con dos dedos | — |

Controles de la barra:

- **Vistas**: saltos rápidos (órbita, cenital, panorámica…) y la lista **Cámaras de Blender**.
- **Restablecer**: vuelve a la primera vista.
- **Sombras**: activa o desactiva las sombras (desactívalas si va lento).
- **Capas**: muestra u oculta cada capa del proyecto.
- **Hora del día**: mueve el sol para ver la iluminación de mañana, mediodía o tarde.
- **Girar** (esfera): arrástrala para rotar; también se puede enfocar con `Tab` y girar con las **flechas**.
- Abajo se muestra el número de triángulos dibujados (útil para medir el rendimiento).

---

## 5. Desarrollo

Recarga en caliente del frontend:

```bash
# terminal 1 — backend
cd backend
uv run uvicorn app.main:create_app --factory --host 0.0.0.0 --port 8780 --reload

# terminal 2 — frontend
cd frontend
npm run dev            # http://localhost:5173 (reenvía /api al puerto 8780)
```

Pruebas y comprobaciones:

```bash
cd backend  && uv run pytest
cd frontend && npm test
cd frontend && npx tsc --noEmit
cd frontend && npm run build
```

Documentación interactiva de la API (con el backend encendido): http://localhost:8780/docs

---

## 6. Problemas frecuentes

| Síntoma | Solución |
|---|---|
| «Frontend sin compilar: ejecuta npm run build» | `cd frontend && npm install && npm run build` |
| `uv` / `npm` no se reconoce como comando | Instala uv o Node.js y abre una terminal nueva |
| El proyecto queda en **error**: «No se encontró Blender…» | Define `VISOR_BLENDER` con la ruta correcta y pulsa **Reconvertir** |
| Texturas rosas o faltantes | Empaqueta los recursos en el `.blend` o sube el `.zip` de texturas |
| Puerto 8780 ocupado | Cierra la otra ventana del visor, o arranca con `--port 8781` |
| El celular no abre la página | Misma Wi‑Fi, IP correcta y permiso en el Firewall de Windows |
| Va lento en el celular | Desactiva **Sombras** y oculta capas pesadas (vegetación, ciudad) |
| Quiero empezar de cero | Cierra el visor y borra la carpeta `datos/` |
