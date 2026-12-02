import { direccionSol, elevacionGrados, etiquetaHora, luzSegunAltura } from '../visor/sol';

describe('etiquetaHora', () => {
  it.each([
    [6, '6:00 a. m.'],
    [9.25, '9:15 a. m.'],
    [12, '12:00 p. m.'],
    [15.5, '3:30 p. m.'],
    [18, '6:00 p. m.'],
  ])('%s → %s', (hora, texto) => expect(etiquetaHora(hora)).toBe(texto));
});

describe('direccionSol', () => {
  const largo = (v: number[]) => Math.hypot(...v);

  it('devuelve vectores unitarios', () => {
    for (let h = 6; h <= 18; h += 0.5) expect(largo(direccionSol(h))).toBeCloseTo(1, 6);
  });

  it('sale por el este y se pone por el oeste', () => {
    expect(direccionSol(6)[0]).toBeGreaterThan(0.9);
    expect(direccionSol(18)[0]).toBeLessThan(-0.9);
  });

  it('nunca queda bajo el horizonte', () => {
    for (const h of [0, 5, 6, 18, 23]) expect(direccionSol(h)[1]).toBeGreaterThan(0);
  });

  it('está más alto al mediodía que en la mañana y en la tarde', () => {
    const alto = (h: number) => direccionSol(h)[1];
    expect(alto(12)).toBeGreaterThan(alto(9));
    expect(alto(9)).toBeGreaterThan(alto(17));
    expect(elevacionGrados(alto(12))).toBe(72);
  });
});

describe('luzSegunAltura', () => {
  it('la luz es más cálida con el sol bajo', () => {
    expect(luzSegunAltura(0.1, true).calidez).toBeGreaterThan(luzSegunAltura(0.9, true).calidez);
    expect(luzSegunAltura(0.9, true).calidez).toBe(0);
  });

  it('con cielo HDR el relleno es menor', () => {
    expect(luzSegunAltura(0.5, true).relleno).toBeLessThan(luzSegunAltura(0.5, false).relleno);
  });
});
