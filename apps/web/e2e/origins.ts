// Where the end-to-end tests run the app, and the API origin the browser is told to call. Nothing
// listens there: every request to it is answered by e2e/mock-api.ts.
export const E2E_PORT = 4173;
export const APP_ORIGIN = `http://127.0.0.1:${String(E2E_PORT)}`;
export const API_URL = 'http://api.e2e.test';
