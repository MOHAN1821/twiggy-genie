import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The Genie web app runs on http://localhost:4000 (strictPort: fails loudly instead of silently
// switching ports). API + MCP calls are proxied to the backend (default http://localhost:5000).
const backend = process.env.VITE_BACKEND_URL || 'http://localhost:5000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 4000,
    strictPort: true,
    proxy: { '/api': backend, '/mcp': backend },
  },
  preview: { port: 4000, strictPort: true },
});
