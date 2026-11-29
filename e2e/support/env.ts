// Dedicated ports so the suite never talks to a `bun dev` server (and its DB)
// that happens to be running on the default 3000.
export const APP_PORT = 3210
export const CONTROL_PORT = 3211
export const BASE_URL = `http://127.0.0.1:${APP_PORT}`
export const CONTROL_URL = `http://127.0.0.1:${CONTROL_PORT}`
