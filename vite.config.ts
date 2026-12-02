import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ command }) => ({
  root: 'client',
  // 构建产物使用相对路径，便于挂载到平台任意子路径（如 /wmc/）
  base: command === 'build' ? './' : '/',
  plugins: [react()],
  build: {
    outDir: '../dist/client',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:4780',
      '/events': { target: 'http://127.0.0.1:4780', ws: false },
    },
  },
}));
