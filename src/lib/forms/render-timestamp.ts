/**
 * Render-time timestamp for the public form time-trap (#125).
 *
 * Isolated in a plain module function (not inline in the component) —
 * component render stays declaratively pure; the impure clock read happens
 * inside this opaque helper the same way IO helpers do.
 */
export function renderTimestamp(): number {
  return Date.now();
}
