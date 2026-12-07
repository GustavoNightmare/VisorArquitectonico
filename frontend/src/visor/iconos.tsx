import type { ReactNode, SVGProps } from 'react';

/** Iconos de trazo (1.75 px, 20×20), dibujados a mano para mantener un solo estilo en el visor. */
function Icono({ children, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth={1.75}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}
    >
      {children}
    </svg>
  );
}

export const IconoSol = () => (
  <Icono>
    <circle cx="10" cy="10" r="3.4" />
    <path d="M10 2.2v1.9M10 15.9v1.9M2.2 10h1.9M15.9 10h1.9M4.5 4.5l1.3 1.3M14.2 14.2l1.3 1.3M4.5 15.5l1.3-1.3M14.2 5.8l1.3-1.3" />
  </Icono>
);

export const IconoLuna = () => (
  <Icono>
    <path d="M15.8 12.4A6.4 6.4 0 0 1 7.6 4.2a6.4 6.4 0 1 0 8.2 8.2Z" />
  </Icono>
);

export const IconoMas = () => (
  <Icono><path d="M10 4.5v11M4.5 10h11" /></Icono>
);

export const IconoMenos = () => (
  <Icono><path d="M4.5 10h11" /></Icono>
);

export const IconoCentrar = () => (
  <Icono>
    <path d="M3.5 7V3.5H7M13 3.5h3.5V7M16.5 13v3.5H13M7 16.5H3.5V13" />
    <circle cx="10" cy="10" r="2.2" />
  </Icono>
);

export const IconoBombillo = () => (
  <Icono>
    <path d="M7.4 13.6c0-1.6-2.4-2.9-2.4-5.6a5 5 0 0 1 10 0c0 2.7-2.4 4-2.4 5.6" />
    <path d="M7.6 16.2h4.8M8.4 18.4h3.2" />
  </Icono>
);

export const IconoCheck = () => (
  <Icono><path d="m4.5 10.4 3.4 3.4 7.6-7.6" /></Icono>
);

export const IconoCerrar = () => (
  <Icono><path d="m5.5 5.5 9 9M14.5 5.5l-9 9" /></Icono>
);

export const IconoSombra = () => (
  <Icono>
    <path d="M6.5 12.5V5.5h4v7" />
    <path d="M10.5 12.5 16 15.5H3.5l3-3h4Z" fill="currentColor" fillOpacity=".25" />
  </Icono>
);

export const IconoCapas = () => (
  <Icono>
    <path d="m10 3.2 7 3.6-7 3.6-7-3.6 7-3.6Z" />
    <path d="m3 10.2 7 3.6 7-3.6M3 13.6l7 3.6 7-3.6" />
  </Icono>
);

export const IconoCamara = () => (
  <Icono>
    <rect x="2.8" y="5.8" width="10.4" height="8.4" rx="1.4" />
    <path d="m13.2 8.8 4-2.3v7l-4-2.3" />
  </Icono>
);

export const IconoSubir = () => (
  <Icono>
    <path d="M10 13V3.8M6.3 7.3 10 3.6l3.7 3.7" />
    <path d="M3.5 12.5v2.7a1.3 1.3 0 0 0 1.3 1.3h10.4a1.3 1.3 0 0 0 1.3-1.3v-2.7" />
  </Icono>
);

export const IconoAyuda = () => (
  <Icono>
    <circle cx="10" cy="10" r="7.2" />
    <path d="M7.9 7.8a2.2 2.2 0 1 1 3.1 2c-.6.3-1 .8-1 1.5v.3" />
    <circle cx="10" cy="14.1" r=".3" fill="currentColor" />
  </Icono>
);

export const IconoArchivo = () => (
  <Icono>
    <path d="M11.5 2.8H5.6a1.3 1.3 0 0 0-1.3 1.3v11.8a1.3 1.3 0 0 0 1.3 1.3h8.8a1.3 1.3 0 0 0 1.3-1.3V7Z" />
    <path d="M11.3 2.9V7h4.2" />
  </Icono>
);

export const IconoAlerta = () => (
  <Icono>
    <path d="M8.6 3.6 2.7 14a1.6 1.6 0 0 0 1.4 2.4h11.8a1.6 1.6 0 0 0 1.4-2.4L11.4 3.6a1.6 1.6 0 0 0-2.8 0Z" />
    <path d="M10 7.8v3.4" />
    <circle cx="10" cy="13.9" r=".3" fill="currentColor" />
  </Icono>
);

export const IconoRecargar = () => (
  <Icono>
    <path d="M15.8 8.4A6 6 0 0 0 4.6 7M4.2 11.6a6 6 0 0 0 11.2 1.4" />
    <path d="M4.3 3.6V7h3.4M15.7 16.4V13h-3.4" />
  </Icono>
);

export const IconoBasura = () => (
  <Icono>
    <path d="M3.8 5.6h12.4M8 5.4V3.8h4v1.6M5.4 5.6l.7 10.3a1.2 1.2 0 0 0 1.2 1.1h5.4a1.2 1.2 0 0 0 1.2-1.1l.7-10.3" />
  </Icono>
);

export const IconoFlechaIzquierda = () => (
  <Icono><path d="M15.5 10h-11M8.6 5.6 4.3 10l4.3 4.4" /></Icono>
);

export const IconoFlechaDerecha = () => (
  <Icono><path d="M4.5 10h11M11.4 5.6l4.3 4.4-4.3 4.4" /></Icono>
);

export const IconoMaqueta = () => (
  <Icono>
    <path d="M3 15.5h14M5 15.5V9.5l5-3.5 5 3.5v6" />
    <path d="M8.5 15.5v-3h3v3" />
  </Icono>
);
