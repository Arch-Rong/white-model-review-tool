import type { IncomingMessage, ServerResponse } from 'node:http'

export function reviewApi(root: string):
  (request: IncomingMessage, response: ServerResponse, next: () => void) => void
