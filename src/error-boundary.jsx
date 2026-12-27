import React from "react";

export class ErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("Hirevia AI render error", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <main className="wrap app-error" role="alert">
          <h1>We could not load this page</h1>
          <p className="muted">
            Hirevia AI encountered an unexpected rendering error. Reload the application to try again.
          </p>
          <div className="app-error-actions">
            <button type="button" className="primary" onClick={() => window.location.reload()}>
              Retry
            </button>
            <a className="back-to-dashboard" href="/">Back to Dashboard</a>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}
