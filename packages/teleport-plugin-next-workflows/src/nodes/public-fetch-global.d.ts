// The public-address GET a handler that reads a visitor-given URL calls
// instead of fetch; emitted after the handler (see general/public-fetch-code.ts).
// Declared here so the handler sources type-check against it.
declare function __tqPublicFetch(
  url: string,
  options?: { headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number }
): Promise<{
  ok: boolean
  status: number
  statusText: string
  url: string
  headers: { get(name: string): string | null }
  text(): Promise<string>
  json(): Promise<any>
  arrayBuffer(): Promise<ArrayBuffer>
}>
