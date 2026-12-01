import type { Plugin } from 'vite';

export function picturesUnder(
  publicDir: string,
  folders: readonly string[]
): Record<string, string>;
export function picturesListPlugin(
  publicDir: string,
  folders: readonly string[],
  fileName: string
): Plugin;
