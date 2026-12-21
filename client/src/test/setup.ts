import '@testing-library/jest-dom';

// jsdom has no ResizeObserver, but CookieConsentBanner uses one to
// reserve space above the footer. Stub it so App-level tests can mount.
if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof ResizeObserver;
}
