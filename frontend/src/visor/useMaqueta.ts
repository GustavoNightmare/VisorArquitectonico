import { useEffect, useRef, useState } from 'react';
import { enviarEstadoMaqueta, estadoMaqueta, type EstadoMaqueta, type Luz } from '../api';
import { brillosPorCanal } from './luces';

const CADA_MS = 4000;

/**
 * Consulta si la maqueta física (ESP32) está conectada y, si lo está y la sincronización está
 * activa, le envía el estado de noche y el brillo de cada canal. Si la maqueta o el servidor no
 * responden, no pasa nada: el visor sigue funcionando igual.
 */
export function useMaqueta(slug: string, luces: Luz[], noche: number, sincronizar: boolean) {
  const [estado, setEstado] = useState<EstadoMaqueta | null>(null);
  const conectada = Boolean(estado?.conectada);
  const ultimoEnvio = useRef('');

  useEffect(() => {
    let vivo = true;
    let temporizador = 0;
    const control = new AbortController();
    const consultar = async () => {
      try {
        const e = await estadoMaqueta(control.signal);
        if (vivo) setEstado(e);
      } catch {
        if (vivo) setEstado(null);
      }
      if (vivo) temporizador = window.setTimeout(consultar, document.hidden ? CADA_MS * 3 : CADA_MS);
    };
    void consultar();
    return () => {
      vivo = false;
      clearTimeout(temporizador);
      control.abort();
    };
  }, []);

  useEffect(() => {
    if (!conectada || !sincronizar) {
      ultimoEnvio.current = '';
      return;
    }
    const nivel = Math.round(noche * 20) / 20; // evita mandar cambios mínimos mientras se arrastra la hora
    const cuerpo = { noche: nivel >= 0.5, canales: brillosPorCanal(luces, nivel), proyecto: slug };
    const firma = JSON.stringify(cuerpo);
    if (firma === ultimoEnvio.current) return;
    const t = window.setTimeout(() => {
      enviarEstadoMaqueta(cuerpo)
        .then(e => { ultimoEnvio.current = firma; setEstado(e); })
        .catch(() => { /* sin servidor o sin maqueta: se ignora */ });
    }, 250);
    return () => clearTimeout(t);
  }, [conectada, sincronizar, noche, luces, slug]);

  return estado;
}
