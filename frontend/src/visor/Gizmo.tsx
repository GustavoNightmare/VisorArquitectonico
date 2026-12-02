import { useEffect, useRef } from 'react';
import type { MotorParque } from './motor';

interface Props {
  motor: () => MotorParque | null;
  activo: boolean;
  ejesRef: React.RefObject<(SVGGElement | null)[]>;
}

const EJES = [
  { eje: 'x', color: '#a53639' },
  { eje: 'y', color: '#3a6834' },
  { eje: 'z', color: '#36638a' },
];

/** Esfera flotante: arrastrar gira e inclina la cámara alrededor del punto que se mira. */
export default function Gizmo({ motor, activo, ejesRef }: Props) {
  const boton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const el = boton.current;
    if (!el) return;
    let arrastre: { id: number; x: number; y: number } | null = null;
    let movido = false;
    const abajo = (e: PointerEvent) => {
      if (e.button !== 0 || arrastre) return;
      arrastre = { id: e.pointerId, x: e.clientX, y: e.clientY };
      movido = false;
      el.setPointerCapture(e.pointerId);
    };
    const mover = (e: PointerEvent) => {
      if (!arrastre || e.pointerId !== arrastre.id) return;
      const dx = e.clientX - arrastre.x;
      const dy = e.clientY - arrastre.y;
      if (!movido && Math.hypot(dx, dy) < 3) return;
      movido = true;
      arrastre.x = e.clientX;
      arrastre.y = e.clientY;
      motor()?.orbitar(-dx * 0.015, -dy * 0.015);
    };
    const soltar = (e: PointerEvent) => {
      if (arrastre?.id === e.pointerId) arrastre = null;
    };
    const clic = (e: MouseEvent) => {
      if (!movido || e.detail === 0) motor()?.orbitar(-0.2, 0);
      movido = false;
    };
    const tecla = (e: KeyboardEvent) => {
      const paso = ({ ArrowLeft: [0.12, 0], ArrowRight: [-0.12, 0], ArrowUp: [0, -0.12], ArrowDown: [0, 0.12] } as Record<string, [number, number]>)[e.key];
      if (!paso) return;
      e.preventDefault();
      motor()?.orbitar(...paso);
    };
    el.addEventListener('pointerdown', abajo);
    el.addEventListener('pointermove', mover);
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.addEventListener(t, soltar);
    el.addEventListener('click', clic);
    el.addEventListener('keydown', tecla);
    return () => {
      el.removeEventListener('pointerdown', abajo);
      el.removeEventListener('pointermove', mover);
      for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.removeEventListener(t, soltar);
      el.removeEventListener('click', clic);
      el.removeEventListener('keydown', tecla);
    };
  }, [motor]);

  return (
    <div className="orbit-widget" hidden={!activo}>
      <button ref={boton} type="button" id="orbit-gizmo" className="orbit-gizmo" aria-label="Girar la vista" aria-describedby="orbit-instrucciones" disabled={!activo}>
        <svg viewBox="0 0 72 72" aria-hidden="true">
          <circle cx="36" cy="36" r="29" fill="none" stroke="#c9cdc0" />
          <circle cx="36" cy="36" r="2.5" fill="#53665a" />
          <g fontFamily="Arial,sans-serif" fontSize="8" textAnchor="middle" dominantBaseline="central">
            {EJES.map(({ eje, color }, i) => (
              <g key={eje} data-axis={eje} color={color} ref={el => { ejesRef.current![i] = el; }}>
                <line x1="36" y1="36" x2="36" y2="36" stroke="currentColor" />
                <circle r="7" cx="36" cy="36" fill="currentColor" />
                <text x="36" y="36" fill="white">{eje.toUpperCase()}</text>
              </g>
            ))}
          </g>
        </svg>
      </button>
      <span className="caps" aria-hidden="true">Girar</span>
      <span className="sr" id="orbit-instrucciones">Arrastra para girar. Con el control enfocado usa las flechas, o pulsa Entrar para girar un paso.</span>
    </div>
  );
}
