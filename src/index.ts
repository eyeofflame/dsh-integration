/**
 * Bare-package Loader row that anchors the bundle's browser module.
 *
 * DSH attaches `exports["./client"]` only to the entry whose specifier is the
 * exact package name. The functional host plugins remain on subpath rows.
 */
export const name = 'codex-parity-client-anchor'

export function apply(): void {}
