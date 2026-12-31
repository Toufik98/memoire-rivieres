import { defineConfig } from "@playwright/test";

/** Le serveur est celui de test.sh, chargé avec l'extrait de référence. */
export default defineConfig({
  testDir: "e2e",
  // En CI, le parcours et le relief avancent en même temps ; ailleurs, un seul navigateur à la fois.
  workers: process.env.CI ? 2 : 1,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${process.env.PORT ?? 18900}/projects/memoire-rivieres/`,
    locale: "fr-FR",
    timezoneId: "America/New_York",
    viewport: { width: 360, height: 640 },
  },
});
