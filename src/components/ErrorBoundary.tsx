import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
}

// Shows a message instead of a blank page when rendering fails.
export class ErrorBoundary extends React.Component {
  declare props: { children?: React.ReactNode };
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <div role="alert" className="h-screen w-full bg-black text-white flex flex-col items-center justify-center gap-6 p-6 text-center">
        <h1 className="text-4xl font-light italic serif">Something went wrong.</h1>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-full border border-white/20 px-6 py-3 text-sm font-bold hover:bg-white hover:text-black transition-colors"
        >
          Reload
        </button>
      </div>
    );
  }
}
