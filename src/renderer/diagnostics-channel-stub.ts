// Stands in for `node:diagnostics_channel`, which the lru-cache bundled in
// `@xterm/addon-ligatures` imports and no page has (aliased in vite.config.ts).
const silentChannel = { hasSubscribers: false };

export const channel = () => silentChannel;
export const tracingChannel = () => silentChannel;
