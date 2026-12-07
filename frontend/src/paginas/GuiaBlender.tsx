import { IconoCerrar, IconoCheck, IconoMas } from '../visor/iconos';

interface Props {
  alCerrar: () => void;
  alIrASubir: () => void;
}

const ANTES_DE_SUBIR = [
  <>Materiales hechos con <b>Principled BSDF</b>.</>,
  <>Materiales procedurales <b>horneados</b> a imágenes.</>,
  <>Texturas <b>empaquetadas</b> en el .blend, o en un comprimido aparte.</>,
  <>Colecciones con <b>nombres claros</b>: cada una será una capa.</>,
  <>Cámaras visibles y con nombre: cada una será una vista.</>,
];

/** Guía de lectura: qué preparar en Blender y cómo subirlo. */
export default function GuiaBlender({ alCerrar, alIrASubir }: Props) {
  return (
    <section className="guia panel" aria-labelledby="titulo-guia">
      <header className="panel-cabecera">
        <h2 id="titulo-guia">Cómo preparar y subir un proyecto de Blender</h2>
        <button type="button" className="boton-icono" aria-label="Cerrar guía" title="Cerrar" onClick={alCerrar}><IconoCerrar /></button>
      </header>

      <p className="guia-resumen">
        No hace falta exportar nada a mano: el servidor recibe tu archivo <b>.blend</b> (o un <b>.zip</b>, <b>.rar</b>
        o <b>.7z</b> con él y sus texturas) y lo convierte en capas 3D optimizadas para la web. Revisa esto antes de
        subir para que salgan bien los colores, materiales y texturas.
      </p>

      <div className="guia-lista-previa">
        <h3>Antes de subir</h3>
        <ul>
          {ANTES_DE_SUBIR.map((texto, i) => <li key={i}><IconoCheck /><span>{texto}</span></li>)}
        </ul>
      </div>

      <div className="guia-secciones">
        <section>
          <h3>Materiales, colores y texturas</h3>
          <ul>
            <li>
              <b>Principled BSDF:</b> el visor usa el estándar web glTF/PBR. Conecta <i>Base Color</i>, <i>Roughness</i>,{' '}
              <i>Metallic</i> y <i>Normal</i> a ese nodo.
            </li>
            <li>
              <b>Procedurales</b> (ruido, mezclas, máscaras): no pasan solos a la web y se ven grises u oscuros. Hornéalos
              con <i>Bake</i> en Cycles a imágenes y conéctalas como <i>Image Texture</i>.
            </li>
            <li>
              <b>Empaquetar (lo más fácil):</b> <span className="ruta-menu">Archivo › Datos externos › Empaquetar recursos</span> y
              guarda el .blend.
            </li>
            <li>
              <b>Sin empaquetar:</b> comprime la carpeta de texturas y súbela aparte, o mete el .blend y las texturas en un
              mismo comprimido. Se reenlazan por nombre de archivo, aunque las rutas sean de otro computador.
            </li>
            <li>
              <b>Cielo HDRI (opcional):</b> si el <i>World</i> usa un <i>Environment Texture</i> con un <code>.hdr</code>, se usa
              como cielo e iluminación.
            </li>
          </ul>
        </section>

        <section>
          <h3>Cómo se organiza en el visor</h3>
          <ul>
            <li>
              <b>Colecciones = capas:</b> cada colección principal del <i>Outliner</i> se puede mostrar u ocultar (hasta 12).
              Usa nombres como <i>Terreno</i>, <i>Estructura</i>, <i>Vegetación</i>.
            </li>
            <li>
              <b>Cámaras = vistas:</b> cada cámara visible aparece en <i>Cámaras de Blender</i>. Ponles nombres que se
              entiendan, como <i>Fachada</i> o <i>Sala</i>.
            </li>
            <li>
              <b>Visibilidad:</b> solo se exportan objetos visibles (ojo activo) y renderizables (cámara activa).
            </li>
            <li>
              <b>Luces:</b> las luces puntuales de Blender aparecen en el modo noche; luego puedes moverlas o agregar más
              desde <i>Editar luces</i>.
            </li>
            <li>
              <b>Celulares:</b> si la vegetación o el mobiliario son muy densos, el recorrido va más lento en teléfonos.
            </li>
          </ul>
        </section>

        <section>
          <h3>Paso a paso para subir</h3>
          <ol>
            <li>Pulsa <b>Subir proyecto</b> en el catálogo.</li>
            <li>Escribe un <b>nombre</b> y, si quieres, una descripción.</li>
            <li>En <b>Archivo de Blender</b>, elige el .blend (con texturas empaquetadas) o el comprimido completo.</li>
            <li>Si las texturas van aparte, ponlas en <b>Texturas y recursos</b>.</li>
            <li>Pulsa <b>Subir y convertir</b>. Cuando la tarjeta diga <i>Listo</i>, ábrelo con <b>Abrir recorrido</b>.</li>
            <li>Si faltó alguna textura, el proyecto te avisa y puedes subirla después sin repetir todo.</li>
          </ol>
        </section>
      </div>

      <div className="acciones">
        <button type="button" className="principal con-icono" onClick={alIrASubir}><IconoMas /> Subir un proyecto</button>
        <button type="button" onClick={alCerrar}>Cerrar guía</button>
      </div>
    </section>
  );
}
