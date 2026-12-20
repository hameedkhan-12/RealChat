/**
 * A website's widget key. New websites get 36 hex characters; websites created
 * before that change carry a UUID (8-4-4-4-12 with dashes). Both stay valid.
 * Kept free of imports so the middleware (edge) and the widget can share it.
 */
export const PUBLIC_KEY_RE = /^(?:[0-9a-f]{32,64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i
