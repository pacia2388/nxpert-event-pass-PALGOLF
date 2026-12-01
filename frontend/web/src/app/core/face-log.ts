// Face recognition log in the browser console, filterable by "[face]". Per-frame lines use
// console.debug, so they show only with the console's "Verbose" level on.
export const faceLog = {
  info: (msg: string, ...data: unknown[]) => console.info(`[face] ${msg}`, ...data),
  warn: (msg: string, ...data: unknown[]) => console.warn(`[face] ${msg}`, ...data),
  error: (msg: string, ...data: unknown[]) => console.error(`[face] ${msg}`, ...data),
  frame: (msg: string, ...data: unknown[]) => console.debug(`[face] ${msg}`, ...data),
};
