import assert from 'node:assert/strict'
import test from 'node:test'

import type { ToolSchema } from '@deepseek-ai/dsh-llm'

import { normalizeToolParameters, optimizeToolSchemas } from '../src/tool-schema.ts'

test('keeps an object root untouched', () => {
  const schema = { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] }
  assert.equal(normalizeToolParameters(schema), schema)
})

test('adds a type to a type-less object-shaped schema', () => {
  const normalized = normalizeToolParameters({
    properties: { q: { type: 'string' } },
    required: ['q'],
    additionalProperties: false,
  })
  assert.deepEqual(normalized, {
    type: 'object',
    properties: { q: { type: 'string' } },
    required: ['q'],
    additionalProperties: false,
  })
})

test('resolves a local root $ref', () => {
  const normalized = normalizeToolParameters({
    $ref: '#/$defs/args',
    $defs: {
      args: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
    description: 'kept',
  })
  assert.equal(normalized.type, 'object')
  assert.deepEqual(normalized.properties, { id: { type: 'string' } })
  assert.deepEqual(normalized.required, ['id'])
  assert.equal(normalized.description, 'kept')
})

test('merges allOf branches into one object', () => {
  const normalized = normalizeToolParameters({
    allOf: [
      { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
      { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] },
    ],
  })
  assert.equal(normalized.type, 'object')
  assert.deepEqual(Object.keys(normalized.properties as object).sort(), ['a', 'b'])
  assert.deepEqual((normalized.required as string[]).sort(), ['a', 'b'])
})

test('degrades a non-object root to a permissive object', () => {
  assert.deepEqual(normalizeToolParameters({ type: 'array', items: { type: 'string' } }), {
    type: 'object',
    properties: {},
    additionalProperties: true,
  })
  assert.deepEqual(normalizeToolParameters(undefined), {
    type: 'object',
    properties: {},
    additionalProperties: true,
  })
})

test('normalizes a type union containing object', () => {
  const normalized = normalizeToolParameters({
    type: ['object', 'null'],
    properties: { a: { type: 'string' } },
  })
  assert.equal(normalized.type, 'object')
  assert.deepEqual(normalized.properties, { a: { type: 'string' } })
})

test('safe tool optimization removes metadata, sorts keys and keeps validation keywords', () => {
  const tools = [{
    name: 'search',
    description: '  Search   files\nnow  ',
    parameters: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: '#/args',
      title: 'ARGS',
      description: '',
      type: 'object',
      properties: {
        z: { type: 'string', title: 'z', description: '   ', enum: ['b', 'a'] },
        a: {
          type: 'array',
          title: 'Wrong',
          description: 'keep\nthis',
          items: { type: 'number', title: 'value' },
        },
      },
      required: ['a', 'z'],
      anyOf: [
        { type: 'object', properties: { x: { type: 'string' } } },
        { type: 'object', properties: { y: { type: 'number' } } },
      ],
    },
  }] as unknown as ToolSchema[]
  const result = optimizeToolSchemas(tools, 'safe')
  assert.equal(result.tools[0]?.description, 'Search files now')
  const schema = result.tools[0]?.parameters as Record<string, unknown>
  assert.equal('$schema' in schema, false)
  assert.equal('$id' in schema, false)
  assert.equal('description' in schema, false)
  assert.deepEqual(Object.keys(schema), [...Object.keys(schema)].sort())
  const properties = schema.properties as Record<string, Record<string, unknown>>
  assert.deepEqual(Object.keys(properties), ['a', 'z'])
  assert.equal(properties.z?.title, undefined)
  assert.equal(properties.z?.description, undefined)
  assert.deepEqual(properties.z?.enum, ['b', 'a'])
  assert.equal(properties.a?.title, 'Wrong')
  assert.equal(properties.a?.description, 'keep this')
  assert.deepEqual(properties.a?.items, { title: 'value', type: 'number' })
  assert.deepEqual(schema.required, ['a', 'z'])
  assert.equal((schema.anyOf as unknown[]).length, 2)
  assert.ok(result.savedChars > 0)
  assert.equal(result.savedTokensEstimate, Math.ceil(result.savedChars / 4))

  const reversed = [{
    name: 'search',
    description: '  Search   files\nnow  ',
    parameters: {
      anyOf: [
        { type: 'object', properties: { x: { type: 'string' } } },
        { type: 'object', properties: { y: { type: 'number' } } },
      ],
      required: ['a', 'z'],
      properties: {
        z: { enum: ['b', 'a'], description: '   ', title: 'z', type: 'string' },
        a: { items: { title: 'value', type: 'number' }, description: 'keep\nthis', title: 'Wrong', type: 'array' },
      },
      type: 'object',
      description: '',
      title: 'ARGS',
      $id: '#/args',
      $schema: 'https://json-schema.org/draft/2020-12/schema',
    },
  }] as unknown as ToolSchema[]
  const second = optimizeToolSchemas(reversed, 'safe')
  assert.deepEqual(second.tools, result.tools)
})

test('tool optimization is a no-op when off', () => {
  const tools = [{
    name: 'search',
    description: '  Search\n',
    parameters: { type: 'object', properties: { q: { type: 'string' } } },
  }] as unknown as ToolSchema[]
  const result = optimizeToolSchemas(tools, 'off')
  assert.deepEqual(result.tools, tools)
  assert.equal(result.savedChars, 0)
  assert.equal(result.savedTokensEstimate, 0)
})

test('aggressive optimization truncates descriptions and keeps enum lists', () => {
  const longDescription = 'First sentence stays. Second sentence is much longer and should be removed by the minifier.'
  const tools = [{
    name: 'search',
    description: longDescription,
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', description: longDescription, enum: ['alpha', 'beta', 'gamma'] },
      },
      required: ['mode'],
    },
  }] as unknown as ToolSchema[]
  const result = optimizeToolSchemas(tools, 'aggressive', 60)
  assert.equal(result.tools[0]?.description, 'First sentence stays.')
  const properties = (result.tools[0]?.parameters as Record<string, unknown>).properties as Record<string, Record<string, unknown>>
  assert.equal(properties.mode?.description, 'First sentence stays.')
  assert.deepEqual(properties.mode?.enum, ['alpha', 'beta', 'gamma'])
  assert.deepEqual((result.tools[0]?.parameters as Record<string, unknown>).required, ['mode'])

  const longSentence = 'word '.repeat(20).trim() + '.'
  const truncated = optimizeToolSchemas([{
    name: 'long',
    description: longSentence,
    parameters: { type: 'object', properties: {} },
  }] as unknown as ToolSchema[], 'aggressive', 40)
  const description = truncated.tools[0]?.description ?? ''
  assert.ok(description.endsWith('…'))
  assert.ok(description.length <= 40)
})

test('tool schema optimization caches identical inputs with an LRU', () => {
  const tools = [{
    name: 'search',
    description: 'search files',
    parameters: {
      type: 'object',
      properties: { q: { type: 'string', description: 'query' } },
      required: ['q'],
    },
  }] as unknown as ToolSchema[]
  const first = optimizeToolSchemas(tools, 'safe')
  const second = optimizeToolSchemas(tools, 'safe')
  assert.equal(second.tools, first.tools)
  assert.equal(second.savedChars, first.savedChars)
  const aggressive = optimizeToolSchemas(tools, 'aggressive', 40)
  assert.notEqual(aggressive.tools, first.tools)
})
