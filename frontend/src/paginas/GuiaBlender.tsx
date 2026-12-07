interface Props {
  alCerrar: () => void;
  alIrASubir: () => void;
}

export default function GuiaBlender({ alCerrar, alIrASubir }: Props) {
  return (
    <section className="guia" aria-labelledby="titulo-guia">
      <div className="guia-cabecera">
        <div>
          <p className="caps">Guía de preparación y subida</p>
          <h2 id="titulo-guia">Cómo exportar desde Blender y subir proyectos</h2>
        </div>
        <button type="button" onClick={alCerrar}>Cerrar</button>
      </div>

      <p className="guia-resumen">
        No necesitas exportar manualmente a GLB: el servidor recibe tu archivo <b>.blend</b> (o un <b>.zip</b>, <b>.rar</b> o <b>.7z</b>) y lo
        convierte automáticamente a capas 3D optimizadas para la web. Para que salgan los colores, materiales y texturas
        sin errores, sigue estos pasos antes de subir.
      </p>

      <div className="guia-grid">
        <article className="guia-bloque">
          <h3>1. Materiales, colores y texturas</h3>
          <ul>
            <li>
              <b>Usa Principled BSDF:</b> el visor usa estándar web glTF/PBR. Conecta <i>Base Color</i>,{' '}
              <i>Roughness</i>, <i>Metallic</i> y <i>Normal</i> al nodo <b>Principled BSDF</b>.
            </li>
            <li>
              <b>Materiales procedurales (nodos de ruido, mezclas, máscaras):</b> no se exportan solos a la web y
              pueden verse grises u oscuros. Hornéalos (<b>Bake</b> en Cycles) a imágenes (Diffuse, Roughness, Normal) y
              conéctalas como <i>Image Texture</i>.
            </li>
            <li>
              <b>Empaqueta las texturas (opción más fácil):</b> en Blender ve a{' '}
              <code>Archivo › Datos externos › Empaquetar recursos</code> (<i>File › External Data › Pack Resources</i>)
              y guarda el <code>.blend</code>.
            </li>
            <li>
              <b>Si no empaquetas:</b> comprime la carpeta de texturas en un <code>.zip</code> para subirla aparte, o
              mete el <code>.blend</code> + texturas en un mismo <code>.zip</code>. El sistema las reenlaza por nombre.
            </li>
            <li>
              <b>Cielo HDRI (opcional):</b> si el <i>World</i> tiene un <i>Environment Texture</i> con un archivo{' '}
              <code>.hdr</code> (empaquetado o en el <code>.zip</code>), se usará como cielo e iluminación.
            </li>
          </ul>
        </article>

        <article className="guia-bloque">
          <h3>2. Estructura del archivo en Blender</h3>
          <ul>
            <li>
              <b>Colecciones = Capas:</b> cada colección principal del <i>Outliner</i> se convierte en una capa que se
              puede mostrar u ocultar en el visor (máximo 12). Usa nombres claros: <code>Terreno</code>,{' '}
              <code>Estructura</code>, <code>Vegetación</code>.
            </li>
            <li>
              <b>Cámaras = Vistas:</b> cada cámara visible en la escena aparece en la lista <b>Cámaras de Blender</b>.
              Ponles nombres descriptivos (ej. <code>Fachada</code>, <code>Sala</code>).
            </li>
            <li>
              <b>Visibilidad:</b> solo se exportan objetos <b>visibles</b> (ícono de ojo activo) y{' '}
              <b>renderizables</b> (ícono de cámara activo).
            </li>
            <li>
              <b>Rendimiento en celular:</b> reduce polígonos en vegetación muy densa o mobiliario pesado para que el
              recorrido sea fluido.
            </li>
          </ul>
        </article>

        <article className="guia-bloque">
          <h3>3. Opciones de exportación glTF / GLB</h3>
          <ul>
            <li>
              Si quieres probar o revisar cómo exporta Blender manualmente, ve a{' '}
              <code>Archivo › Exportar › glTF 2.0 (.glb/.gltf)</code>.
            </li>
            <li>
              <b>Formato:</b> <code>glTF Binary (.glb)</code> para incluir geometría y texturas en un solo archivo.
            </li>
            <li>
              <b>Datos (Data › Mesh):</b> activa <b>Apply Modifiers</b>, <b>UVs</b> y <b>Normals</b> para conservar
              formas y mapeo de texturas.
            </li>
            <li>
              <b>Materiales:</b> deja <b>Materials › Export</b> activado y formato de imagen en <b>Automatic</b>.
            </li>
            <li>
              <b>Importante:</b> para publicar en esta plataforma, sube siempre el <code>.blend</code> o{' '}
              <code>.zip</code> en <i>+ Subir proyecto</i>; el servidor ejecuta esta exportación por colección.
            </li>
          </ul>
        </article>

        <article className="guia-bloque">
          <h3>4. Paso a paso para subir un proyecto</h3>
          <ol>
            <li>Pulsa el botón <b>«+ Subir proyecto»</b> en el catálogo.</li>
            <li>Escribe un <b>Nombre</b> y, si quieres, una <b>Descripción</b>.</li>
            <li>
              En <b>Archivo de Blender</b>, elige tu <code>.blend</code> (con texturas empaquetadas) o el{' '}
              <code>.zip</code> completo.
            </li>
            <li>
              Si las texturas están sueltas en otra carpeta, comprímela en <code>.zip</code> y adjúntala en{' '}
              <b>Texturas y recursos</b>.
            </li>
            <li>
              Pulsa <b>«Subir y convertir»</b>. Espera a que termine el estado <i>Convirtiendo</i> y luego pulsa{' '}
              <b>«Abrir recorrido»</b>.
            </li>
          </ol>
        </article>
      </div>

      <div className="guia-check">
        <p className="caps">Checklist rápido antes de subir</p>
        <p>
          Materiales con <b>Principled BSDF</b> · Procedurales horneados · Recursos empaquetados (o en <code>.zip</code>) ·
          Colecciones ordenadas · Cámaras visibles con nombre.
        </p>
      </div>

      <div className="acciones">
        <button type="button" className="principal" onClick={alIrASubir}>+ Subir proyecto ahora</button>
        <button type="button" onClick={alCerrar}>Cerrar guía</button>
      </div>
    </section>
  );
}
