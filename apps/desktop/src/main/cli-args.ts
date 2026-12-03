/** Returns the CLI arguments after `--cli`, or null when the app runs as GUI. */
export function cliArgs(argv: readonly string[]): string[] | null {
  const i = argv.indexOf('--cli');
  return i >= 0 ? argv.slice(i + 1) : null;
}
