import { defineConfig } from 'vitest/config';

// Unit tests run under Node (not Metro/Expo). We only test pure, runtime-agnostic
// modules — the Tilopay logic helpers and pure utils — so no React Native env is needed.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'supabase/functions/**/*.test.ts'],
  },
});
