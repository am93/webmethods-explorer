import { Component, type ReactNode } from "react";

/** Without this, one render error blanks the whole app. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="grid h-screen place-content-center gap-3 p-6 text-center text-sm text-ink">
        <p>Something went wrong and the page could not be shown.</p>
        <p className="text-muted">{error.message}</p>
        <button className="justify-self-center rounded border border-line px-3 py-1 hover:bg-line" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
