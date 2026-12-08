export class ConfigError extends Error {
  variable: string

  constructor(variable: string, message: string) {
    super(message)
    this.name = 'ConfigError'
    this.variable = variable
  }
}

export function readEnv(name: string): string | undefined {
  const value = process.env[name]
  if (!value) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

export function requireEnv(name: string): string {
  const value = readEnv(name)
  if (!value) {
    throw new ConfigError(
      name,
      `Variabel ${name} belum diset di server. Salin nilainya dari dashboard Trakteer ke Environment Variables.`,
    )
  }
  return value
}

export function orderSecret(): string {
  return requireEnv('ORDER_SECRET')
}

export function isConfigError(error: unknown): error is ConfigError {
  return error instanceof ConfigError
}
