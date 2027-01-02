import {
  APIError,
  traverseFields,
  type CollectionBeforeOperationHook,
  type FlattenedField,
  type SanitizedConfig,
} from 'payload'

const userCollection = 'users'
const privateUserFields = new Set([
  'hash',
  'salt',
  'password',
  'resetpasswordtoken',
  'resetpasswordexpiration',
  'loginattempts',
  'lockuntil',
  'sessions',
])

export const userRelationshipQueryError = 'User relationships can be queried by ID only.'

type Schema = Pick<SanitizedConfig, 'blocks' | 'collections'>
type Query = { field?: unknown; sort?: unknown; where?: unknown }

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function pathSegments(path: string): string[] {
  // Payload's REST/GraphQL paths and the PostgreSQL adapter use these separators.
  return path.trim().replace(/^-/, '').replaceAll('__', '.').split('.')
}

/** Follow only the requested path so cyclic relationships do not expand the schema. */
function reachesPrivateUserField(
  fields: readonly FlattenedField[],
  path: readonly string[],
  schema: Schema,
  aliases = new Set<FlattenedField>(),
): boolean {
  const [head, ...tail] = path
  if (!head) return false

  return fields.some((field) => {
    if (field.name !== head) return false

    if ('virtual' in field && typeof field.virtual === 'string') {
      // A cyclic virtual path cannot safely be resolved.
      if (aliases.has(field)) return true
      return reachesPrivateUserField(
        fields,
        [...pathSegments(field.virtual), ...tail],
        schema,
        new Set(aliases).add(field),
      )
    }

    if (tail.length === 0) return false
    if (field.type === 'relationship' || field.type === 'upload' || field.type === 'join') {
      const target = field.type === 'join' ? field.collection : field.relationTo
      const targets = typeof target === 'string' ? [target] : target
      const parts = field.type === 'join' && tail[0] === 'docs' ? tail.slice(1) : tail
      const relationalID =
        parts.length === 1 &&
        (parts[0] === 'id' || (Array.isArray(target) && ['value', 'relationTo'].includes(parts[0])))
      if (targets.includes(userCollection) && !relationalID) return true

      return targets.some((slug) => {
        const related = schema.collections.find((collection) => collection.slug === slug)
        return related
          ? reachesPrivateUserField(related.flattenedFields, parts, schema, aliases)
          : false
      })
    }

    if (field.type === 'blocks') {
      return (field.blockReferences ?? field.blocks).some((entry) => {
        const block =
          typeof entry === 'string' ? schema.blocks?.find((b) => b.slug === entry) : entry
        if (!block || !('flattenedFields' in block)) return false
        return reachesPrivateUserField(
          block.flattenedFields,
          tail[0] === block.slug ? tail.slice(1) : tail,
          schema,
          aliases,
        )
      })
    }

    return (
      'flattenedFields' in field &&
      reachesPrivateUserField(field.flattenedFields, tail, schema, aliases)
    )
  })
}

export function rejectsUserQuery(
  query: Query,
  collection: { flattenedFields: readonly FlattenedField[]; slug: string },
  schema: Schema,
  relationshipTarget = false,
): boolean {
  const restrictsPath = (value: unknown) => {
    if (typeof value !== 'string') return false
    const path = pathSegments(value)
    const parts = path[0] === 'version' ? path.slice(1) : path
    if (collection.slug === userCollection && relationshipTarget) {
      return parts.length !== 1 || parts[0] !== 'id'
    }
    return (
      (collection.slug === userCollection && privateUserFields.has(parts[0]?.toLowerCase())) ||
      reachesPrivateUserField(collection.flattenedFields, parts, schema)
    )
  }
  const restrictsWhere = (where: unknown): boolean =>
    Object.entries(asRecord(where) ?? {}).some(([key, value]) =>
      Array.isArray(value) && ['and', 'or'].includes(key.toLowerCase())
        ? value.some(restrictsWhere)
        : restrictsPath(key),
    )
  const sort = Array.isArray(query.sort) ? query.sort : [query.sort]
  return (
    restrictsPath(query.field) ||
    sort.some((value) => typeof value === 'string' && value.split(',').some(restrictsPath)) ||
    restrictsWhere(query.where)
  )
}

const invalidQuery = () => new APIError(userRelationshipQueryError, 400, undefined, true)

const guard: CollectionBeforeOperationHook = ({ collection, operation, args, req }) => {
  // External handlers never grant overrideAccess. Internal auth uses the adapter.
  if ('overrideAccess' in args && args.overrideAccess === true) return
  const config = req.payload.config
  const query = asRecord(args)
  if (!query) return

  if (rejectsUserQuery(query, collection, config)) throw invalidQuery()

  if (
    collection.slug === userCollection &&
    (operation === 'create' || operation === 'update') &&
    Object.keys(asRecord(query.data) ?? {}).some(
      (name) => name !== 'password' && privateUserFields.has(name.toLowerCase()),
    )
  ) {
    throw new APIError('Authentication fields are managed by Portal.', 400, undefined, true)
  }

  const joins = asRecord(query.joins)
  if (!joins) return
  const checkJoin = (slug: string, joinPath: string) => {
    const target = config.collections.find((entry) => entry.slug === slug)
    const options = asRecord(joins[joinPath])
    if (target && options && rejectsUserQuery(options, target, config, true)) throw invalidQuery()
  }
  for (const [slug, fields] of Object.entries(collection.joins)) {
    fields.forEach(({ joinPath }) => checkJoin(slug, joinPath))
  }
  for (const { field, joinPath } of collection.polymorphicJoins) {
    const targets = Array.isArray(field.collection) ? field.collection : [field.collection]
    targets.forEach((slug) => checkJoin(slug, joinPath))
  }
}

export function protectUserRelationships(config: SanitizedConfig): SanitizedConfig {
  // Run after Payload sanitizes the config to cover plugin and internal collections.
  for (const collection of config.collections) {
    collection.hooks.beforeOperation = [guard, ...(collection.hooks.beforeOperation ?? [])]
  }
  for (const global of config.globals) {
    global.hooks = {
      ...global.hooks,
      beforeOperation: [
        ({ args, overrideAccess }) => {
          if (overrideAccess === true || !args) return
          if (rejectsUserQuery(args, global, config)) throw invalidQuery()
        },
        ...(global.hooks?.beforeOperation ?? []),
      ],
    }
  }

  for (const { fields } of [...config.collections, ...config.globals]) {
    traverseFields({
      fields,
      config,
      callback: ({ field }) => {
        const target =
          field.type === 'relationship' || field.type === 'upload'
            ? field.relationTo
            : field.type === 'join'
              ? field.collection
              : undefined
        if (target === userCollection) {
          Object.assign(field, { maxDepth: 0 })
        } else if (Array.isArray(target) && target.includes(userCollection)) {
          Object.assign(field, { maxDepth: 0 })
        }
      },
    })
  }
  return config
}
