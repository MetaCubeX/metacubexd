export type ExecFn = (
  cmd: string,
) => Promise<{ stdout: string; stderr: string }>

export type ExecFileFn = (
  file: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string }>

/** Single-quote a string for safe inclusion in a POSIX `sh -c` command. */
export function shQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/** Single-quote a string for safe inclusion in a PowerShell literal. */
export function psQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

/** Resolve the Windows system directory (`%SystemRoot%` / `%WINDIR%`). */
export function windowsSystemRoot(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return env.SystemRoot || env.WINDIR || 'C:\\Windows'
}
