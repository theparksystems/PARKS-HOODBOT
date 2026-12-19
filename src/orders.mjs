// Order submission: DISABLED STUB. This is a deliberate safety choice.
//
// There is no order placement code in this release at all. No MCP tool call
// that can buy or sell, no autonomous loop that submits anything, and no HTTP
// endpoint that forwards an arbitrary tool call. The MCP plumbing in
// src/mcp.mjs is used only to connect, refresh tokens, and list tool names.
//
// Why ship it this way: a platform that can place real orders the moment a
// stranger deploys it is a loaded gun. Order shape, account selection,
// review steps, duplicate protection, and error handling all depend on your
// account and on what the MCP tools actually expose when you connect, so
// copying someone else's version is exactly how money gets lost quietly.
//
// If you choose to implement this yourself, at minimum:
//   1. Inspect the live tool list and schemas after connecting. Do not guess
//      tool names or argument shapes.
//   2. Keep DRY_RUN=true until your own logging shows exactly what would be
//      submitted, over many runs, in conditions you have actually seen.
//   3. Make submission idempotent (a stable client key per intended order),
//      verify the target account explicitly, and fail closed on any
//      unexpected response shape.
//   4. Honor the kill switch before every submission, and keep hard limits
//      that you set and understand.
//   5. Read Robinhood's terms for automated and agent trading, and follow them.
//
// You are responsible for every order your code places. Not financial advice.
export async function submitOrder(_decision, _context) {
  return {
    placed: false,
    reason: 'Order submission is not implemented in this release. Nothing was sent.',
  };
}
