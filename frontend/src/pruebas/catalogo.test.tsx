import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import * as api from '../api';
import Catalogo from '../paginas/Catalogo';

const proyecto = (p: Partial<api.ProyectoResumen>): api.ProyectoResumen => ({
  slug: 'parque-paso49', nombre: 'Parque paso 49', descripcion: '', estado: 'listo', mensaje: '', capas: 5, bytes: 193_000_000, ...p,
});

function responder(...respuestas: unknown[]) {
  const fn = vi.fn();
  for (const r of respuestas) {
    fn.mockImplementationOnce(() => Promise.resolve(
      r instanceof Response ? r : new Response(JSON.stringify(r), { status: 200 }),
    ));
  }
  vi.stubGlobal('fetch', fn);
  return fn;
}

const pintar = () => render(<MemoryRouter><Catalogo /></MemoryRouter>);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Catálogo', () => {
  it('muestra los proyectos con enlace al recorrido', async () => {
    responder([proyecto({ descripcion: 'Parque' })]);
    pintar();
    expect(await screen.findByRole('heading', { name: 'Parque paso 49' })).toBeInTheDocument();
    expect(screen.getByText(/5 capas · 193 MB/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Abrir recorrido' })).toHaveAttribute('href', '/proyectos/parque-paso49');
  });

  it('indica cuando no hay proyectos', async () => {
    responder([]);
    pintar();
    expect(await screen.findByText('Aún no hay proyectos')).toBeInTheDocument();
  });

  it('muestra el error y permite reintentar', async () => {
    const fetch = responder(new Response('{}', { status: 500 }), [proyecto({ slug: 'a', nombre: 'Casa A', capas: 1, bytes: 1_500_000 })]);
    pintar();
    expect(await screen.findByRole('alert')).toHaveTextContent('El servidor respondió 500');
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('heading', { name: 'Casa A' })).toBeInTheDocument();
    expect(screen.getByText(/1 capa · 1,5 MB/)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('un proyecto en conversión no se puede abrir y se actualiza solo hasta quedar listo', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetch = responder(
      [proyecto({ slug: 'casa', nombre: 'Casa', estado: 'procesando', mensaje: 'Exportando capa 1/3 Terreno' })],
      [proyecto({ slug: 'casa', nombre: 'Casa', estado: 'listo', mensaje: 'Convertido desde casa.blend en 0.1 min.', capas: 3 })],
    );
    pintar();
    expect(await screen.findByText(/Convirtiendo · Exportando capa 1\/3 Terreno/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Abrir recorrido' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Eliminar Casa' })).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(await screen.findByRole('link', { name: 'Abrir recorrido' })).toBeInTheDocument();
    expect(screen.getByText('Convertido desde casa.blend en 0.1 min.')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('muestra el error de conversión y permite eliminar', async () => {
    const fetch = responder(
      [proyecto({ slug: 'mala', nombre: 'Mala', estado: 'error', mensaje: 'No se encontró ningún archivo .blend' })],
      new Response(null, { status: 204 }),
      [],
    );
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    pintar();
    expect(await screen.findByText('No se pudo convertir: No se encontró ningún archivo .blend')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Eliminar Mala' }));
    expect(await screen.findByText('Se eliminó «Mala».')).toBeInTheDocument();
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/proyectos/mala', { method: 'DELETE' });
  });
});

describe('Subir proyecto', () => {
  const blend = new File(['BLENDER'], 'casa.blend');
  const texturas = new File(['PK'], 'texturas.zip');

  it('valida antes de subir', async () => {
    responder([]);
    const subir = vi.spyOn(api, 'subirProyecto');
    pintar();
    await userEvent.click(await screen.findByRole('button', { name: '+ Subir proyecto' }));
    await userEvent.click(screen.getByRole('button', { name: 'Subir y convertir' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Escribe un nombre');
    await userEvent.type(screen.getByLabelText('Nombre'), 'Casa');
    await userEvent.click(screen.getByRole('button', { name: 'Subir y convertir' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Elige el archivo');
    await userEvent.upload(screen.getByLabelText('Archivo de Blender'), new File(['x'], 'casa.obj'), { applyAccept: false });
    await userEvent.click(screen.getByRole('button', { name: 'Subir y convertir' }));
    expect(screen.getByRole('alert')).toHaveTextContent('debe ser .blend, .zip, .rar o .7z');
    expect(subir).not.toHaveBeenCalled();
  });

  it('sube el .blend con el zip de texturas, muestra el avance y agrega la tarjeta', async () => {
    responder([], [proyecto({ slug: 'casa', nombre: 'Casa', estado: 'procesando', mensaje: 'En cola para convertir…' })]);
    let avanzar: (f: number) => void = () => {};
    let terminar: (p: api.ProyectoResumen) => void = () => {};
    const subir = vi.spyOn(api, 'subirProyecto').mockImplementation((_d, alAvanzar) => {
      avanzar = alAvanzar;
      return new Promise(r => { terminar = r; });
    });
    pintar();
    await userEvent.click(await screen.findByRole('button', { name: '+ Subir proyecto' }));
    await userEvent.type(screen.getByLabelText('Nombre'), 'Casa');
    await userEvent.upload(screen.getByLabelText('Archivo de Blender'), blend);
    await userEvent.upload(screen.getByLabelText(/Texturas y recursos/), texturas);
    await userEvent.click(screen.getByRole('button', { name: 'Subir y convertir' }));

    expect(subir).toHaveBeenCalledWith(
      expect.objectContaining({ nombre: 'Casa', archivo: blend, texturas }), expect.any(Function), expect.any(AbortSignal),
    );
    act(() => avanzar(0.42));
    expect(screen.getByText(/Subiendo… 42 %/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subiendo…' })).toBeDisabled();

    await act(async () => terminar(proyecto({ slug: 'casa', nombre: 'Casa', estado: 'procesando' })));
    expect(await screen.findByText(/«Casa» se subió/)).toBeInTheDocument();
    expect(await screen.findByText(/Convirtiendo · En cola para convertir…/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Subir y convertir' })).not.toBeInTheDocument();
  });

  it('muestra el error del servidor y deja reintentar', async () => {
    responder([]);
    vi.spyOn(api, 'subirProyecto').mockRejectedValue(new api.ErrorApi(400, 'El .zip no contiene ningún archivo .blend'));
    pintar();
    await userEvent.click(await screen.findByRole('button', { name: '+ Subir proyecto' }));
    await userEvent.type(screen.getByLabelText('Nombre'), 'Casa');
    await userEvent.upload(screen.getByLabelText('Archivo de Blender'), new File(['PK'], 'todo.zip'));
    await userEvent.click(screen.getByRole('button', { name: 'Subir y convertir' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('El .zip no contiene ningún archivo .blend.');
    expect(screen.getByRole('button', { name: 'Subir y convertir' })).toBeEnabled();
  });
});
