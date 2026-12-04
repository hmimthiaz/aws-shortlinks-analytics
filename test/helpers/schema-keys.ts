import type { z } from 'zod'

type Def = {
  type: string
  in?: z.ZodType
  innerType?: z.ZodType
  shape?: Record<string, z.ZodType>
  element?: z.ZodType
  options?: z.ZodType[]
}

const defOf = (schema: z.ZodType) => (schema as unknown as { _zod: { def: Def } })._zod.def

function walk(schema: z.ZodType, prefix: string): string[] {
  const def = defOf(schema)
  switch (def.type) {
    case 'pipe':
      return walk(def.in as z.ZodType, prefix)
    case 'optional':
    case 'nullable':
    case 'default':
      return walk(def.innerType as z.ZodType, prefix)
    case 'array':
      return walk(def.element as z.ZodType, `${prefix}[]`)
    case 'object':
      return Object.entries(def.shape ?? {}).flatMap(([key, child]) => {
        const path = prefix ? `${prefix}.${key}` : key
        return [path, ...walk(child, path)]
      })
    default:
      return []
  }
}

export function keyPaths(schema: z.ZodType): string[] {
  return walk(schema, '')
}

function unwrap(schema: z.ZodType): z.ZodType {
  const def = defOf(schema)
  if (def.type === 'pipe') return unwrap(def.in as z.ZodType)
  if (['optional', 'nullable', 'default'].includes(def.type)) {
    return unwrap(def.innerType as z.ZodType)
  }
  return schema
}

const shapeOf = (schema: z.ZodType) => defOf(unwrap(schema)).shape ?? {}

export function blockPaths(schema: z.ZodType): string[] {
  const blocks = unwrap(shapeOf(shapeOf(schema).about as z.ZodType).blocks as z.ZodType)
  const union = unwrap(defOf(blocks).element as z.ZodType)
  return (defOf(union).options ?? []).flatMap((option) => {
    const shape = shapeOf(option)
    const type = defOf(shape.type as z.ZodType) as unknown as { values: string[] }
    return Object.entries(shape)
      .filter(([field]) => field !== 'type')
      .flatMap(([field, child]) => {
        const path = `${type.values[0]}.${field}`
        const inner = unwrap(child)
        if (defOf(inner).type !== 'array') return [path]
        const element = unwrap(defOf(inner).element as z.ZodType)
        if (defOf(element).type !== 'object') return [path]
        return Object.keys(shapeOf(element)).map((key) => `${type.values[0]}.${field}[].${key}`)
      })
  })
}
