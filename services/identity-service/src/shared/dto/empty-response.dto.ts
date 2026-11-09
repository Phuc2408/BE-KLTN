/**
 * `EmptyObject` in contracts/openapi.yaml: the operation succeeded and returns
 * no data. A type alias rather than a class, because an empty class type would
 * accept any object and stop catching a stray field.
 */
export type EmptyResponseDto = Record<string, never>;
