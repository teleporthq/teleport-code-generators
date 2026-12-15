import { ProjectPlugin, ProjectUIDL } from '@teleporthq/teleport-types'
import { parse as readDotEnv } from 'dotenv'
import { createProjectGenerator } from '../src'
import { createEnvFiles, createGitIgnoreFile } from '../src/file-handlers'
import { createStrategyWithCommonGenerator } from './mocks'

import projectUIDL from '../../../examples/test-samples/project-sample.json'

/**
 * The `.env` an export carries holds the values typed into steps and the
 * site's secrets: it stays one variable per line. Every value dotenv read
 * before is written exactly as before, and the `.gitignore` is the one exports
 * always had. `readDotEnv` is dotenv 10, the reader Next 12 loads `.env` with.
 */

/** The `.env` as exports wrote it before a line break was quoted. */
const writtenBefore = (env: Record<string, string>): string =>
  Object.keys(env)
    .map((key) => `${key}=${env[key]}`)
    .join('\n')

describe('the .env of an export', () => {
  it('keeps a value with a line break one variable: it cannot set another', () => {
    const [dotEnv, example] = createEnvFiles({
      SMTP_FROM: 'shop@example.com\nNEXTAUTH_SECRET=attacker-chosen',
      PEM_KEY: '-----BEGIN KEY-----\r\nabc\r\n-----END KEY-----',
      PLAIN: 'teleporthq.secrets.PLAIN',
    })
    expect(readDotEnv(dotEnv.content)).toEqual({
      SMTP_FROM: 'shop@example.com\nNEXTAUTH_SECRET=attacker-chosen',
      PEM_KEY: '-----BEGIN KEY-----\nabc\n-----END KEY-----',
      PLAIN: 'teleporthq.secrets.PLAIN',
    })
    expect(dotEnv.content.split('\n')).toHaveLength(3)
    expect(dotEnv.content).toContain('PLAIN=teleporthq.secrets.PLAIN')
    expect(example.content).toBe('SMTP_FROM=\nPEM_KEY=\nPLAIN=')
  })

  it('writes every single-line value byte for byte as before, so dotenv reads the same', () => {
    const env: Record<string, string> = {
      NEXTAUTH_URL: 'http://localhost:3000',
      NEXTAUTH_SECRET: 'f'.repeat(64),
      NEXTAUTH_SECRET_PREVIOUS: '',
      TELEPORT_DB_CONNECTION_STRING: 'postgres://u:p%40ss@db.example:5432/app?sslmode=require',
      SPACES: '  padded value  ',
      QUOTED: '"already quoted"',
      SINGLE: "'single'",
      HASH: 'a#b # c',
      DOLLAR: 'pa$$word$HOME',
      EQUALS: 'a=b=c',
      BACKSLASH_N: 'literal\\nnot-a-break',
      JSON_VALUE: '{"type":"service_account","key":"-----BEGIN-----\\nabc"}',
      UNICODE: 'café ✓',
      'NAME.WITH-DOTS': 'x',
      CMS_URL: 'teleporthq.secrets.STRAPI_URL',
    }
    const [dotEnv, example] = createEnvFiles(env)
    expect(dotEnv.content).toBe(writtenBefore(env))
    expect(readDotEnv(dotEnv.content)).toEqual(readDotEnv(writtenBefore(env)))
    expect(example.content).toBe(
      Object.keys(env)
        .map((key) => `${key}=`)
        .join('\n')
    )
  })

  it('keeps every name dotenv read before, and leaves out one it never could', () => {
    const env: Record<string, string> = {
      ' PADDED ': 'kept',
      '\tTABBED': 'kept too',
      GOOD_NAME: 'z',
      'BAD\nNEXTAUTH_SECRET': 'x',
      'ALSO BAD': 'y',
      BAD$: 'w',
    }
    const [dotEnv, example] = createEnvFiles(env)
    expect(dotEnv.content).toBe(' PADDED =kept\n\tTABBED=kept too\nGOOD_NAME=z')
    expect(example.content).toBe(' PADDED =\n\tTABBED=\nGOOD_NAME=')
    // Before, the names left out read as nothing or as another variable.
    const before = readDotEnv(writtenBefore(env))
    expect(before).toEqual({
      PADDED: 'kept',
      TABBED: 'kept too',
      GOOD_NAME: 'z',
      NEXTAUTH_SECRET: 'x',
    })
    expect(readDotEnv(dotEnv.content)).toEqual({
      PADDED: 'kept',
      TABBED: 'kept too',
      GOOD_NAME: 'z',
    })
  })
})

describe('the .gitignore of an export', () => {
  it('is the one exports always had', () => {
    expect(createGitIgnoreFile().content).toBe('node_modules\ndist\n.env')
  })

  it('comes with variables the project declares, and not with variables only a plugin adds, as before', async () => {
    const addsEnv: ProjectPlugin = {
      runBefore: async (structure) => structure,
      runAfter: async (structure) => {
        structure.uidl.globals.env = { ...(structure.uidl.globals.env || {}), API_KEY: 'typed' }
        return structure
      },
    }
    const generate = async (env: Record<string, string> | undefined) => {
      const generator = createProjectGenerator(createStrategyWithCommonGenerator())
      generator.addPlugin(addsEnv)
      const uidl = JSON.parse(JSON.stringify(projectUIDL)) as ProjectUIDL
      if (env) {
        uidl.globals.env = env
      } else {
        delete uidl.globals.env
      }
      return (await generator.generateProject(uidl)).files
    }

    const pluginOnly = await generate(undefined)
    expect(pluginOnly.map((file) => file.name)).toEqual(
      expect.arrayContaining(['.env', '.env.example'])
    )
    expect(pluginOnly.find((file) => file.name === '.gitignore')).toBeUndefined()
    expect(pluginOnly.find((file) => file.name === '.env')?.content).toBe('API_KEY=typed')

    const declared = await generate({ SITE_NAME: 'Shop' })
    expect(declared.find((file) => file.name === '.gitignore')?.content).toBe(
      'node_modules\ndist\n.env'
    )
    expect(declared.find((file) => file.name === '.env')?.content).toBe(
      'SITE_NAME=Shop\nAPI_KEY=typed'
    )
  })
})
