// Lets the test type-check (tsconfig.tests.json) follow a screen into an app-owned control that
// imports its stylesheet. The app's own build gets the same declaration from src/vite-env.d.ts.
declare module '*.css';
