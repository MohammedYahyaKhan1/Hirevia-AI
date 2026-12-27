import { defineConfig } from "vite";
export default defineConfig({
  // The project .env belongs to Express. Keep development flags out of the client build.
  envDir: false,
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react-runtime";
          if (/node_modules\/(socket.io-client|engine.io-client|socket.io-parser|engine.io-parser)\//.test(id)) return "realtime";
        },
      },
    },
  },
});
