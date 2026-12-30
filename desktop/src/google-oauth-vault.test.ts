import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
  GoogleOAuthVault,
  VaultEncryptionUnavailableError,
  type SafeStorageAdapter,
} from './google-oauth-vault'

function createXorAdapter(available = true): SafeStorageAdapter {
  const key = 0x5a
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => {
      const src = Buffer.from(plainText, 'utf8')
      const out = Buffer.alloc(src.length)
      for (let i = 0; i < src.length; i += 1) out[i] = src[i]! ^ key
      return out
    },
    decryptString: (encrypted: Buffer) => {
      const out = Buffer.alloc(encrypted.length)
      for (let i = 0; i < encrypted.length; i += 1) out[i] = encrypted[i]! ^ key
      return out.toString('utf8')
    },
  }
}

describe('GoogleOAuthVault (DO-019 / ADR-011)', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('mã hóa token bằng safeStorage ra secure_storage/google-oauth-vault.enc và getPublicMeta tuyệt đối không lộ token thô', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-vault-'))
    tempDirs.push(homeDir)

    const vault = new GoogleOAuthVault(homeDir, createXorAdapter(true))
    const meta = vault.writeTokens({
      accessToken: 'ya29.mock-access-token-secret-12345',
      refreshToken: '1//mock-refresh-token-secret-67890',
      expiresAt: '2026-12-29T23:00:00.000Z',
      connectedAt: '2026-12-29T22:00:00.000Z',
      email: 'user@example.com',
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    })

    // File trên đĩa không được chứa chuỗi plaintext token
    const rawDisk = fs.readFileSync(vault.getVaultFilePath())
    assert.equal(rawDisk.toString('utf8').includes('ya29.mock-access-token'), false)
    assert.equal(rawDisk.toString('utf8').includes('mock-refresh-token'), false)

    // Metadata trả cho Renderer không có trường accessToken / refreshToken
    assert.equal(meta.hasStoredTokens, true)
    assert.equal(meta.email, 'user@example.com')
    assert.equal('accessToken' in (meta as Record<string, unknown>), false)
    assert.equal('refreshToken' in (meta as Record<string, unknown>), false)

    const pubMeta = vault.getPublicMeta()
    assert.equal('accessToken' in (pubMeta as Record<string, unknown>), false)
    assert.equal('refreshToken' in (pubMeta as Record<string, unknown>), false)

    // Giải mã đúng cho local server broker
    const readBack = vault.readTokens()
    assert.equal(readBack?.accessToken, 'ya29.mock-access-token-secret-12345')
    assert.equal(readBack?.refreshToken, '1//mock-refresh-token-secret-67890')

    vault.clear()
    assert.equal(vault.hasVaultFile(), false)
    assert.equal(vault.readTokens(), null)
  })

  it('fail-closed khi safeStorage.isEncryptionAvailable() === false (tuyệt đối không ghi plaintext ra đĩa)', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-vault-disabled-'))
    tempDirs.push(homeDir)

    const vault = new GoogleOAuthVault(homeDir, createXorAdapter(false))
    assert.throws(
      () =>
        vault.writeTokens({
          accessToken: 'ya29.should-never-touch-disk',
          refreshToken: '1//should-never-touch-disk',
          expiresAt: null,
          connectedAt: '2026-12-29T22:00:00.000Z',
          email: 'user@example.com',
          scopes: [],
        }),
      (err: unknown) => err instanceof VaultEncryptionUnavailableError && err.code === 'VAULT_ENCRYPTION_UNAVAILABLE',
    )
    assert.equal(vault.hasVaultFile(), false)
  })

  it('handleUtilityBrokerMessage xử lý status/write/read/clear qua kênh utilityProcess IPC an toàn', () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-vault-broker-'))
    tempDirs.push(homeDir)

    const vault = new GoogleOAuthVault(homeDir, createXorAdapter(true))
    assert.equal(vault.handleUtilityBrokerMessage({ type: 'unrelated' }), null)

    const writeRes = vault.handleUtilityBrokerMessage({
      type: 'google-vault:req',
      requestId: 'req-1',
      action: 'write',
      payload: {
        accessToken: 'ya29.broker-access',
        refreshToken: '1//broker-refresh',
        expiresAt: '2026-12-30T00:00:00.000Z',
        connectedAt: '2026-12-29T22:00:00.000Z',
        email: 'user@example.com',
        scopes: ['openid', 'email'],
      },
    })
    assert.equal(writeRes?.ok, true)

    const readRes = vault.handleUtilityBrokerMessage({
      type: 'google-vault:req',
      requestId: 'req-2',
      action: 'read',
    })
    assert.equal(readRes?.ok, true)
    assert.equal((readRes?.data as { accessToken: string }).accessToken, 'ya29.broker-access')

    const clearRes = vault.handleUtilityBrokerMessage({
      type: 'google-vault:req',
      requestId: 'req-3',
      action: 'clear',
    })
    assert.equal(clearRes?.ok, true)
    assert.equal(vault.hasVaultFile(), false)
  })
})
