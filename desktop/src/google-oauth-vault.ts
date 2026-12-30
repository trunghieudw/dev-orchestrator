import fs from 'node:fs'
import path from 'node:path'

export const GOOGLE_VAULT_GET_META_CHANNEL = 'desktop:google-vault-get-meta'
export const GOOGLE_VAULT_CLEAR_CHANNEL = 'desktop:google-vault-clear'

export type SafeStorageAdapter = {
  isEncryptionAvailable: () => boolean
  encryptString: (plainText: string) => Buffer
  decryptString: (encrypted: Buffer) => string
}

export type GoogleVaultSecretPayload = {
  schemaVersion: 1
  accessToken: string
  refreshToken: string | null
  expiresAt: string | null
  connectedAt: string
  email: string | null
  scopes: string[]
}

export type GoogleVaultPublicMeta = {
  hasStoredTokens: boolean
  encryptionAvailable: boolean
  email: string | null
  scopes: string[]
  expiresAt: string | null
  connectedAt: string | null
}

export class VaultEncryptionUnavailableError extends Error {
  readonly code = 'VAULT_ENCRYPTION_UNAVAILABLE'
  constructor(message = 'Electron safeStorage (DPAPI) không khả dụng trên hệ thống này; từ chối lưu token dạng rõ.') {
    super(message)
    this.name = 'VaultEncryptionUnavailableError'
  }
}

export type UtilityVaultBrokerRequest = {
  type: 'google-vault:req'
  requestId: string
  action: 'status' | 'read' | 'write' | 'clear'
  payload?: unknown
}

export type UtilityVaultBrokerResponse = {
  type: 'google-vault:res'
  requestId: string
  ok: boolean
  data?: unknown
  error?: string
  code?: string
}

function defaultSafeStorageAdapter(): SafeStorageAdapter {
  return {
    isEncryptionAvailable: () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const electron = require('electron') as { safeStorage?: SafeStorageAdapter }
        return Boolean(electron.safeStorage?.isEncryptionAvailable())
      } catch {
        return false
      }
    },
    encryptString: (plainText: string) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as { safeStorage?: SafeStorageAdapter }
      if (!electron.safeStorage || !electron.safeStorage.isEncryptionAvailable()) {
        throw new VaultEncryptionUnavailableError()
      }
      return electron.safeStorage.encryptString(plainText)
    },
    decryptString: (encrypted: Buffer) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as { safeStorage?: SafeStorageAdapter }
      if (!electron.safeStorage || !electron.safeStorage.isEncryptionAvailable()) {
        throw new VaultEncryptionUnavailableError()
      }
      return electron.safeStorage.decryptString(encrypted)
    },
  }
}

function validateVaultPayload(raw: unknown): GoogleVaultSecretPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid Google OAuth vault payload')
  }
  const obj = raw as Record<string, unknown>
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== 1) {
    throw new Error(`Unsupported Google OAuth vault schemaVersion: ${String(obj.schemaVersion)}`)
  }
  const accessToken = typeof obj.accessToken === 'string' ? obj.accessToken.trim() : ''
  if (!accessToken) {
    throw new Error('Google OAuth vault payload requires non-empty accessToken')
  }
  const refreshToken =
    typeof obj.refreshToken === 'string' && obj.refreshToken.trim() ? obj.refreshToken.trim() : null
  const expiresAt = typeof obj.expiresAt === 'string' && obj.expiresAt.trim() ? obj.expiresAt.trim() : null
  const connectedAt =
    typeof obj.connectedAt === 'string' && obj.connectedAt.trim()
      ? obj.connectedAt.trim()
      : new Date().toISOString()
  const email = typeof obj.email === 'string' && obj.email.trim() ? obj.email.trim() : null
  const scopes = Array.isArray(obj.scopes)
    ? obj.scopes.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []

  return {
    schemaVersion: 1,
    accessToken,
    refreshToken,
    expiresAt,
    connectedAt,
    email,
    scopes,
  }
}

export class GoogleOAuthVault {
  private readonly vaultDir: string
  private readonly vaultFile: string
  private readonly adapter: SafeStorageAdapter

  constructor(homeDir: string, adapter: SafeStorageAdapter = defaultSafeStorageAdapter()) {
    this.vaultDir = path.join(homeDir, 'secure_storage')
    this.vaultFile = path.join(this.vaultDir, 'google-oauth-vault.enc')
    this.adapter = adapter
  }

  getVaultFilePath(): string {
    return this.vaultFile
  }

  isEncryptionAvailable(): boolean {
    try {
      return Boolean(this.adapter.isEncryptionAvailable())
    } catch {
      return false
    }
  }

  hasVaultFile(): boolean {
    return fs.existsSync(this.vaultFile)
  }

  writeTokens(input: Omit<GoogleVaultSecretPayload, 'schemaVersion'> | GoogleVaultSecretPayload): GoogleVaultPublicMeta {
    if (!this.isEncryptionAvailable()) {
      throw new VaultEncryptionUnavailableError()
    }
    const validated = validateVaultPayload({ ...input, schemaVersion: 1 })
    fs.mkdirSync(this.vaultDir, { recursive: true })
    const encrypted = this.adapter.encryptString(JSON.stringify(validated))
    const tmpFile = `${this.vaultFile}.tmp-${process.pid}-${Date.now()}`
    try {
      fs.writeFileSync(tmpFile, encrypted, { mode: 0o600 })
      fs.renameSync(tmpFile, this.vaultFile)
    } catch (err) {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
      } catch {
        // Ignore cleanup failure
      }
      throw err
    }
    return {
      hasStoredTokens: true,
      encryptionAvailable: true,
      email: validated.email,
      scopes: validated.scopes,
      expiresAt: validated.expiresAt,
      connectedAt: validated.connectedAt,
    }
  }

  readTokens(): GoogleVaultSecretPayload | null {
    if (!fs.existsSync(this.vaultFile)) return null
    if (!this.isEncryptionAvailable()) {
      throw new VaultEncryptionUnavailableError()
    }
    const rawBuf = fs.readFileSync(this.vaultFile)
    const decrypted = this.adapter.decryptString(rawBuf)
    const parsed = JSON.parse(decrypted) as unknown
    return validateVaultPayload(parsed)
  }

  /**
   * Trả về metadata an toàn cho Renderer / Settings UI (TUYỆT ĐỐI KHÔNG chứa accessToken hay refreshToken).
   */
  getPublicMeta(): GoogleVaultPublicMeta {
    const encryptionAvailable = this.isEncryptionAvailable()
    if (!fs.existsSync(this.vaultFile) || !encryptionAvailable) {
      return {
        hasStoredTokens: fs.existsSync(this.vaultFile),
        encryptionAvailable,
        email: null,
        scopes: [],
        expiresAt: null,
        connectedAt: null,
      }
    }
    try {
      const secret = this.readTokens()
      if (!secret) {
        return {
          hasStoredTokens: false,
          encryptionAvailable,
          email: null,
          scopes: [],
          expiresAt: null,
          connectedAt: null,
        }
      }
      return {
        hasStoredTokens: true,
        encryptionAvailable,
        email: secret.email,
        scopes: [...secret.scopes],
        expiresAt: secret.expiresAt,
        connectedAt: secret.connectedAt,
      }
    } catch {
      return {
        hasStoredTokens: true,
        encryptionAvailable,
        email: null,
        scopes: [],
        expiresAt: null,
        connectedAt: null,
      }
    }
  }

  clear(): void {
    try {
      if (fs.existsSync(this.vaultFile)) {
        fs.unlinkSync(this.vaultFile)
      }
    } catch {
      // Ignore missing file on concurrent clear
    }
  }

  /**
   * Xử lý thông điệp broker nội bộ trên kênh `utilityProcess` (chỉ dành cho tiến trình server con được fork bởi Main).
   */
  handleUtilityBrokerMessage(raw: unknown): UtilityVaultBrokerResponse | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const msg = raw as Partial<UtilityVaultBrokerRequest>
    if (msg.type !== 'google-vault:req' || typeof msg.requestId !== 'string') return null

    try {
      switch (msg.action) {
        case 'status':
          return {
            type: 'google-vault:res',
            requestId: msg.requestId,
            ok: true,
            data: {
              encryptionAvailable: this.isEncryptionAvailable(),
              meta: this.getPublicMeta(),
            },
          }
        case 'read':
          return {
            type: 'google-vault:res',
            requestId: msg.requestId,
            ok: true,
            data: this.readTokens(),
          }
        case 'write': {
          const validated = validateVaultPayload(msg.payload)
          const meta = this.writeTokens(validated)
          return {
            type: 'google-vault:res',
            requestId: msg.requestId,
            ok: true,
            data: meta,
          }
        }
        case 'clear':
          this.clear()
          return {
            type: 'google-vault:res',
            requestId: msg.requestId,
            ok: true,
            data: { cleared: true },
          }
        default:
          return {
            type: 'google-vault:res',
            requestId: msg.requestId,
            ok: false,
            error: `Unsupported vault broker action: ${String(msg.action)}`,
          }
      }
    } catch (err) {
      const code = err instanceof VaultEncryptionUnavailableError ? err.code : 'VAULT_ERROR'
      return {
        type: 'google-vault:res',
        requestId: msg.requestId,
        ok: false,
        code,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }
}
