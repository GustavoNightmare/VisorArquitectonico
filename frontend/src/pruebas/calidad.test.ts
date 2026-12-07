import type { Proyecto } from '../api';
import { calidadesDisponibles, calidadInicial, guardarCalidad, urlCapa } from '../visor/calidad';

const proyecto = (conLiviana: boolean, conMedia: boolean): Proyecto => ({
  slug: 'p', nombre: 'P', descripcion: '', estado: 'listo', mensaje: '', hora_inicial: 12, cielo_url: null, vistas: [],
  bytes: 100, bytes_liviano: conLiviana ? 10 : null, bytes_media: conMedia ? 30 : null,
  capas: [{
    clave: 'a', etiqueta: 'A', base: true, bytes: 100, url: '/c.glb',
    url_liviana: conLiviana ? '/c.liviana.glb' : null, url_media: conMedia ? '/c.media.glb' : null,
  }],
});

const comoCelular = (si: boolean) => {
  window.matchMedia = ((q: string) => ({ matches: si && q.includes('coarse') })) as unknown as typeof window.matchMedia;
  Object.defineProperty(window, 'innerWidth', { value: si ? 400 : 1400, configurable: true });
};

describe('calidad del modelo', () => {
  beforeEach(() => localStorage.clear());

  it('lista solo las versiones que existen', () => {
    expect(calidadesDisponibles(proyecto(true, true))).toEqual(['liviana', 'media', 'completa']);
    expect(calidadesDisponibles(proyecto(true, false))).toEqual(['liviana', 'completa']);
    expect(calidadesDisponibles(proyecto(false, false))).toEqual(['completa']);
  });

  it('en celular abre la media; sin media, la ligera; en PC, la completa', () => {
    comoCelular(true);
    expect(calidadInicial(proyecto(true, true))).toBe('media');
    expect(calidadInicial(proyecto(true, false))).toBe('liviana');
    comoCelular(false);
    expect(calidadInicial(proyecto(true, true))).toBe('completa');
  });

  it('recuerda la elección si esa versión existe', () => {
    comoCelular(true);
    guardarCalidad('liviana');
    expect(calidadInicial(proyecto(true, true))).toBe('liviana');
    guardarCalidad('media');
    expect(calidadInicial(proyecto(true, false))).toBe('liviana');
  });

  it('elige la dirección de cada versión', () => {
    const c = proyecto(true, true).capas[0];
    expect(urlCapa(c, 'liviana')).toBe('/c.liviana.glb');
    expect(urlCapa(c, 'media')).toBe('/c.media.glb');
    expect(urlCapa(c, 'completa')).toBe('/c.glb');
  });
});
