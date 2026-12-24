import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { rollupOptions: { output: {
    manualChunks(id) {
      if (!id.includes("/node_modules/")) return;
      return /\/(react|react-dom|scheduler)\//.test(id) ? "react" : "markdown";
    },
  } } },
  server: { port: 4111 },
  preview: { port: 4111 },
});
