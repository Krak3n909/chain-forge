import { defineConfig } from 'vite';

// Relative base so the built bundle resolves from any subpath,
// including GitHub Pages project sites (https://<user>.github.io/chain-forge/).
export default defineConfig({
  base: './',
});
