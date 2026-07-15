/**
 * Last line of defence for the render tree. A thrown error in any component
 * below this boundary would otherwise blank the whole page; here it becomes a
 * readable card with a reload, and the details go to the console for debugging.
 *
 * Note: this catches errors thrown during React rendering. The MapLibre instance
 * lives in an effect and reports its own failures through the offline overlay and
 * the map `error` handler, not here.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}
interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Detailed context for debugging — never the bare event.
    console.error('[app] render error:', error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="offline-overlay" role="alert">
        <div className="oo-box">
          <div className="oo-title">Что-то пошло не так</div>
          <p className="oo-text">
            Интерфейс наткнулся на ошибку и остановился. Данные не потеряны — обычно помогает перезагрузка
            страницы.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Перезагрузить
          </button>
        </div>
      </div>
    );
  }
}
