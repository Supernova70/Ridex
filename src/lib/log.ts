// Tagged logger. The contract that protects us from silent errors.
// Every catch block must call log.error here.

type Tag = string;

const isDev =
  typeof __DEV__ !== 'undefined' ? __DEV__ : process.env.NODE_ENV !== 'production';

export const log = {
  info: (tag: Tag, msg: string, ...rest: unknown[]): void => {
    if (!isDev) return;
    console.log(`[${tag}]`, msg, ...rest);
  },
  warn: (tag: Tag, msg: string, ...rest: unknown[]): void => {
    if (!isDev) return;
    console.warn(`[${tag}]`, msg, ...rest);
  },
  error: (tag: Tag, msg: string, err?: unknown, ...rest: unknown[]): void => {
    // Always on — errors must never be silent.
    console.error(`[${tag}]`, msg, err, ...rest);
  },
  debug: (tag: Tag, msg: string, ...rest: unknown[]): void => {
    if (!isDev) return;
    console.log(`[${tag}:debug]`, msg, ...rest);
  },
};
