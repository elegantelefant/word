// ABOUTME: React error boundary — catches render errors and shows fallback UI.
// ABOUTME: Prevents the entire task pane from going blank on uncaught exceptions.

import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  resetKey: number;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  private handleReset = () => {
    this.setState((prev) => ({ error: null, resetKey: prev.resetKey + 1 }));
  };

  render() {
    if (this.state.error) {
      return (
        <div role="alert" className="flex min-h-full flex-col items-center justify-center gap-3 overflow-y-auto p-4 text-center">
          <div aria-hidden="true" className="text-2xl">!</div>
          <h2 className="text-sm font-semibold text-foreground">Something went wrong</h2>
          <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
            Elefant ran into an unexpected problem. Your document has not been changed. Try again to reload the pane.
          </p>
          <button
            type="button"
            onClick={this.handleReset}
            className="rounded-md bg-primary dark:bg-primary-foreground px-4 py-2 text-xs font-medium text-primary-foreground dark:text-primary hover:bg-primary/90 dark:hover:bg-primary-foreground/90"
          >
            Try again
          </button>
        </div>
      );
    }

    return <div key={this.state.resetKey}>{this.props.children}</div>;
  }
}
