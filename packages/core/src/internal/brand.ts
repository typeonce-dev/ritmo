/**
 * Creates a nominal type from an otherwise structural value.
 *
 * This utility is used for opaque ids such as `EntityId`, where two values may
 * have the same runtime shape but should not be considered interchangeable by
 * the type system.
 */
export interface BrandedToken<Token> {
  readonly __brand: Token
}

export type Brand<Token, Value> = Value & BrandedToken<Token>

export type PublicBrand<Key> = {
  readonly __publicBrand: Key
}

export type Branded<Value, Key> = Value & PublicBrand<Key>
