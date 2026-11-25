import { homedir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readDropConfig } from '../src/config.js'

describe('readDropConfig', () => {
  it('defaults allowed roots to the user home directory', () => {
    const config = readDropConfig(
      { DROP_API_KEY: 'unit-test-key' },
      path.join(homedir(), 'unrelated-working-directory')
    )

    expect(config.allowedRoots).toEqual([path.resolve(homedir())])
  })

  it('resolves configured roots against the working directory', () => {
    const cwd = path.join(homedir(), 'working-directory')
    const externalRoot = path.resolve(path.sep, 'sites')
    const config = readDropConfig(
      {
        DROP_API_KEY: 'unit-test-key',
        DROP_ALLOWED_ROOTS: ['sites', externalRoot].join(path.delimiter)
      },
      cwd
    )

    expect(config.allowedRoots).toEqual([
      path.resolve(cwd, 'sites'),
      externalRoot
    ])
  })
})
