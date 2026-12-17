import "@testing-library/jest-dom/vitest";

// jsdom lacks ResizeObserver, which the resizable panels need.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
