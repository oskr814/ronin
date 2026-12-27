import { goHome } from './state.js';

// An address that opens nothing: mistyped, of a page that isn't turned on
// (Métricas) or of one the person can't see (Despliegues). The API doesn't
// say which, so neither does this.
export function NotFound() {
  return (
    <div className="today">
      <h1>Página no encontrada</h1>
      <p className="lead">Puede que la dirección esté mal escrita, que la página no esté activada o que tu cuenta no tenga acceso.</p>
      <button className="btn-s primary" onClick={goHome}>
        Ir a Hoy
      </button>
    </div>
  );
}
