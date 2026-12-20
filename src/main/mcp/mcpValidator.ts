import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'

let shared: AjvJsonSchemaValidator | undefined

/**
 * Shares one AJV validator across stateless per-request MCP `Server` instances.
 * By default the SDK constructs a fresh `Ajv` instance (re-registering every
 * vocabulary and format) inside each `new Server(...)` on every HTTP POST.
 */
export function sharedMcpJsonSchemaValidator(): AjvJsonSchemaValidator {
  return (shared ??= new AjvJsonSchemaValidator())
}
