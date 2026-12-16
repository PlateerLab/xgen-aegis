import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const pkg = (p: string) => fileURLToPath(new URL(`../../packages/${p}`, import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@xgen-operations-intelligence/core': pkg('core/src/index.ts'),
      '@xgen-operations-intelligence/react/operations.css': pkg('react/src/operations.css'),
      '@xgen-operations-intelligence/react': pkg('react/src/index.ts'),
    },
  },
});
