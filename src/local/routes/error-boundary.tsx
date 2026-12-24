"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { LocalUnavailableError } from "../boot/adapters";

interface Props {
  /** Changing this clears a caught error WITHOUT remounting healthy children. */
  resetKey?: string;
  fallback: (error: Error, refused: boolean) => ReactNode;
  children: ReactNode;
}

/** A refusing repository slot (LocalUnavailableError) or a screen bug must not blank the whole shell. */
export class LocalErrorBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (!(error instanceof LocalUnavailableError)) console.error("[local] screen error", error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    return error ? this.props.fallback(error, error instanceof LocalUnavailableError) : this.props.children;
  }
}
