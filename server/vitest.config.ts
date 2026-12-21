import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Fixed TypeScript transform settings, matching server/tsconfig.json (ES2022 class-field
  // semantics, strict mode). Passing them as a string stops Vite from loading the tsconfig
  // nearest each imported file, so tests that import pure modules from ../mobile or ../client
  // do not need those apps' toolchains installed (mobile/tsconfig.json extends
  // expo/tsconfig.base, which only exists after installing the Expo app's dependencies).
  esbuild: {
    tsconfigRaw: JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        useDefineForClassFields: true,
        alwaysStrict: true,
      },
    }),
  },
  test: {
    globals: true,
    environment: 'node',
    hookTimeout: 120000,
    testTimeout: 60000,
    fileParallelism: false,
  },
});
