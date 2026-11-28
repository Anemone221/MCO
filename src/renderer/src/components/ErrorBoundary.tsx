import { Component, type ErrorInfo, type ReactNode } from 'react';
import { thrownMessage } from '../lib/errorReport';
import { reportRendererError } from '../lib/reportError';

interface Props {
  children: ReactNode;
  /**
   * 'page' wraps the routed page, so the sidebar stays usable when one page
   * fails; 'app' is the outer last resort around everything.
   */
  scope: 'page' | 'app';
  /**
   * Clears a caught error when it changes — the route, for the page boundary,
   * so navigating away from a broken page brings the next one up normally.
   */
  resetKey?: string;
}

interface State {
  error: unknown;
  failed: boolean;
}

/**
 * Without a boundary, an exception while rendering any page unmounts the whole
 * tree and leaves an empty window, navigation included. This catches it, shows
 * what failed with a way back, and sends the error to the main-process log so
 * Settings → Export logs carries it.
 *
 * Render errors only — React boundaries don't see event handlers or async work;
 * `installGlobalErrorReporting` logs those.
 */
export default class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, failed: false };

  static getDerivedStateFromError(error: unknown): State {
    return { error, failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    reportRendererError('boundary', error, info.componentStack ?? null);
  }

  override componentDidUpdate(prev: Props): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.reset();
  }

  private reset = (): void => {
    this.setState({ error: null, failed: false });
  };

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const { error } = this.state;
    const page = this.props.scope === 'page';
    return (
      <div className="page" data-testid={`error-boundary-${this.props.scope}`}>
        <div className="card page-error">
          <h3>{page ? 'This page failed to load' : 'MCO hit an error'}</h3>
          <p className="muted">
            {page
              ? 'Something went wrong while showing this page. The rest of MCO still works — use the sidebar, try the page again, or reload the window.'
              : 'Something went wrong while drawing the window. Reloading usually brings it back.'}{' '}
            Your data is not affected. The error has been written to the log (Settings → Export
            logs) for a bug report.
          </p>
          <div className="error-box">{thrownMessage(error)}</div>
          {error instanceof Error && error.stack && (
            <details>
              <summary className="muted">Technical details</summary>
              <pre className="page-error__stack">{error.stack}</pre>
            </details>
          )}
          <div className="toolbar__actions">
            {page && (
              <button type="button" onClick={this.reset} data-testid="error-boundary-retry">
                Try again
              </button>
            )}
            <button
              type="button"
              className={page ? 'ghost' : undefined}
              onClick={() => window.location.reload()}
              data-testid="error-boundary-reload"
            >
              Reload window
            </button>
          </div>
        </div>
      </div>
    );
  }
}
