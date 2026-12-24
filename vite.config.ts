import { defineConfig } from "vite";

export default defineConfig({
  base: "/variforma-forge/",
  server: { host: "127.0.0.1", port: 5190 },
  preview: { host: "127.0.0.1", port: 4190 },
});
