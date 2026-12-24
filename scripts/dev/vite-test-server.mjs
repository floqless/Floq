import { createServer } from 'vite';

/**
 * Vite as a module loader for tests (`ssrLoadModule`). They only load modules on the server side, so the browser pre-bundle is never used:
 * without this, every server started one in node_modules/.vite and left ~58 MB behind when the test ended before it. Always `await server.close()`.
 */
export const createTestServer = () => createServer({
  server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true },
  // Plugins (React) add packages to pre-bundle: with an empty list Vite turns the optimizer off.
  plugins: [{ name: 'floq-test-no-prebundle', enforce: 'post', config(config) { config.optimizeDeps = { ...config.optimizeDeps, noDiscovery: true, include: [] }; } }],
});
