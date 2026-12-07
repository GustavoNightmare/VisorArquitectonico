import type { Luz } from '../api';
import { brillosPorCanal, etiquetaPin, PINES_DEFECTO } from '../visor/luces';
import { etiquetaHora, nivelNoche } from '../visor/sol';

const luz = (id: string, canal: number | null, intensidad: number): Luz => ({
  id, nombre: id, posicion: [0, 0, 0], color: '#ffffff', intensidad, alcance: 10, canal, origen: 'usuario',
});

describe('nivelNoche', () => {
  it('es de día al mediodía y de noche a medianoche', () => {
    expect(nivelNoche(12)).toBe(0);
    expect(nivelNoche(0)).toBe(1);
    expect(nivelNoche(24)).toBe(1);
    expect(nivelNoche(21)).toBe(1);
    expect(nivelNoche(3)).toBe(1);
  });
  it('cambia de forma gradual en el atardecer', () => {
    const atardecer = [17, 17.5, 18, 18.5, 19].map(nivelNoche);
    for (let i = 1; i < atardecer.length; i += 1) expect(atardecer[i]).toBeGreaterThanOrEqual(atardecer[i - 1]);
    expect(nivelNoche(18)).toBeGreaterThan(0.2);
    expect(nivelNoche(18)).toBeLessThan(0.8);
  });
});

describe('etiquetaHora en 24 h', () => {
  it.each([
    [0, '12:00 a. m.'],
    [20, '8:00 p. m.'],
    [23.75, '11:45 p. m.'],
    [24, '12:00 a. m.'],
  ])('%s → %s', (hora, texto) => expect(etiquetaHora(hora)).toBe(texto));
});

describe('etiquetaPin', () => {
  it('muestra el GPIO de cada canal', () => {
    expect(etiquetaPin(0, PINES_DEFECTO)).toBe('GPIO 25');
    expect(etiquetaPin(3, PINES_DEFECTO)).toBe('GPIO 14');
    expect(etiquetaPin(9, [25, 26])).toBe('Salida 10 (sin pin)');
  });
});

describe('brillosPorCanal (ESP32)', () => {
  const luces = [luz('a', 0, 80), luz('b', 2, 30), luz('c', 2, 60), luz('d', null, 100)];
  it('de día todo apagado', () => {
    expect(brillosPorCanal(luces, 0)).toEqual([{ canal: 0, brillo: 0 }, { canal: 2, brillo: 0 }]);
  });
  it('de noche cada canal toma la luz más fuerte y las luces sin canal no cuentan', () => {
    expect(brillosPorCanal(luces, 1)).toEqual([{ canal: 0, brillo: 80 }, { canal: 2, brillo: 60 }]);
  });
  it('en el crepúsculo se atenúa', () => {
    expect(brillosPorCanal([luz('a', 1, 100)], 0.5)).toEqual([{ canal: 1, brillo: 50 }]);
  });
});
